/**
 * fix-sh: changing a posted till sale from Sales history (docs/testing/sales-history.md).
 *
 *  - editSale: reason required, NFR-13 version. Lines (quantity, price, add / remove a product),
 *    customer and note. Stock moves only by the difference, through the stock ledger. The due is
 *    recomputed and the customer's account follows it. The sale journal is reversed and re-posted
 *    (Sale.revision → GL event EDIT:<n>, lib/ledger/sources.js). Refused once the sale has
 *    returns, when it is deleted, a website order or out for delivery. An edit that would leave
 *    the customer paid more than the new total must say that the difference is given back; that
 *    is only allowed while the till session that took the money is still open (a closed cash-up
 *    is never changed — after the close, money goes back through a Sale return).
 *  - voidSale ("Delete"): reason required, version. The sale is kept and shown as Deleted; it
 *    leaves reports, finance and the GL (invoiceStatus CANCELLED → the existing CANCEL reversal).
 *    Every line's stock comes back (CANCEL movements). The money taken is recorded as given back
 *    (Refund rows of kind SALE_VOID, one per tender), from the till session open now at the
 *    sale's location (cash leaves that drawer) or, with no open session, as a recorded reversal
 *    outside the drawer. What was on the customer's account comes off it. Refused once the sale
 *    has returns.
 *  - receiveDuePayment: money received later against this sale's due. Same rules as the other
 *    collections: a customer-account PAYMENT that names the sale, waiting for the accountant's
 *    confirmation, proof required for a bank transfer, cash needs an open till session.
 * All amounts are whole dirhams (NFR-03).
 */
import { fail } from "./bizError.js";
import { d, fmt, lineAmount, toDirhams } from "./money.js";
import { moveStock } from "./stockLedger.js";
import { stockRowKey } from "./dbErrors.js";
import { heldQuantity } from "./webOrder.js";
import { saleUnitCost } from "./productCosts.js";
import { writeAudit } from "./auditLog.js";
import { requireVersion, assertVersion, versionedUpdate } from "./recordVersion.js";
import { checkProof } from "./businessFiles.js";

export const TX = { maxWait: 10000, timeout: 60000 };

function parseSplits(splits) {
  if (typeof splits === "string") {
    try {
      return JSON.parse(splits);
    } catch {
      return [];
    }
  }
  return Array.isArray(splits) ? splits : [];
}

/** Reason text: required, 3..300 characters. */
export function requireReason(raw) {
  const reason = raw != null ? String(raw).trim() : "";
  if (reason.length < 3) throw fail(400, "REASON_REQUIRED", "اكتب سبب التغيير (3 أحرف على الأقل)", "Enter the reason for the change (at least 3 characters)");
  return reason.slice(0, 300);
}

/** Lock the sale row and load what the checks need. */
async function lockSale(tx, orgId, saleId) {
  const locked = await tx.$queryRaw`
    SELECT s.id FROM "Sale" s JOIN "Branch" b ON b.id = s."branchId"
    WHERE s.id = ${saleId} AND b."organizationId" = ${orgId} FOR UPDATE OF s`;
  if (!locked.length) throw fail(404, "SALE_NOT_FOUND", "الفاتورة غير موجودة", "Sale not found");
  return tx.sale.findUnique({
    where: { id: saleId },
    include: {
      items: { include: { product: { select: { id: true, name: true, nameEn: true, sellBy: true, cost: true } }, variant: { select: { id: true, cost: true } } }, orderBy: { id: "asc" } },
      refunds: { select: { id: true, kind: true, total: true } },
      customerAccountLedgers: { select: { id: true, entryType: true, amount: true, confirmStatus: true, customerId: true } },
      dispatchJob: { select: { id: true, status: true } },
      customer: { select: { id: true, name: true } },
    },
  });
}

function assertScope(user, sale) {
  if (user.role !== "ADMIN" && user.branchId && sale.branchId !== user.branchId) {
    throw fail(403, "SALE_OTHER_LOCATION", "هذه الفاتورة من موقع آخر", "This sale belongs to another location");
  }
}

/** Shared refusals for edit and delete. */
function assertChangeable(sale, what) {
  if (sale.voidedAt) throw fail(409, "SALE_DELETED", "هذه الفاتورة محذوفة", "This sale was already deleted");
  if (sale.invoiceStatus === "CANCELLED" || sale.webStatus === "CANCELLED") {
    throw fail(400, "SALE_CANCELLED", "هذه الفاتورة ملغاة", "This sale is cancelled");
  }
  if (sale.orderChannel === "WEBSITE") {
    throw fail(400, "SALE_WEBSITE_ORDER", "طلبات الموقع تُدار من صفحة الطلبات الإلكترونية", "Website orders are changed from Online orders");
  }
  if (sale.refunds.some((r) => r.kind === "RETURN")) {
    throw what === "edit"
      ? fail(400, "SALE_HAS_RETURNS", "لا يمكن تعديل فاتورة عليها مرتجعات — المرتجعات حُسبت على الأسطر الحالية", "This sale has returns, so it can't be edited: the returns were worked out from its current lines")
      : fail(400, "SALE_HAS_RETURNS", "لا يمكن حذف فاتورة عليها مرتجعات — المرتجعات أعادت جزءاً من المال والبضاعة", "This sale has returns, so it can't be deleted: part of its money and goods already went back");
  }
  if (sale.dispatchJob && sale.dispatchJob.status !== "CANCELLED") {
    throw fail(400, "SALE_HAS_DELIVERY", "هذه الفاتورة مرسلة للتوصيل — غيّرها من شاشة التوصيل", "This sale is out for delivery. Change it from the delivery screens");
  }
}

/** Due payments received on this sale (not rejected), dirhams. */
function collectedOn(sale) {
  return sale.customerAccountLedgers
    .filter((l) => l.entryType === "PAYMENT" && l.confirmStatus !== "REJECTED")
    .reduce((a, l) => a + Math.abs(d(l.amount)), 0);
}

/** What the sale put on a customer's account (SALE_CREDIT entries), by customer. */
function creditsByCustomer(sale) {
  const out = new Map();
  for (const l of sale.customerAccountLedgers) {
    if (l.entryType !== "SALE_CREDIT") continue;
    out.set(l.customerId, (out.get(l.customerId) || 0) + d(l.amount));
  }
  return out;
}

async function accountEntry(tx, { orgId, userId, sale, customerId, amount, note }) {
  if (!amount) return;
  await tx.customerAccountLedger.create({
    data: { organizationId: orgId, customerId, branchId: sale.branchId, entryType: "SALE_CREDIT", amount, saleId: sale.id, note, createdByUserId: userId },
  });
  await tx.customer.update({ where: { id: customerId }, data: { accountBalance: { increment: amount } } });
}

function statusFor(total, paid) {
  const due = total - paid;
  return due <= 0 ? "PAID" : paid > 0 ? "PARTIAL" : "ISSUED";
}

function snapshot(sale) {
  return {
    total: fmt(sale.total),
    amountPaid: fmt(sale.amountPaid),
    amountDue: fmt(sale.amountDue),
    customerId: sale.customerId || null,
    orderNote: sale.orderNote || null,
    lines: sale.items.map((it) => ({ id: it.id, productId: it.productId, variantId: it.variantId || null, quantity: it.quantity, unitPrice: fmt(it.unitPrice), subtotal: fmt(it.subtotal), isFree: it.isFree })),
  };
}

const keyOf = (productId, variantId) => `${productId}|${variantId || ""}`;

/**
 * Edit a posted sale. body: { version, reason, lines: [{ id?, productId?, variantId?, quantity,
 * unitPrice? }], customerId? (null = walk-in, undefined = keep), orderNote?, giveBack?, giveBackMethod? }
 */
export async function editSale(prisma, req, saleId) {
  const orgId = req.user.organizationId;
  const userId = req.user.sub;
  const body = req.body || {};
  const version = requireVersion(req);
  const reason = requireReason(body.reason);
  if (!Array.isArray(body.lines) || !body.lines.length) {
    throw fail(400, "SALE_EDIT_NO_LINES", "يجب أن تبقى في الفاتورة سطر واحد على الأقل — لحذفها استخدم «حذف»", "A sale needs at least one line. To remove the whole sale, use Delete");
  }

  const out = await prisma.$transaction(async (tx) => {
    const sale = await lockSale(tx, orgId, saleId);
    assertScope(req.user, sale);
    assertVersion(sale, version);
    assertChangeable(sale, "edit");
    const before = snapshot(sale);

    // ---- lines
    const oldById = new Map(sale.items.map((it) => [it.id, it]));
    const seen = new Set();
    const next = [];
    for (const raw of body.lines) {
      const id = raw?.id ? String(raw.id) : "";
      let old = null;
      let product;
      let variant = null;
      if (id) {
        old = oldById.get(id);
        if (!old) throw fail(400, "SALE_EDIT_LINE_UNKNOWN", "سطر غير موجود في هذه الفاتورة", "A line is not on this sale");
        if (seen.has(id)) throw fail(400, "SALE_EDIT_LINE_TWICE", "السطر مكرر في التعديل", "A line is listed twice");
        seen.add(id);
        product = await tx.product.findUnique({ where: { id: old.productId } });
        if (old.variantId) variant = await tx.productVariant.findUnique({ where: { id: old.variantId } });
      } else {
        product = await tx.product.findFirst({ where: { id: String(raw?.productId || ""), organizationId: orgId }, include: { variants: { select: { id: true, isActive: true } } } });
        if (!product) throw fail(400, "SALE_EDIT_PRODUCT_UNKNOWN", "المنتج غير موجود", "Product not found");
        if (product.isActive === false) throw fail(400, "SALE_EDIT_PRODUCT_INACTIVE", "المنتج غير منشور", "This product is not active");
        if (raw?.variantId) {
          variant = await tx.productVariant.findFirst({ where: { id: String(raw.variantId), productId: product.id, organizationId: orgId } });
          if (!variant || !variant.isActive) throw fail(400, "SALE_EDIT_VARIANT", "الصنف غير متاح", "This variant can't be sold");
        } else if (product.variants.length) {
          throw fail(400, "SALE_EDIT_VARIANT_REQUIRED", "اختر صنفاً لهذا المنتج", "Choose a variant for this product");
        }
      }
      const rawQty = Number(raw?.quantity);
      const qty = product.sellBy === "WEIGHT" ? Math.round(rawQty) : rawQty;
      if (!Number.isFinite(rawQty) || !Number.isInteger(qty) || qty < 1) {
        throw fail(400, "SALE_EDIT_QTY", "أدخل كمية صحيحة أكبر من صفر (أو وزناً بالغرام)", "Enter a whole quantity above zero (or a weight in grams)");
      }
      const isFree = old ? old.isFree : false;
      let unitPrice;
      if (isFree) unitPrice = d(old.unitPrice);
      else if (raw?.unitPrice != null && String(raw.unitPrice).trim() !== "") {
        unitPrice = toDirhams(raw.unitPrice);
        if (unitPrice == null) throw fail(400, "SALE_EDIT_PRICE", "سعر غير صالح (رقمان عشريان على الأكثر)", "Enter a valid price (at most 2 decimals)");
      } else unitPrice = old ? d(old.unitPrice) : variant ? d(variant.price) : d(product.price);
      const subtotal = isFree ? 0 : lineAmount(unitPrice, qty, product.sellBy);
      // An unchanged line keeps its offer discount; a changed line is charged at its new price.
      const unchanged = old && old.quantity === qty && d(old.unitPrice) === unitPrice;
      next.push({ old, product, variant, productId: product.id, variantId: variant?.id || null, quantity: qty, unitPrice, subtotal, isFree, discountAmount: unchanged ? d(old.discountAmount) : 0 });
    }

    // ---- totals
    const goods = next.reduce((a, l) => a + l.subtotal, 0);
    const offers = next.reduce((a, l) => a + l.discountAmount, 0);
    const manual = Math.min(d(sale.discountAmount), Math.max(0, goods - offers));
    const total = Math.max(0, goods - offers - manual) + d(sale.deliveryFee);
    const collected = collectedOn(sale);
    let amountPaid = d(sale.amountPaid);
    let paymentSplits = sale.paymentMethod === "SPLIT" ? parseSplits(sale.paymentSplits).map((r) => ({ method: String(r.method).toUpperCase(), amount: d(r.amount) })) : null;
    let giveBack = 0;
    let giveBackMethod = null;
    if (amountPaid + collected > total) {
      if (collected > 0) {
        throw fail(400, "SALE_EDIT_BELOW_COLLECTED", "استُلمت دفعات على المتبقي من هذه الفاتورة، والإجمالي الجديد أقل من المدفوع — استخدم «إرجاع» بدلاً من ذلك", "Due payments were already received on this sale and the new total is below what was paid. Use Sale return instead");
      }
      giveBack = amountPaid - total;
      if (body.giveBack !== true) {
        throw fail(400, "SALE_EDIT_OVERPAID", `الإجمالي الجديد أقل من المدفوع بمقدار ${fmt(giveBack)} — أكّد إرجاع الفرق للعميل`, `The new total is ${fmt(giveBack)} below what the customer paid. Confirm that the difference is given back`, { giveBack: fmt(giveBack) });
      }
      if (sale.cashSessionId) {
        const sess = await tx.cashSession.findUnique({ where: { id: sale.cashSessionId }, select: { closedAt: true } });
        if (sess?.closedAt) {
          throw fail(400, "SALE_EDIT_SESSION_CLOSED", "صندوق هذه الفاتورة مُقفل — أرجع المال للعميل من «إرجاع» بدلاً من التعديل", "The till session of this sale is closed. Give the money back with a Sale return instead");
        }
      }
      if (paymentSplits) {
        const want = String(body.giveBackMethod || "").toUpperCase();
        const row = paymentSplits.find((r) => r.method === want) || paymentSplits.find((r) => r.method === "CASH" && r.amount >= giveBack) || paymentSplits.find((r) => r.amount >= giveBack);
        if (!row || row.amount < giveBack) {
          throw fail(400, "SALE_EDIT_GIVEBACK_METHOD", "اختر طريقة دفع تغطي المبلغ المُعاد", "Choose a payment method that covers the amount given back");
        }
        row.amount -= giveBack;
        giveBackMethod = row.method;
        paymentSplits = paymentSplits.filter((r) => r.amount > 0);
      } else giveBackMethod = sale.paymentMethod;
      amountPaid = total;
    }
    const amountDue = total - amountPaid;

    // ---- customer
    let customerId = sale.customerId;
    if (body.customerId !== undefined) {
      const want = body.customerId ? String(body.customerId) : null;
      if (want) {
        const c = await tx.customer.findFirst({ where: { id: want, organizationId: orgId }, select: { id: true } });
        if (!c) throw fail(400, "SALE_EDIT_CUSTOMER_UNKNOWN", "العميل غير موجود", "Customer not found");
      }
      if (want !== sale.customerId && collected > 0) {
        throw fail(400, "SALE_EDIT_CUSTOMER_LOCKED", "استُلمت دفعات من العميل على هذه الفاتورة — لا يمكن تغيير العميل", "Due payments were already received from this customer on this sale, so the customer can't be changed");
      }
      customerId = want;
    }
    if (amountDue > 0 && !customerId) {
      throw fail(400, "SALE_EDIT_CUSTOMER_REQUIRED", "على الفاتورة مبلغ متبقٍ — اختر العميل الذي سيدفعه", "There is money still due on this sale. Choose the customer who owes it");
    }
    if (sale.paymentMethod === "ON_ACCOUNT" && amountDue > 0 && (customerId !== sale.customerId || amountDue > d(sale.amountDue))) {
      const c = await tx.customer.findUnique({ where: { id: customerId } });
      if (!c.creditApproved) throw fail(400, "SALE_EDIT_CREDIT", "هذا العميل غير مسموح له بالشراء بالآجل", "This customer is not approved to buy on credit");
      const already = customerId === sale.customerId ? d(sale.amountDue) : 0;
      if (c.creditLimit != null && d(c.accountBalance) - already + amountDue > d(c.creditLimit)) {
        throw fail(400, "SALE_EDIT_CREDIT_LIMIT", "هذا التعديل يتجاوز حد ائتمان العميل", "This edit would pass the customer's credit limit");
      }
    }

    // ---- stock: only the difference moves, rows in a fixed order
    const oldQty = new Map();
    for (const it of sale.items) oldQty.set(keyOf(it.productId, it.variantId), (oldQty.get(keyOf(it.productId, it.variantId)) || 0) + it.quantity);
    const newQty = new Map();
    for (const l of next) newQty.set(keyOf(l.productId, l.variantId), (newQty.get(keyOf(l.productId, l.variantId)) || 0) + l.quantity);
    const keys = [...new Set([...oldQty.keys(), ...newQty.keys()])]
      .map((k) => { const [productId, variantId] = k.split("|"); return { k, productId, variantId: variantId || null, branchId: sale.branchId }; })
      .sort((a, b) => stockRowKey(a).localeCompare(stockRowKey(b)));
    const label = sale.invoiceNumber || sale.reference || sale.id.slice(-8);
    const unitCostBack = new Map(sale.items.map((it) => [keyOf(it.productId, it.variantId), it.unitCost]));
    const costNow = new Map();
    for (const r of keys) {
      const diff = (newQty.get(r.k) || 0) - (oldQty.get(r.k) || 0);
      if (diff > 0) {
        const row = r.variantId
          ? await tx.variantStock.findUnique({ where: { variantId_branchId: { variantId: r.variantId, branchId: sale.branchId } } })
          : await tx.inventory.findUnique({ where: { productId_branchId: { productId: r.productId, branchId: sale.branchId } } });
        const held = await heldQuantity(tx, { branchId: sale.branchId, productId: r.productId, variantId: r.variantId });
        if ((row?.quantity ?? 0) - held < diff) {
          const p = next.find((l) => keyOf(l.productId, l.variantId) === r.k)?.product;
          throw fail(400, "SALE_EDIT_STOCK", `لا يوجد مخزون كافٍ: ${p?.name || ""}`, `Not enough stock: ${p?.nameEn || p?.name || ""}`);
        }
        await moveStock(tx, { orgId, userId, productId: r.productId, variantId: r.variantId, branchId: sale.branchId, delta: -diff, reason: "SALE", note: `Sale ${label} edited: ${reason}` });
      } else if (diff < 0) {
        const back = unitCostBack.get(r.k);
        await moveStock(tx, { orgId, userId, productId: r.productId, variantId: r.variantId, branchId: sale.branchId, delta: -diff, reason: "CANCEL", note: `Sale ${label} edited: ${reason}`, receiptUnitCost: back != null ? d(back) : null });
      }
    }

    // ---- lines saved
    const keep = new Set(next.filter((l) => l.old).map((l) => l.old.id));
    const removed = sale.items.filter((it) => !keep.has(it.id)).map((it) => it.id);
    if (removed.length) await tx.saleItem.deleteMany({ where: { id: { in: removed } } });
    for (const l of next) {
      let unitCost = l.old ? l.old.unitCost : null;
      if (unitCost == null) {
        if (!costNow.has(keyOf(l.productId, l.variantId))) {
          const row = l.variantId
            ? await tx.variantStock.findUnique({ where: { variantId_branchId: { variantId: l.variantId, branchId: sale.branchId } } })
            : await tx.inventory.findUnique({ where: { productId_branchId: { productId: l.productId, branchId: sale.branchId } } });
          costNow.set(keyOf(l.productId, l.variantId), saleUnitCost(row, l.product, l.variant));
        }
        unitCost = costNow.get(keyOf(l.productId, l.variantId));
      }
      const data = {
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        subtotal: l.subtotal,
        discountAmount: l.discountAmount,
        unitCost: d(unitCost),
        costAmount: lineAmount(d(unitCost), l.quantity, l.product.sellBy),
      };
      if (l.old) await tx.saleItem.update({ where: { id: l.old.id }, data });
      else await tx.saleItem.create({ data: { ...data, saleId: sale.id, productId: l.productId, variantId: l.variantId, isFree: false } });
    }

    // ---- customer account follows the due (what the sale put on an account comes off it first)
    const credits = creditsByCustomer(sale);
    if (sale.paymentMethod !== "ON_DELIVERY" || credits.size) {
      const target = new Map();
      if (amountDue > 0 && customerId) target.set(customerId, amountDue);
      const who = new Set([...credits.keys(), ...target.keys()]);
      for (const cid of [...who].sort()) {
        const delta = (target.get(cid) || 0) - (credits.get(cid) || 0);
        if (delta) await accountEntry(tx, { orgId, userId, sale, customerId: cid, amount: delta, note: `Sale edited: ${reason}`.slice(0, 500) });
      }
    }

    const orderNote = body.orderNote !== undefined ? (body.orderNote ? String(body.orderNote).trim().slice(0, 500) : null) : sale.orderNote;
    const updated = await versionedUpdate(tx, "sale", {
      id: sale.id,
      version,
      data: {
        total,
        discountAmount: manual,
        promotionDiscount: offers,
        amountPaid,
        amountDue,
        invoiceStatus: statusFor(total, amountPaid),
        paidAt: amountDue <= 0 ? sale.paidAt || new Date() : null,
        dueDate: amountDue > 0 ? sale.dueDate || new Date(Date.now() + 14 * 86400000) : null,
        customerId,
        orderNote,
        ...(paymentSplits ? { paymentSplits } : {}),
        revision: { increment: 1 },
        editedAt: new Date(),
      },
      include: { items: true },
    });
    const after = snapshot(updated);
    await writeAudit({
      userId,
      action: "SALE_EDIT",
      entityType: "Sale",
      entityId: sale.id,
      branchId: sale.branchId,
      summary: `Sale ${label} edited: total ${before.total} → ${after.total}${giveBack ? `, ${fmt(giveBack)} given back (${giveBackMethod})` : ""}. Reason: ${reason}`,
      meta: { reason, before, after, giveBack: giveBack ? fmt(giveBack) : null, giveBackMethod },
    }, tx);
    return { id: sale.id, giveBack, giveBackMethod };
  }, TX);
  return out;
}

/** Tender amounts the sale actually took (dirhams), money methods only. */
function takenTenders(sale) {
  const out = [];
  if (sale.paymentMethod === "SPLIT") {
    for (const r of parseSplits(sale.paymentSplits)) if (d(r.amount) > 0) out.push({ method: String(r.method).toUpperCase(), amount: d(r.amount) });
  } else if (d(sale.amountPaid) > 0 && !["ON_ACCOUNT", "ON_DELIVERY"].includes(sale.paymentMethod)) {
    out.push({ method: sale.paymentMethod, amount: d(sale.amountPaid) });
  }
  return out;
}

/** Delete (void) a sale. body: { version, reason } */
export async function voidSale(prisma, req, saleId) {
  const orgId = req.user.organizationId;
  const userId = req.user.sub;
  const version = requireVersion(req);
  const reason = requireReason(req.body?.reason);
  return prisma.$transaction(async (tx) => {
    const sale = await lockSale(tx, orgId, saleId);
    assertScope(req.user, sale);
    assertVersion(sale, version);
    assertChangeable(sale, "delete");
    const label = sale.invoiceNumber || sale.reference || sale.id.slice(-8);

    // Stock back to the sale's location, at the cost it left with.
    const lines = [...sale.items].sort((a, b) => stockRowKey({ ...a, branchId: sale.branchId }).localeCompare(stockRowKey({ ...b, branchId: sale.branchId })));
    for (const it of lines) {
      await moveStock(tx, {
        orgId, userId, productId: it.productId, variantId: it.variantId || null, branchId: sale.branchId,
        delta: it.quantity, reason: "CANCEL", note: `Sale ${label} deleted: ${reason}`,
        receiptUnitCost: it.unitCost != null ? d(it.unitCost) : null,
      });
    }

    // Money given back, one row per tender, from the till open now at this location.
    const open = await tx.cashSession.findFirst({ where: { branchId: sale.branchId, closedAt: null }, select: { id: true } });
    const given = [];
    for (const t of takenTenders(sale)) {
      const row = await tx.refund.create({
        data: {
          branchId: sale.branchId, userId, saleId: sale.id, total: t.amount, method: t.method, kind: "SALE_VOID",
          cashSessionId: open?.id ?? null, note: `Sale deleted: ${reason}`.slice(0, 500),
        },
      });
      given.push({ id: row.id, method: t.method, amount: fmt(t.amount), fromTill: Boolean(open) });
    }

    // What the sale put on a customer's account comes off it.
    for (const [cid, amount] of creditsByCustomer(sale)) {
      if (amount) await accountEntry(tx, { orgId, userId, sale, customerId: cid, amount: -amount, note: `Sale deleted: ${reason}`.slice(0, 500) });
    }

    await versionedUpdate(tx, "sale", {
      id: sale.id,
      version,
      data: { invoiceStatus: "CANCELLED", voidedAt: new Date(), voidReason: reason, voidedByUserId: userId },
    });
    await writeAudit({
      userId,
      action: "SALE_VOID",
      entityType: "Sale",
      entityId: sale.id,
      branchId: sale.branchId,
      summary: `Sale ${label} deleted (total ${fmt(sale.total)}). Reason: ${reason}`,
      meta: { reason, before: snapshot(sale), moneyBack: given, stockBack: sale.items.map((it) => ({ productId: it.productId, variantId: it.variantId || null, quantity: it.quantity })) },
    }, tx);
    return { id: sale.id, moneyBack: given };
  }, TX);
}

const COLLECT_METHODS = ["CASH", "CARD", "ONLINE", "BANK_TRANSFER"];

/** Receive money on this sale's due. body: { amount, method, reference?, proofFileId?, note? } */
export async function receiveDuePayment(prisma, req, saleId) {
  const orgId = req.user.organizationId;
  const userId = req.user.sub;
  const body = req.body || {};
  const amount = toDirhams(body.amount, { allowZero: false });
  if (amount == null) throw fail(400, "AMOUNT_INVALID", "مبلغ غير صالح", "Enter a valid amount (at most 2 decimals)");
  const method = String(body.method || "CASH").toUpperCase();
  if (!COLLECT_METHODS.includes(method)) throw fail(400, "PAYMENT_METHOD_INVALID", "طريقة الدفع غير معروفة", "Unknown payment method");
  return prisma.$transaction(async (tx) => {
    const sale = await lockSale(tx, orgId, saleId);
    assertScope(req.user, sale);
    if (sale.voidedAt || sale.invoiceStatus === "CANCELLED") throw fail(400, "SALE_DELETED", "هذه الفاتورة محذوفة", "This sale was already deleted");
    if (sale.orderChannel === "WEBSITE") throw fail(400, "SALE_WEBSITE_ORDER", "طلبات الموقع تُدار من صفحة الطلبات الإلكترونية", "Website orders are changed from Online orders");
    if (!sale.customerId) throw fail(400, "SALE_NO_CUSTOMER", "لا يوجد عميل على هذه الفاتورة", "This sale has no customer");
    await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${sale.customerId} FOR UPDATE`;
    const open = d(sale.amountDue) - collectedOn(sale);
    if (open <= 0) throw fail(400, "SALE_NOTHING_DUE", "لا يوجد مبلغ متبقٍ على هذه الفاتورة", "Nothing is due on this sale");
    if (amount > open) throw fail(400, "SALE_PAYMENT_TOO_MUCH", `المبلغ أكبر من المتبقي (${fmt(open)})`, `The amount is more than is due (${fmt(open)})`);
    let session = null;
    if (method === "CASH") {
      session = await tx.cashSession.findFirst({ where: { branchId: sale.branchId, closedAt: null }, select: { id: true } });
      if (!session) throw fail(400, "CASH_SESSION_REQUIRED", "افتح الصندوق قبل استلام نقد", "Open the till before taking cash");
    }
    const proofFileId = await checkProof(tx, { orgId, userId, method, proofFileId: body.proofFileId });
    // Paid on delivery at the shop: the debt goes on the customer's account now (as the driver flow does).
    const hasCredit = sale.customerAccountLedgers.some((l) => l.entryType === "SALE_CREDIT");
    if (!hasCredit && d(sale.amountDue) > 0) {
      await accountEntry(tx, { orgId, userId, sale, customerId: sale.customerId, amount: d(sale.amountDue), note: "Due put on the account" });
    }
    const entry = await tx.customerAccountLedger.create({
      data: {
        organizationId: orgId, customerId: sale.customerId, branchId: sale.branchId, entryType: "PAYMENT", amount: -amount, saleId: sale.id,
        paymentMethod: method, reference: body.reference ? String(body.reference).trim().slice(0, 120) : null, proofFileId,
        note: body.note ? String(body.note).trim().slice(0, 500) : `Due payment on ${sale.invoiceNumber || sale.id.slice(-8)}`,
        createdByUserId: userId, collectedByUserId: userId, confirmStatus: "PENDING_CONFIRMATION",
      },
    });
    await tx.customer.update({ where: { id: sale.customerId }, data: { accountPending: { increment: amount } } });
    await writeAudit({
      userId,
      action: "SALE_DUE_PAYMENT",
      entityType: "Sale",
      entityId: sale.id,
      branchId: sale.branchId,
      summary: `Due payment ${fmt(amount)} ${method} on ${sale.invoiceNumber || sale.id} (awaiting confirmation)`,
      meta: { ledgerId: entry.id, amount: fmt(amount), method, cashSessionId: session?.id || null },
    }, tx);
    return { id: sale.id, ledgerId: entry.id, amount: fmt(amount), left: fmt(open - amount) };
  }, TX);
}
