/**
 * fix-ph: purchase history, the purchase detail view and the actions on a purchase (edit, delete,
 * return to the supplier). Mounted on /api/purchase-orders before the other purchase-order routers.
 * Rules: lib/purchaseChanges.js; docs/testing/purchase-history.md.
 *
 *   GET    /history            list (search, payment status, dates, location; paged)
 *   GET    /history.csv        the same rows as a CSV file (Purchasing → export)
 *   GET    /:id/detail         everything about one purchase
 *   PUT    /:id                edit (Purchasing → edit; version required; reason after receipt)
 *   DELETE /:id                delete (Purchasing → delete): drafts go, the rest is voided with a reason
 *   POST   /:id/returns        return lines to the supplier (Purchasing → edit)
 *   GET    /:id/changes/:cid   one return / deletion / edit (return note)
 */
import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { authMiddleware, hasModule, requireModule } from "../middleware/auth.js";
import { writeAudit } from "../lib/auditLog.js";
import { d, fmt, lineAmount, toDirhams } from "../lib/money.js";
import { fail, dayOf, optDate, optText } from "../lib/bizError.js";
import { requireVersion } from "../lib/recordVersion.js";
import { FILE_SELECT } from "../lib/businessFiles.js";
import { poMoney, sellByMap } from "../lib/purchaseExtras.js";
import { pairApi, poStatusPair } from "../lib/orderStatus.js";
import { qatarDayKey, qatarDayStart } from "../lib/qatarTime.js";
import { companyProfileView } from "../lib/companyProfile.js";
import { BUSINESS_DOCUMENTS_BUCKET, removeObjects } from "../lib/storage.js";
import { changeRef, deleteTx, editTx, isPlainDraft, poRef, returnTx } from "../lib/purchaseChanges.js";

const router = Router();
router.use(authMiddleware);
router.use(requireModule("purchasing", "view"));

const TX = { maxWait: 15000, timeout: 60000 };
const DAY_MS = 86400000;
const PERSON = { select: { id: true, name: true, nameEn: true } };

const LIST_INCLUDE = {
  supplier: { select: { id: true, name: true, phone: true, email: true } },
  branch: { select: { id: true, name: true, nameEn: true } },
  lines: { select: { id: true, productId: true, variantId: true, quantity: true, quantityReceived: true, quantityReturned: true, unitCost: true } },
  bills: { select: { id: true, kind: true, amount: true, amountPaid: true } },
  prepayments: { select: { amount: true, amountApplied: true } },
  changes: { select: { id: true, kind: true, value: true, creditAmount: true, creditApplied: true, refundAmount: true } },
};

export const PAYMENT_STATES = ["PAID", "PARTIAL", "DUE"];
export const FILTERS = [...PAYMENT_STATES, "DELETED", "RETURNED"];

/** One history row (amounts in dirhams). */
export function historyRow(o, sellBy) {
  const m = poMoney(o, sellBy);
  const total = m.value;
  const paid = m.paid;
  const due = Math.max(0, m.owed);
  const paymentState = total <= 0 || paid >= total ? "PAID" : paid > 0 ? "PARTIAL" : "DUE";
  const rec = o.lines.reduce((s, l) => s + l.quantityReceived, 0);
  const ret = o.lines.reduce((s, l) => s + (l.quantityReturned || 0), 0);
  const recordState = o.voidedAt ? "DELETED" : ret > 0 && ret >= rec && o.status === "RECEIVED" ? "RETURNED" : ret > 0 ? "PART_RETURNED" : null;
  const receivedState = o.lines.length && o.lines.every((l) => l.quantityReceived >= l.quantity) ? "RECEIVED" : rec > 0 ? "PART_RECEIVED" : "NOT_RECEIVED";
  return {
    id: o.id,
    number: poRef(o.id),
    createdAt: o.createdAt,
    status: o.status,
    version: o.version,
    voidedAt: o.voidedAt || null,
    voidReason: o.voidReason || null,
    supplier: o.supplier ? { id: o.supplier.id, name: o.supplier.name, phone: o.supplier.phone || null, email: o.supplier.email || null } : null,
    branch: o.branch || null,
    itemsCount: o.lines.length,
    total,
    paid,
    due,
    returnedValue: m.returnedValue,
    supplierCredit: m.creditKept,
    refunded: m.refunded,
    paymentState,
    recordState,
    receivedState,
    plainDraft: isPlainDraft(o),
  };
}

const money = (row) => ({ ...row, total: fmt(row.total), paid: fmt(row.paid), due: fmt(row.due), returnedValue: fmt(row.returnedValue), supplierCredit: fmt(row.supplierCredit), refunded: fmt(row.refunded) });

function digits(s) {
  return String(s || "").replace(/[^\d]/g, "");
}

/** Rows matching the query (newest first), before paging. */
async function historyRows(orgId, query) {
  const q = String(query.q || "").trim().slice(0, 80);
  const where = { organizationId: orgId };
  if (query.branchId) where.branchId = String(query.branchId);
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const created = {};
  if (DAY_RE.test(String(query.from || ""))) created.gte = qatarDayStart(String(query.from));
  if (DAY_RE.test(String(query.to || ""))) created.lt = new Date(qatarDayStart(String(query.to)).getTime() + DAY_MS);
  if (created.gte || created.lt) where.createdAt = created;
  if (q) {
    const ref = q.replace(/^po[\s#-]*/i, "").trim().toLowerCase();
    const num = digits(q);
    // Phone numbers are compared without spaces, + and dashes.
    const byPhone = num.length >= 3
      ? (await prisma.$queryRaw`SELECT id FROM "Supplier" WHERE "organizationId" = ${orgId} AND regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') LIKE ${`%${num}%`}`).map((r) => r.id)
      : [];
    where.OR = [
      ...(ref ? [{ id: { endsWith: ref } }, { id: { contains: ref } }] : []),
      { supplier: { name: { contains: q, mode: "insensitive" } } },
      ...(byPhone.length ? [{ supplierId: { in: byPhone } }] : []),
      { supplier: { phone: { contains: q } } },
      { note: { contains: q, mode: "insensitive" } },
    ];
  }
  const rows = await prisma.purchaseOrder.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 5000, include: LIST_INCLUDE });
  const sellBy = await sellByMap(prisma, rows.flatMap((o) => o.lines));
  let list = rows.map((o) => historyRow(o, sellBy));
  const f = String(query.payment || "").toUpperCase();
  if (PAYMENT_STATES.includes(f)) list = list.filter((r) => !r.voidedAt && r.paymentState === f);
  else if (f === "DELETED") list = list.filter((r) => r.voidedAt);
  else if (f === "RETURNED") list = list.filter((r) => r.recordState === "RETURNED" || r.recordState === "PART_RETURNED");
  return list;
}

router.get("/history", async (req, res) => {
  const list = await historyRows(req.user.organizationId, req.query);
  const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit || "50"), 10) || 50));
  const pages = Math.max(1, Math.ceil(list.length / limit));
  const page = Math.min(pages, Math.max(1, parseInt(String(req.query.page || "1"), 10) || 1));
  const live = list.filter((r) => !r.voidedAt);
  const totals = {
    count: list.length,
    total: fmt(live.reduce((s, r) => s + r.total, 0)),
    paid: fmt(live.reduce((s, r) => s + r.paid, 0)),
    due: fmt(live.reduce((s, r) => s + r.due, 0)),
  };
  res.json({ rows: list.slice((page - 1) * limit, page * limit).map(money), page, pages, limit, totals });
});

const CSV_HEAD = {
  en: ["Purchase no", "Date", "Supplier", "Supplier phone", "Location", "Items", "Total", "Paid", "Payment status", "Due", "Received", "Returned / deleted", "Reason"],
  ar: ["رقم المشتريات", "التاريخ", "المورد", "هاتف المورد", "الموقع", "الأصناف", "الإجمالي", "المدفوع", "حالة الدفع", "المستحق", "الاستلام", "مرتجع / محذوف", "السبب"],
};
const CSV_VALUES = {
  PAID: { en: "Paid", ar: "مدفوع" },
  PARTIAL: { en: "Partly paid", ar: "مدفوع جزئياً" },
  DUE: { en: "Due", ar: "مستحق" },
  DELETED: { en: "Deleted", ar: "محذوف" },
  RETURNED: { en: "Returned", ar: "مرتجع" },
  PART_RETURNED: { en: "Partly returned", ar: "مرتجع جزئياً" },
  RECEIVED: { en: "Received", ar: "مستلم" },
  PART_RECEIVED: { en: "Partly received", ar: "مستلم جزئياً" },
  NOT_RECEIVED: { en: "Not received", ar: "غير مستلم" },
};
const csvCell = (v) => {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

router.get("/history.csv", requireModule("purchasing", "export"), async (req, res) => {
  const lang = req.query.lang === "en" ? "en" : "ar";
  const list = await historyRows(req.user.organizationId, req.query);
  const lines = [CSV_HEAD[lang].map(csvCell).join(",")];
  for (const r of list) {
    const loc = r.branch ? (lang === "en" ? r.branch.nameEn || r.branch.name : r.branch.name || r.branch.nameEn) : "";
    lines.push([
      r.number, qatarDayKey(new Date(r.createdAt)), r.supplier?.name || "", r.supplier?.phone || "", loc, r.itemsCount,
      fmt(r.total), fmt(r.paid), CSV_VALUES[r.paymentState]?.[lang] || r.paymentState, fmt(r.due), CSV_VALUES[r.receivedState]?.[lang] || "",
      r.recordState ? CSV_VALUES[r.recordState]?.[lang] : "", r.voidReason || "",
    ].map(csvCell).join(","));
  }
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="purchases-${lang}.csv"`);
  res.send(`﻿${lines.join("\r\n")}\r\n`);
});

// ------------------------------------------------------------------ detail

const changeView = (c, products) => ({
  id: c.id,
  number: changeRef(c),
  kind: c.kind,
  reason: c.reason,
  createdAt: c.createdAt,
  by: c.user || null,
  value: fmt(d(c.value)),
  stockValue: fmt(d(c.stockValue)),
  creditAmount: fmt(d(c.creditAmount)),
  creditApplied: fmt(d(c.creditApplied)),
  supplierCredit: fmt(d(c.creditAmount) - d(c.creditApplied)),
  refundAmount: fmt(d(c.refundAmount)),
  refundMethod: c.refundMethod || null,
  refundReference: c.refundReference || null,
  refundProofFile: c.refundProofFile || null,
  billId: c.bills?.[0]?.id || null,
  before: c.before || null,
  after: c.after || null,
  lines: (c.lines || []).map((l) => {
    const p = products.get(l.productId);
    return { lineId: l.lineId, productId: l.productId, variantId: l.variantId, ...productNames(p, l.variantId), quantity: l.quantity, unitCost: fmt(d(l.unitCost)), costBefore: l.costBefore != null ? fmt(d(l.costBefore)) : null, costAfter: l.costAfter != null ? fmt(d(l.costAfter)) : null, value: fmt(d(l.value)) };
  }),
});

function productNames(p, variantId) {
  const v = variantId ? p?.variants?.find((x) => x.id === variantId) : null;
  return { productName: p?.name || "", productNameEn: p?.nameEn || p?.name || "", sku: v?.sku || p?.sku || null, sellBy: p?.sellBy || "UNIT", variant: v?.label || null, variantEn: v?.labelEn || v?.label || null };
}

const CHANGE_INCLUDE = { lines: true, user: PERSON, refundProofFile: { select: FILE_SELECT }, bills: { select: { id: true } } };

async function productsFor(lineSets) {
  const ids = [...new Set(lineSets.flat().map((l) => l.productId))];
  const rows = await prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, nameEn: true, sku: true, sellBy: true, variants: { select: { id: true, label: true, labelEn: true, sku: true } } } });
  return new Map(rows.map((p) => [p.id, p]));
}

router.get("/:id/detail", async (req, res) => {
  const orgId = req.user.organizationId;
  const order = await prisma.purchaseOrder.findFirst({
    where: { id: String(req.params.id), organizationId: orgId },
    include: {
      supplier: { select: { id: true, name: true, phone: true, email: true, address: true, paymentTermsDays: true, isActive: true } },
      branch: { select: { id: true, name: true, nameEn: true } },
      user: PERSON,
      lines: { orderBy: { id: "asc" } },
      bills: {
        orderBy: { createdAt: "asc" },
        include: {
          payments: { orderBy: { paidAt: "asc" }, include: { user: PERSON, proofFile: { select: FILE_SELECT } } },
          proofFile: { select: FILE_SELECT },
          supplier: { select: { id: true, name: true, isFreight: true } },
          prepaymentApplications: { select: { amount: true, createdAt: true } },
          changeCredits: { select: { amount: true, changeId: true, createdAt: true } },
        },
      },
      prepayments: { orderBy: { paidAt: "asc" }, include: { user: PERSON, proofFile: { select: FILE_SELECT } } },
      attachments: { select: FILE_SELECT, orderBy: { createdAt: "asc" } },
      changes: { orderBy: { createdAt: "asc" }, include: CHANGE_INCLUDE },
    },
  });
  if (!order) throw fail(404, "PO_NOT_FOUND", "أمر الشراء غير موجود", "Order not found");
  const sellBy = await sellByMap(prisma, order.lines);
  const products = await productsFor([order.lines, ...order.changes.map((c) => c.lines)]);
  const m = poMoney(order, sellBy);
  const row = historyRow(order, sellBy);
  const billIds = order.bills.map((b) => b.id);
  const [audit, voidedBy] = await Promise.all([
    prisma.auditLog.findMany({
      where: { OR: [{ entityType: "PurchaseOrder", entityId: order.id }, ...(billIds.length ? [{ entityType: "SupplierBill", entityId: { in: billIds } }] : [])] },
      orderBy: { createdAt: "asc" },
      take: 500,
      select: { id: true, action: true, summary: true, createdAt: true, user: { select: { id: true, name: true } } },
    }),
    order.voidedByUserId ? prisma.user.findUnique({ where: { id: order.voidedByUserId }, select: PERSON.select }) : null,
  ]);
  const can = {
    edit: await hasModule(req, "purchasing", "edit"),
    delete: await hasModule(req, "purchasing", "delete"),
    create: await hasModule(req, "purchasing", "create"),
  };
  const bill = (b) => ({
    id: b.id,
    kind: b.kind,
    supplier: b.supplier?.name || "",
    reference: b.reference || null,
    note: b.note || null,
    createdAt: b.createdAt,
    dueDate: dayOf(b.dueDate),
    amount: fmt(d(b.amount)),
    amountPaid: fmt(d(b.amountPaid)),
    owed: fmt(d(b.amount) - d(b.amountPaid)),
    status: b.status,
    fromEdit: Boolean(b.purchaseChangeId),
    prepaymentApplied: fmt(b.prepaymentApplications.reduce((s, x) => s + d(x.amount), 0)),
    credited: fmt(b.changeCredits.reduce((s, x) => s + d(x.amount), 0)),
    proofFile: b.proofFile || null,
    payments: b.payments.map((p) => ({ id: p.id, amount: fmt(d(p.amount)), method: p.method, reference: p.reference || null, note: p.note || null, paidAt: p.paidAt, by: p.user || null, proofFile: p.proofFile || null })),
  });
  res.json({
    ...money(row),
    note: order.note || null,
    expectedDate: dayOf(order.expectedDate),
    paymentTermsDays: order.paymentTermsDays,
    paymentDueDate: dayOf(order.paymentDueDate),
    createdBy: order.user || null,
    voidedBy,
    supplier: order.supplier,
    statusPair: pairApi(poStatusPair(order, m)),
    money: Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === "number" ? fmt(v) : v])),
    lines: order.lines.map((l) => {
      const p = products.get(l.productId);
      const sb = sellBy.get(l.productId);
      return {
        id: l.id,
        productId: l.productId,
        variantId: l.variantId,
        ...productNames(p, l.variantId),
        quantity: l.quantity,
        quantityReceived: l.quantityReceived,
        quantityReturned: l.quantityReturned,
        returnable: Math.max(0, l.quantityReceived - l.quantityReturned),
        outstanding: Math.max(0, l.quantity - l.quantityReceived),
        unitCost: fmt(d(l.unitCost)),
        lineTotal: fmt(lineAmount(l.unitCost, l.quantity - l.quantityReturned, sb)),
      };
    }),
    goodsBills: order.bills.filter((b) => b.kind !== "FREIGHT").map(bill),
    freightBills: order.bills.filter((b) => b.kind === "FREIGHT").map(bill),
    prepayments: order.prepayments.map((p) => ({ id: p.id, amount: fmt(d(p.amount)), amountApplied: fmt(d(p.amountApplied)), method: p.method, reference: p.reference || null, paidAt: p.paidAt, by: p.user || null, proofFile: p.proofFile || null })),
    attachments: order.attachments,
    changes: order.changes.map((c) => changeView(c, products)),
    audit: audit.map((a) => ({ id: a.id, action: a.action, summary: a.summary, createdAt: a.createdAt, user: a.user || null })),
    can,
  });
});

router.get("/:id/changes/:changeId", async (req, res) => {
  const orgId = req.user.organizationId;
  const c = await prisma.purchaseChange.findFirst({
    where: { id: String(req.params.changeId), purchaseOrderId: String(req.params.id), organizationId: orgId },
    include: { ...CHANGE_INCLUDE, supplier: { select: { id: true, name: true, phone: true, email: true, address: true } }, branch: { select: { id: true, name: true, nameEn: true } } },
  });
  if (!c) throw fail(404, "CHANGE_NOT_FOUND", "السجل غير موجود", "Record not found");
  const products = await productsFor([c.lines]);
  res.json({ ...changeView(c, products), purchaseOrderId: c.purchaseOrderId, purchaseNumber: poRef(c.purchaseOrderId), supplier: c.supplier, branch: c.branch, business: await companyProfileView(orgId) });
});

// ------------------------------------------------------------------ actions

/** Edit body → { head, supplierId, lines, reason } in dirhams; products / variants checked. */
async function parseEdit(orgId, body) {
  const head = {};
  if ("note" in body) head.note = optText(body.note, 500);
  if ("expectedDate" in body) head.expectedDate = optDate(body.expectedDate, "expectedDate");
  if ("paymentDueDate" in body) head.paymentDueDate = optDate(body.paymentDueDate, "paymentDueDate");
  if ("paymentTermsDays" in body) {
    const n = body.paymentTermsDays == null || body.paymentTermsDays === "" ? null : Number(body.paymentTermsDays);
    if (n != null && (!Number.isInteger(n) || n < 0 || n > 365)) throw fail(400, "TERMS_INVALID", "مدة السداد غير صالحة (0 إلى 365 يوماً)", "Payment terms must be 0 to 365 days");
    head.paymentTermsDays = n;
  }
  const lines = [];
  for (const raw of Array.isArray(body.lines) ? body.lines : []) {
    const quantity = Number(raw?.quantity);
    const unitCost = toDirhams(raw?.unitCost);
    const rec = raw?.quantityReceived == null || raw?.quantityReceived === "" ? null : Number(raw.quantityReceived);
    if (!Number.isInteger(quantity) || quantity < 0 || unitCost == null || (rec != null && (!Number.isInteger(rec) || rec < 0))) {
      throw fail(400, "PO_LINE_INVALID", "كل سطر يحتاج كمية صحيحة وتكلفة وحدة (منزلتان عشريتان كحد أقصى)", "Each line needs a whole quantity and a unit cost (at most 2 decimals)");
    }
    const line = { id: raw?.id ? String(raw.id) : null, quantity, unitCost, quantityReceived: rec };
    if (!line.id) {
      if (quantity < 1) throw fail(400, "PO_LINE_INVALID", "كل سطر يحتاج كمية صحيحة وتكلفة وحدة (منزلتان عشريتان كحد أقصى)", "Each line needs a whole quantity and a unit cost (at most 2 decimals)");
      const product = await prisma.product.findFirst({ where: { id: String(raw?.productId || ""), organizationId: orgId }, include: { variants: { select: { id: true } } } });
      if (!product) throw fail(400, "PRODUCT_NOT_FOUND", "منتج السطر غير موجود", "A line product was not found");
      const variantId = raw?.variantId ? String(raw.variantId) : null;
      if (variantId && !product.variants.some((v) => v.id === variantId)) throw fail(400, "VARIANT_NOT_FOUND", "الحجم غير تابع لهذا المنتج", "The variant is not on this product");
      if (!variantId && product.variants.length) throw fail(400, "VARIANT_REQUIRED", "اختر الحجم لكل منتج له أحجام", "Choose a variant for each product that has variants");
      line.productId = product.id;
      line.variantId = variantId;
    }
    lines.push(line);
  }
  return { head, supplierId: body.supplierId ? String(body.supplierId) : null, lines, reason: body.reason };
}

router.put("/:id", requireModule("purchasing", "edit"), async (req, res) => {
  const orgId = req.user.organizationId;
  const version = requireVersion(req);
  const body = req.body || {};
  const parsed = await parseEdit(orgId, body);
  const result = await prisma.$transaction(async (tx) => {
    // Open orders: existing lines keep their product; fill it in so the value check sees every line.
    const cur = await tx.purchaseOrderLine.findMany({ where: { orderId: String(req.params.id) } });
    for (const l of parsed.lines) {
      if (l.id && !l.productId) {
        const c = cur.find((x) => x.id === l.id);
        if (c) {
          l.productId = c.productId;
          l.variantId = c.variantId;
        }
      }
    }
    return editTx(tx, { orgId, userId: req.user.sub, orderId: String(req.params.id), version, body, parsed });
  }, TX);
  res.json({ ok: true, id: result.order.id, changeId: result.change?.id || null, change: result.change ? { id: result.change.id, number: changeRef(result.change), value: fmt(d(result.change.value)) } : null });
});

router.delete("/:id", requireModule("purchasing", "delete"), async (req, res) => {
  const orgId = req.user.organizationId;
  const version = requireVersion(req);
  const body = req.body || {};
  const result = await prisma.$transaction((tx) => deleteTx(tx, { orgId, userId: req.user.sub, orderId: String(req.params.id), version, reason: body.reason, refund: body.refund }), TX);
  const o = result.order;
  if (result.deleted) {
    const keys = (result.files || []).map((f) => f.storagePath).filter(Boolean);
    if (keys.length) await removeObjects(BUSINESS_DOCUMENTS_BUCKET, keys).catch(() => {});
    await writeAudit({
      userId: req.user.sub,
      action: "PURCHASE_DELETE",
      entityType: "PurchaseOrder",
      entityId: o.id,
      branchId: o.branchId,
      summary: `${poRef(o.id)} deleted (${o.status}, nothing received, no money)${body.reason ? `: ${String(body.reason).slice(0, 300)}` : ""}`,
      meta: { status: o.status, supplierId: o.supplierId, lines: o.lines.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity, unitCost: fmt(d(l.unitCost)) })), files: (result.files || []).map((f) => f.fileName) },
    });
    return res.json({ ok: true, deleted: true, id: o.id });
  }
  const c = result.change;
  await writeAudit({
    userId: req.user.sub,
    action: "PURCHASE_VOID",
    entityType: "PurchaseOrder",
    entityId: o.id,
    branchId: o.branchId,
    summary: `${poRef(o.id)} deleted: ${String(body.reason || "").slice(0, 300)}${c ? ` · stock out, ${fmt(-d(c.value))} off the supplier (credit ${fmt(d(c.creditAmount))}, refund ${fmt(d(c.refundAmount))}${c.refundMethod ? ` ${c.refundMethod}` : ""})` : ""}`,
    meta: { changeId: c?.id || null, reason: body.reason, refundMethod: c?.refundMethod || null },
  });
  res.json({ ok: true, voided: true, id: o.id, changeId: c?.id || null });
});

router.post("/:id/returns", requireModule("purchasing", "edit"), async (req, res) => {
  const orgId = req.user.organizationId;
  const version = requireVersion(req);
  const body = req.body || {};
  const { order, change } = await prisma.$transaction((tx) => returnTx(tx, { orgId, userId: req.user.sub, orderId: String(req.params.id), version, items: body.lines, reason: body.reason, refund: body.refund }), TX);
  await writeAudit({
    userId: req.user.sub,
    action: "PURCHASE_RETURN",
    entityType: "PurchaseOrder",
    entityId: order.id,
    branchId: order.branchId,
    summary: `${changeRef(change)} ${poRef(order.id)}: ${change.lines.length} line(s), ${fmt(-d(change.value))} back to the supplier (credit ${fmt(d(change.creditAmount))}, refund ${fmt(d(change.refundAmount))}${change.refundMethod ? ` ${change.refundMethod}` : ""}): ${change.reason}`,
    meta: { changeId: change.id, lines: change.lines.map((l) => ({ lineId: l.lineId, quantity: -l.quantity })), refundMethod: change.refundMethod },
  });
  res.status(201).json({ ok: true, id: change.id, number: changeRef(change), value: fmt(d(change.value)), creditAmount: fmt(d(change.creditAmount)), refundAmount: fmt(d(change.refundAmount)) });
});

export default router;
