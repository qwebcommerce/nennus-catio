/**
 * fix-ph: purchase history and the actions on a purchase (docs/testing/purchase-history.md).
 *
 * A "purchase" is a purchase order: the quick receive on the Purchases screen raises one too, so the
 * history and every action work on purchase orders.
 *
 * Changes after goods arrived are PurchaseChange rows (one journal each, ledger source PURCHASE_CHANGE):
 *  - RETURN: lines sent back to the supplier (quantity ≤ received − already returned) with a reason;
 *  - VOID: "Delete" of anything that is not a plain draft — every unit still counted as received goes
 *    back (stock out), the order is marked deleted with its reason and stays in the history;
 *  - EDIT: a received purchase corrected (received quantity, unit cost, ordered quantity), reason required.
 *
 * Stock: units going out leave the order's location at the purchase cost (the location's average cost
 * is moved back as if the receipt had not happened: (value − qty × cost) / remaining qty), so the stock
 * value falls by the purchase cost; units coming in are a normal receipt (weighted average). A cost
 * correction re-values the units still on hand. What cannot be matched exactly (rounding, goods
 * already sold) is booked to "inventory valuation differences", never lost.
 * A unit that was already sold cannot be returned: the request is refused with the quantity in stock.
 *
 * Money: the change's `value` is at the purchase cost (negative = we owe less). Less owed is first
 * taken off this order's open goods bills (PurchaseChangeCredit, like a payment on the bill); what was
 * already paid comes back as a refund by cash / bank (bank needs the proof, as every bank transfer),
 * or stays as a credit with the supplier. More owed raises a new goods bill.
 * Supplier balance = bills − payments − prepayments − credits (see lib/ledger/reconcile.js).
 * Journal: Dr payables (credit) / Dr cash or bank (refund) / Cr inventory (stock value) and the
 * difference to inventory valuation; a positive edit is Dr inventory / Cr payables.
 */
import { d, divRound, fmt, lineAmount } from "./money.js";
import { fail, optText } from "./bizError.js";
import { lockStockRow, moveStock } from "./stockLedger.js";
import { stockRowKey } from "./dbErrors.js";
import { applyPrepaymentsTx, billDueDate, freightAllocation, sellByMap } from "./purchaseExtras.js";
import { checkProof } from "./businessFiles.js";
import { writeAudit } from "./auditLog.js";

export const poRef = (id) => `PO ${String(id).slice(-6).toUpperCase()}`;
export const changeRef = (c) => `${c.kind === "RETURN" ? "RN" : c.kind === "VOID" ? "DN" : "EN"}-${String(c.id).slice(-6).toUpperCase()}`;

const scaleOf = (sellBy) => (sellBy === "WEIGHT" ? 1000n : 1n);

/** Unit cost that makes `qty` units worth `value` (per kg for weight goods), never below zero. */
function costFor(value, qty, sellBy) {
  if (qty <= 0) return null;
  return Math.max(0, divRound(BigInt(Math.max(0, value)) * scaleOf(sellBy), qty));
}

export async function lockOrder(tx, orgId, id) {
  const rows = await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ${String(id)} AND "organizationId" = ${orgId} FOR UPDATE`;
  if (!rows.length) throw fail(404, "PO_NOT_FOUND", "أمر الشراء غير موجود", "Order not found");
  return tx.purchaseOrder.findUnique({
    where: { id: String(id) },
    include: { lines: { orderBy: { id: "asc" } }, bills: true, prepayments: true, supplier: { select: { id: true, name: true, isActive: true } } },
  });
}

export function refuseIfVoided(order) {
  if (order?.voidedAt) throw fail(400, "PO_DELETED", "هذه المشتريات محذوفة ولا يمكن تغييرها", "This purchase was deleted and cannot be changed");
}

/** Reason: required, 3..500 characters. */
export function needReason(raw) {
  const reason = optText(raw, 500);
  if (!reason || reason.length < 3) throw fail(400, "REASON_REQUIRED", "اكتب السبب (3 أحرف على الأقل)", "Write the reason (at least 3 characters)");
  return reason;
}

/** Product names for messages. */
async function nameMap(tx, lines) {
  const rows = await tx.product.findMany({ where: { id: { in: [...new Set(lines.map((l) => l.productId))] } }, select: { id: true, name: true, nameEn: true, sellBy: true } });
  return new Map(rows.map((p) => [p.id, p]));
}

/**
 * Locks every stock row the moves touch (sorted, so two requests never deadlock) and refuses when a
 * location has fewer units than must go out. `outs`: [{ productId, variantId, qty, line }].
 */
async function lockAndCheck(tx, order, moves, names) {
  const rows = new Map();
  const keyed = moves.map((m) => ({ ...m, branchId: order.branchId, key: stockRowKey({ branchId: order.branchId, productId: m.productId, variantId: m.variantId }) }));
  for (const m of [...keyed].sort((a, b) => a.key.localeCompare(b.key))) {
    if (!rows.has(m.key)) rows.set(m.key, await lockStockRow(tx, { productId: m.productId, variantId: m.variantId || null, branchId: order.branchId }));
  }
  const need = new Map();
  for (const m of keyed) if (m.qty < 0) need.set(m.key, (need.get(m.key) || 0) + -m.qty);
  const short = [];
  for (const [key, qty] of need) {
    const onHand = Math.max(0, Number(rows.get(key).quantity) || 0);
    if (onHand < qty) {
      const m = keyed.find((x) => x.key === key);
      const p = names.get(m.productId);
      short.push({ productId: m.productId, variantId: m.variantId || null, name: p?.name || "", nameEn: p?.nameEn || p?.name || "", needed: qty, inStock: onHand });
    }
  }
  if (short.length) {
    const en = short.map((s) => `${s.nameEn}: ${s.inStock} in stock, ${s.needed} needed`).join("; ");
    const ar = short.map((s) => `${s.name}: المتوفر ${s.inStock}، المطلوب ${s.needed}`).join("؛ ");
    throw fail(
      409,
      "STOCK_ALREADY_SOLD",
      `لا يمكن إخراج هذه الكمية: جزء منها بيع أو نُقل من الموقع. ${ar}`,
      `This quantity cannot go out: some of it was already sold or moved from this location. ${en}`,
      { short },
    );
  }
  return rows;
}

/** Units out at the purchase cost; the location's average moves back. Returns the stock value change. */
async function issueAtCost(tx, { orgId, userId, order, line, qty, unitCost, sellBy, note }) {
  const row = await lockStockRow(tx, { productId: line.productId, variantId: line.variantId || null, branchId: order.branchId });
  const onHand = Math.max(0, Number(row.quantity) || 0);
  const oldCost = row.unitCost != null ? d(row.unitCost) : d(unitCost);
  const before = lineAmount(oldCost, onHand, sellBy);
  const nextQty = onHand - qty;
  const target = before - lineAmount(unitCost, qty, sellBy);
  const newCost = nextQty > 0 ? costFor(target, nextQty, sellBy) : oldCost;
  await moveStock(tx, { orgId, userId, productId: line.productId, variantId: line.variantId || null, branchId: order.branchId, delta: -qty, reason: "RECEIPT", note });
  if (newCost !== oldCost || row.unitCost == null) {
    if (line.variantId) await tx.variantStock.update({ where: { id: row.id }, data: { unitCost: newCost } });
    else await tx.inventory.update({ where: { id: row.id }, data: { unitCost: newCost } });
  }
  return lineAmount(newCost, nextQty, sellBy) - before;
}

/** Units in at a cost (weighted average). Returns the stock value change. */
async function receiveAtCost(tx, { orgId, userId, order, line, qty, unitCost, sellBy, note }) {
  const row = await lockStockRow(tx, { productId: line.productId, variantId: line.variantId || null, branchId: order.branchId });
  const onHand = Math.max(0, Number(row.quantity) || 0);
  const before = row.unitCost != null ? lineAmount(d(row.unitCost), onHand, sellBy) : 0;
  const r = await moveStock(tx, { orgId, userId, productId: line.productId, variantId: line.variantId || null, branchId: order.branchId, delta: qty, reason: "RECEIPT", note, receiptUnitCost: unitCost });
  return lineAmount(d(r.unitCost), r.after, sellBy) - before;
}

/** Cost correction of `units` received units by `delta` dirhams: the part still on hand is re-valued. */
async function revalue(tx, { order, line, units, delta, sellBy }) {
  if (!delta || units <= 0) return 0;
  const row = await lockStockRow(tx, { productId: line.productId, variantId: line.variantId || null, branchId: order.branchId });
  const onHand = Math.max(0, Number(row.quantity) || 0);
  if (onHand <= 0) return 0;
  const part = onHand >= units ? delta : divRound(BigInt(delta) * BigInt(onHand), units);
  if (!part) return 0;
  const oldCost = row.unitCost != null ? d(row.unitCost) : d(line.unitCost);
  const before = lineAmount(oldCost, onHand, sellBy);
  const newCost = costFor(before + part, onHand, sellBy);
  if (line.variantId) await tx.variantStock.update({ where: { id: row.id }, data: { unitCost: newCost } });
  else await tx.inventory.update({ where: { id: row.id }, data: { unitCost: newCost } });
  return lineAmount(newCost, onHand, sellBy) - before;
}

/**
 * Settles "we owe less by `amount`": first off this order's open goods bills (oldest first), then the
 * rest as a refund (CASH / BANK, proof for bank) or as a credit with the supplier (CREDIT).
 */
async function settleLess(tx, { orgId, userId, order, changeId, amount, refund }) {
  const bills = await tx.$queryRaw`
    SELECT id, amount, "amountPaid" FROM "SupplierBill"
    WHERE "purchaseOrderId" = ${order.id} AND kind = 'GOODS' AND "amountPaid" < amount
    ORDER BY "createdAt", id FOR UPDATE`;
  let left = amount;
  let applied = 0;
  for (const b of bills) {
    if (left <= 0) break;
    const take = Math.min(left, d(b.amount) - d(b.amountPaid));
    if (take <= 0) continue;
    await tx.purchaseChangeCredit.create({ data: { changeId, billId: b.id, amount: take } });
    const paid = d(b.amountPaid) + take;
    await tx.supplierBill.update({ where: { id: b.id }, data: { amountPaid: paid, status: paid >= d(b.amount) ? "PAID" : "PARTIAL" } });
    left -= take;
    applied += take;
  }
  const out = { creditAmount: applied, creditApplied: applied, refundAmount: 0, refundMethod: null, refundReference: null, refundProofFileId: null };
  if (left > 0) {
    const method = String(refund?.method || "CREDIT").toUpperCase();
    if (method === "CASH" || method === "BANK") {
      out.refundAmount = left;
      out.refundMethod = method;
      out.refundReference = optText(refund?.reference, 120);
      out.refundProofFileId = await checkProof(tx, { orgId, userId, method, proofFileId: refund?.proofFileId });
    } else if (method === "CREDIT") {
      out.creditAmount += left;
    } else {
      throw fail(400, "REFUND_METHOD_INVALID", "اختر: استرداد نقدي أو بنكي، أو رصيد لدى المورد", "Choose: refund by cash, by bank, or keep as a credit with the supplier");
    }
  }
  return out;
}

/** Money already settled on this order's goods bills and how much is still open (dirhams). */
export function openOnBills(order) {
  return (order.bills || []).filter((b) => b.kind !== "FREIGHT").reduce((s, b) => s + Math.max(0, d(b.amount) - d(b.amountPaid)), 0);
}

async function writeChange(tx, { orgId, userId, order, kind, reason, lines, refund, before = null, after = null }) {
  const value = lines.reduce((s, l) => s + l.value, 0);
  const stockValue = lines.reduce((s, l) => s + l.stockValue, 0);
  const change = await tx.purchaseChange.create({
    data: {
      organizationId: orgId,
      purchaseOrderId: order.id,
      supplierId: order.supplierId,
      branchId: order.branchId,
      kind,
      reason,
      value,
      stockValue,
      userId,
      ...(before ? { before } : {}),
      ...(after ? { after } : {}),
      lines: { create: lines.map((l) => ({ lineId: l.lineId, productId: l.productId, variantId: l.variantId || null, quantity: l.quantity, unitCost: l.unitCost, costBefore: l.costBefore ?? null, costAfter: l.costAfter ?? null, value: l.value, stockValue: l.stockValue })) },
    },
  });
  let money = { creditAmount: 0, creditApplied: 0, refundAmount: 0 };
  if (value < 0) {
    money = await settleLess(tx, { orgId, userId, order, changeId: change.id, amount: -value, refund });
  } else if (value > 0) {
    // More owed: a new goods bill for the difference (posted with this change's journal).
    await tx.supplierBill.create({
      data: { organizationId: orgId, supplierId: order.supplierId, purchaseOrderId: order.id, amount: value, dueDate: await billDueDate(tx, order), userId, purchaseChangeId: change.id, note: `${changeRef(change)}` },
    });
    await applyPrepaymentsTx(tx, order.id);
  }
  return tx.purchaseChange.update({ where: { id: change.id }, data: money, include: { lines: true, credits: true, bills: true } });
}

/** Return lines to the supplier. `items`: [{ lineId, quantity }]. */
export async function returnTx(tx, { orgId, userId, orderId, version, items, reason, refund, kind = "RETURN" }) {
  const order = await lockOrder(tx, orgId, orderId);
  refuseIfVoided(order);
  if (version != null && order.version !== version) throw staleOf(order);
  const reasonText = needReason(reason);
  const sellBy = await sellByMap(tx, order.lines);
  const names = await nameMap(tx, order.lines);
  const picks = [];
  for (const it of Array.isArray(items) ? items : []) {
    const qty = Number(it?.quantity);
    if (!qty) continue;
    const line = order.lines.find((l) => l.id === String(it?.lineId || ""));
    if (!line) throw fail(400, "PO_LINE_NOT_FOUND", "السطر غير موجود في هذه المشتريات", "A line is not on this purchase");
    const room = line.quantityReceived - line.quantityReturned;
    if (!Number.isInteger(qty) || qty < 0 || qty > room) {
      const p = names.get(line.productId);
      throw fail(400, "RETURN_TOO_MUCH", `لا يمكن إرجاع أكثر من المستلم ناقص المرتجع (${p?.name || ""}: ${room})`, `You cannot return more than received minus already returned (${p?.nameEn || p?.name || ""}: ${room})`, { lineId: line.id, max: room });
    }
    picks.push({ line, qty });
  }
  if (!picks.length) throw fail(400, "RETURN_EMPTY", "اختر سطراً وكمية للإرجاع", "Choose a line and a quantity to return");
  await lockAndCheck(tx, order, picks.map((p) => ({ productId: p.line.productId, variantId: p.line.variantId, qty: -p.qty })), names);
  const note = `${kind === "VOID" ? "Purchase deleted" : "Return to supplier"} ${poRef(order.id)}`;
  const lines = [];
  for (const { line, qty } of picks) {
    const sb = sellBy.get(line.productId);
    const stockValue = await issueAtCost(tx, { orgId, userId, order, line, qty, unitCost: line.unitCost, sellBy: sb, note });
    await tx.purchaseOrderLine.update({ where: { id: line.id }, data: { quantityReturned: { increment: qty } } });
    lines.push({ lineId: line.id, productId: line.productId, variantId: line.variantId, quantity: -qty, unitCost: line.unitCost, value: -lineAmount(line.unitCost, qty, sb), stockValue });
  }
  const change = await writeChange(tx, { orgId, userId, order, kind, reason: reasonText, lines, refund });
  await tx.purchaseOrder.update({ where: { id: order.id }, data: { updatedAt: new Date() } });
  return { order, change };
}

function staleOf(order) {
  const err = fail(409, "STALE_EDIT", "تم تعديل هذا السجل من قِبل شخص آخر. أعد التحميل وحاول مرة أخرى.", "This record was changed by someone else. Reload and try again.", { currentVersion: order.version });
  return err;
}

/** True when the order can simply be removed: nothing received, no money of any kind on it. */
export function isPlainDraft(order) {
  return ["DRAFT", "SENT"].includes(order.status) && !order.voidedAt && order.lines.every((l) => l.quantityReceived === 0) && !(order.bills || []).length && !(order.prepayments || []).length;
}

/**
 * Delete: a plain draft / unreceived order without money is removed; anything else is voided with a
 * reason (every unit still counted as received goes back to the supplier).
 * Returns { deleted: true } or { voided: true, change }.
 */
export async function deleteTx(tx, { orgId, userId, orderId, version, reason, refund }) {
  const order = await lockOrder(tx, orgId, orderId);
  refuseIfVoided(order);
  if (version != null && order.version !== version) throw staleOf(order);
  if (isPlainDraft(order)) {
    const files = await tx.businessFile.findMany({ where: { purchaseOrderId: order.id }, select: { id: true, storagePath: true, fileName: true } });
    await tx.purchaseOrder.delete({ where: { id: order.id } });
    return { deleted: true, order, files };
  }
  const reasonText = needReason(reason);
  let change = null;
  const items = order.lines.filter((l) => l.quantityReceived - l.quantityReturned > 0).map((l) => ({ lineId: l.id, quantity: l.quantityReceived - l.quantityReturned }));
  if (items.length) {
    ({ change } = await returnTx(tx, { orgId, userId, orderId: order.id, version: null, items, reason: reasonText, refund, kind: "VOID" }));
  }
  await tx.purchaseOrder.update({
    where: { id: order.id },
    data: { voidedAt: new Date(), voidReason: reasonText, voidedByUserId: userId, ...(["DRAFT", "SENT"].includes(order.status) ? { status: "CANCELLED" } : {}) },
  });
  return { voided: true, order, change };
}

const editLineOf = (l) => ({ id: l.id, productId: l.productId, variantId: l.variantId || null, quantity: l.quantity, quantityReceived: l.quantityReceived, quantityReturned: l.quantityReturned, unitCost: fmt(d(l.unitCost)) });

/**
 * Edit. Before anything is received: supplier, lines (add / remove / change), terms, note — freely.
 * After: reason required; per line the received quantity (correction), the unit cost and (while still
 * open) the ordered quantity; stock and money follow through the ledger. Lines cannot be added or
 * removed once goods arrived, and the supplier stays.
 * `body`: { supplierId?, note?, expectedDate?, paymentTermsDays?, paymentDueDate?, lines: [{ id?, productId?, variantId?, quantity, quantityReceived?, unitCost }], reason? }
 */
export async function editTx(tx, { orgId, userId, orderId, version, body, parsed }) {
  const order = await lockOrder(tx, orgId, orderId);
  refuseIfVoided(order);
  if (order.version !== version) throw staleOf(order);
  if (order.status === "CANCELLED") throw fail(400, "PO_CANCELLED", "أمر الشراء ملغى", "This purchase order is cancelled");
  const received = order.lines.some((l) => l.quantityReceived > 0) || ["PARTIALLY_RECEIVED", "RECEIVED"].includes(order.status);
  const before = { supplierId: order.supplierId, note: order.note, lines: order.lines.map(editLineOf), terms: { expectedDate: order.expectedDate, paymentTermsDays: order.paymentTermsDays, paymentDueDate: order.paymentDueDate } };
  const head = parsed.head;
  if (!received) return editOpenTx(tx, { orgId, userId, order, body, parsed, before });

  const reasonText = needReason(body?.reason);
  if (parsed.supplierId && parsed.supplierId !== order.supplierId) {
    throw fail(400, "PO_SUPPLIER_LOCKED", "لا يمكن تغيير المورد بعد استلام البضاعة (الفواتير باسمه)", "The supplier cannot change after goods were received (the bills are in its name)");
  }
  const sellBy = await sellByMap(tx, order.lines);
  const names = await nameMap(tx, order.lines);
  const wanted = new Map();
  for (const l of parsed.lines) {
    if (!l.id || !order.lines.some((x) => x.id === l.id)) {
      throw fail(400, "PO_LINES_LOCKED", "لا يمكن إضافة أو حذف أسطر بعد استلام البضاعة — استخدم الإرجاع", "Lines cannot be added or removed after goods were received. Use Return instead.");
    }
    wanted.set(l.id, l);
  }
  if (wanted.size !== order.lines.length) {
    throw fail(400, "PO_LINES_LOCKED", "لا يمكن إضافة أو حذف أسطر بعد استلام البضاعة — استخدم الإرجاع", "Lines cannot be added or removed after goods were received. Use Return instead.");
  }
  const plan = [];
  for (const line of order.lines) {
    const w = wanted.get(line.id);
    const rec = w.quantityReceived == null ? line.quantityReceived : w.quantityReceived;
    const cost = w.unitCost;
    const p = names.get(line.productId);
    if (!Number.isInteger(rec) || rec < line.quantityReturned) {
      throw fail(400, "RECEIVED_BELOW_RETURNED", `الكمية المستلمة لا تقل عن المرتجع (${p?.name || ""}: ${line.quantityReturned})`, `The received quantity cannot be below what was already returned (${p?.nameEn || p?.name || ""}: ${line.quantityReturned})`);
    }
    let qty = order.status === "RECEIVED" ? rec : Math.max(w.quantity, rec);
    if (!Number.isInteger(qty) || qty < 1) qty = Math.max(1, rec);
    plan.push({ line, rec, cost, qty, dq: rec - line.quantityReceived, sb: sellBy.get(line.productId) });
  }
  await lockAndCheck(tx, order, plan.filter((x) => x.dq !== 0).map((x) => ({ productId: x.line.productId, variantId: x.line.variantId, qty: x.dq })), names);
  const note = `Purchase edit ${poRef(order.id)}`;
  const lines = [];
  for (const x of plan) {
    const { line, sb } = x;
    let value = 0;
    let stockValue = 0;
    if (x.dq < 0) {
      stockValue += await issueAtCost(tx, { orgId, userId, order, line, qty: -x.dq, unitCost: line.unitCost, sellBy: sb, note });
      value -= lineAmount(line.unitCost, -x.dq, sb);
    }
    // Cost correction on the units that stay received (net of returns).
    const units = Math.min(line.quantityReceived, x.rec) - line.quantityReturned;
    if (x.cost !== d(line.unitCost) && units > 0) {
      const delta = lineAmount(x.cost, units, sb) - lineAmount(line.unitCost, units, sb);
      value += delta;
      stockValue += await revalue(tx, { order, line, units, delta, sellBy: sb });
    }
    if (x.dq > 0) {
      stockValue += await receiveAtCost(tx, { orgId, userId, order, line, qty: x.dq, unitCost: x.cost, sellBy: sb, note });
      value += lineAmount(x.cost, x.dq, sb);
    }
    if (x.rec !== line.quantityReceived || x.cost !== d(line.unitCost) || x.qty !== line.quantity) {
      await tx.purchaseOrderLine.update({ where: { id: line.id }, data: { quantityReceived: x.rec, unitCost: x.cost, quantity: x.qty } });
    }
    if (value || stockValue || x.dq) {
      lines.push({ lineId: line.id, productId: line.productId, variantId: line.variantId, quantity: x.dq, unitCost: x.cost, costBefore: d(line.unitCost), costAfter: x.cost, value, stockValue });
    }
  }
  const nextStatus = plan.every((x) => x.rec >= x.qty) ? "RECEIVED" : order.status;
  await tx.purchaseOrder.update({ where: { id: order.id }, data: { ...head, ...(nextStatus !== order.status ? { status: nextStatus } : {}) } });
  const fresh = await tx.purchaseOrder.findUnique({ where: { id: order.id }, include: { lines: { orderBy: { id: "asc" } } } });
  const after = { supplierId: fresh.supplierId, note: fresh.note, lines: fresh.lines.map(editLineOf), terms: { expectedDate: fresh.expectedDate, paymentTermsDays: fresh.paymentTermsDays, paymentDueDate: fresh.paymentDueDate } };
  let change = null;
  if (lines.length) {
    change = await writeChange(tx, { orgId, userId, order, kind: "EDIT", reason: reasonText, lines, refund: { method: "CREDIT" }, before, after });
  }
  await writeAudit({
    userId,
    action: "PURCHASE_EDIT",
    entityType: "PurchaseOrder",
    entityId: order.id,
    branchId: order.branchId,
    summary: `${poRef(order.id)} edited after receipt: ${reasonText}${change ? ` (${change.value >= 0 ? "+" : ""}${fmt(change.value)})` : ""}`,
    meta: { reason: reasonText, before, after, changeId: change?.id || null },
  }, tx);
  return { order, change, received: true };
}

/** Edit before anything was received: the order is rewritten (lines matched by id). */
async function editOpenTx(tx, { orgId, userId, order, parsed, before }) {
  const supplierId = parsed.supplierId || order.supplierId;
  if (supplierId !== order.supplierId) {
    if ((order.prepayments || []).length || (order.bills || []).length) {
      throw fail(400, "PO_SUPPLIER_LOCKED_MONEY", "لا يمكن تغيير المورد: توجد دفعات أو فواتير على هذا الأمر", "The supplier cannot change: there are payments or bills on this order");
    }
    const s = await tx.supplier.findFirst({ where: { id: supplierId, organizationId: orgId, isActive: true, isFreight: false } });
    if (!s) throw fail(400, "SUPPLIER_REQUIRED", "اختر مورداً نشطاً", "Choose an active supplier");
  }
  if (!parsed.lines.length) throw fail(400, "PO_LINES_REQUIRED", "أضف سطراً واحداً على الأقل", "Add at least one line");
  const keep = new Set(parsed.lines.filter((l) => l.id).map((l) => l.id));
  for (const l of parsed.lines) {
    if (l.id && !order.lines.some((x) => x.id === l.id)) throw fail(400, "PO_LINE_NOT_FOUND", "السطر غير موجود في هذه المشتريات", "A line is not on this purchase");
  }
  // Prepayments cannot be more than the new order value.
  const sellBy = await sellByMap(tx, parsed.lines);
  const value = parsed.lines.reduce((s, l) => s + lineAmount(l.unitCost, l.quantity, sellBy.get(l.productId)), 0);
  const prepaid = (order.prepayments || []).reduce((s, p) => s + d(p.amount), 0);
  if (prepaid > value) {
    throw fail(400, "PO_VALUE_BELOW_PREPAID", `قيمة الأمر الجديدة أقل من الدفعات المقدمة (${fmt(prepaid)})`, `The new order value is less than the prepayments (${fmt(prepaid)})`);
  }
  for (const l of order.lines) if (!keep.has(l.id)) await tx.purchaseOrderLine.delete({ where: { id: l.id } });
  for (const l of parsed.lines) {
    const data = { productId: l.productId, variantId: l.variantId || null, quantity: l.quantity, unitCost: l.unitCost };
    if (l.id) await tx.purchaseOrderLine.update({ where: { id: l.id }, data });
    else await tx.purchaseOrderLine.create({ data: { ...data, orderId: order.id } });
  }
  await tx.purchaseOrder.update({ where: { id: order.id }, data: { ...parsed.head, supplierId } });
  const fresh = await tx.purchaseOrder.findUnique({ where: { id: order.id }, include: { lines: { orderBy: { id: "asc" } } } });
  // Freight bills already on the order are spread again over the new lines (nothing received yet).
  const freight = (order.bills || []).filter((b) => b.kind === "FREIGHT");
  if (freight.length) {
    const sb = await sellByMap(tx, fresh.lines);
    for (const b of freight) await tx.supplierBill.update({ where: { id: b.id }, data: { freightAllocation: freightAllocation(fresh, sb, d(b.amount)) } });
  }
  const after = { supplierId: fresh.supplierId, note: fresh.note, lines: fresh.lines.map(editLineOf), terms: { expectedDate: fresh.expectedDate, paymentTermsDays: fresh.paymentTermsDays, paymentDueDate: fresh.paymentDueDate } };
  const reason = optText(parsed.reason, 500);
  await writeAudit({
    userId,
    action: "PURCHASE_EDIT",
    entityType: "PurchaseOrder",
    entityId: order.id,
    branchId: order.branchId,
    summary: `${poRef(order.id)} edited${reason ? `: ${reason}` : ""}`,
    meta: { reason, before, after },
  }, tx);
  return { order, change: null, received: false };
}
