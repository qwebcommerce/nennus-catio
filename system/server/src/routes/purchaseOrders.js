import { Router } from "express";
import { writeAudit } from "../lib/auditLog.js";
import { prisma } from "../lib/prisma.js";
import { assertVersion, clientVersion, staleEditError } from "../lib/recordVersion.js";
import { authMiddleware, requireModule } from "../middleware/auth.js";
import { findBranchInOrg } from "../lib/orgScope.js";
import { receivePurchaseOrderTx } from "../lib/purchaseReceive.js";
import { d, fmt, money, parseMoney } from "../lib/money.js";
import { toApi } from "../lib/moneyFields.js";
import { FILE_SELECT, checkProof } from "../lib/businessFiles.js";
import { fail, optDate, optText } from "../lib/bizError.js";
import { poMoney, sellByMap } from "../lib/purchaseExtras.js";
import { qatarDayKey } from "../lib/qatarTime.js";
import { pairApi, poStatusPair, statusFilter } from "../lib/orderStatus.js";

const api = (order) => toApi("PurchaseOrder", order);

/** Orders with their money summary (paid vs received, prepaid, freight) in riyals. */
async function withMoney(orders) {
  const list = Array.isArray(orders) ? orders : [orders];
  const sellBy = await sellByMap(prisma, list.flatMap((o) => o.lines || []));
  const out = list.map((o) => {
    const m = poMoney(o, sellBy);
    // fix-rg: payment and receipt shown as two statuses (lib/orderStatus.js).
    return { ...api(o), money: Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === "number" ? fmt(v) : v])), statusPair: pairApi(poStatusPair(o, m)) };
  });
  return Array.isArray(orders) ? out : out[0];
}

const router = Router();
router.use(authMiddleware);
router.use(requireModule("purchasing", "view"));

const include = {
  supplier: { select: { id: true, name: true } },
  branch: { select: { id: true, name: true, nameEn: true } },
  lines: true,
  bills: { include: { payments: { include: { proofFile: { select: FILE_SELECT } } }, proofFile: { select: FILE_SELECT }, supplier: { select: { id: true, name: true, isFreight: true } } } },
  prepayments: { orderBy: { paidAt: "asc" }, include: { proofFile: { select: FILE_SELECT } } },
  attachments: { select: FILE_SELECT, orderBy: { createdAt: "asc" } },
  // fix-ph: returns / deletions / edits (money summary, history badges)
  changes: { orderBy: { createdAt: "asc" }, select: { id: true, kind: true, value: true, creditAmount: true, creditApplied: true, refundAmount: true, createdAt: true } },
};

router.get("/", async (req, res) => {
  // fix-rg: ?payment= &delivery= &situation= (lib/orderStatus.js), applied to the money summary.
  const pair = statusFilter(req.query);
  const rows = await prisma.purchaseOrder.findMany({
    where: { organizationId: req.user.organizationId },
    orderBy: { createdAt: "desc" },
    take: pair.active ? 1000 : 100,
    include,
  });
  const list = await withMoney(rows);
  res.json(pair.active ? list.filter((o) => pair.test({ ...o.statusPair, awaiting: 0 })).slice(0, 100) : list);
});

router.post("/", requireModule("purchasing", "create"), async (req, res) => {
  const supplierId = String(req.body?.supplierId || "");
  const branchId = String(req.body?.branchId || req.user.branchId || "");
  const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
  const supplier = await prisma.supplier.findFirst({
    where: { id: supplierId, organizationId: req.user.organizationId, isActive: true },
  });
  const branch = await prisma.branch.findFirst({
    where: { id: branchId, organizationId: req.user.organizationId },
    select: { id: true, isActive: true },
  });
  if (!supplier) return res.status(400).json({ error: "Choose an active supplier" });
  if (!branch) return res.status(400).json({ error: "Choose the location that will receive the goods" });
  if (branch.isActive === false) {
    return res.status(400).json({
      error: "An inactive location cannot receive goods",
      errorAr: "لا يمكن طلب بضاعة إلى موقع غير نشط",
      errorEn: "An inactive location cannot receive goods",
    });
  }
  if (!lines.length) return res.status(400).json({ error: "Add at least one line" });
  const prepared = [];
  for (const line of lines) {
    const product = await prisma.product.findFirst({
      where: { id: String(line.productId || ""), organizationId: req.user.organizationId },
    });
    if (!product) return res.status(400).json({ error: "A line product was not found" });
    const qty = Number(line.quantity);
    const cost = parseMoney(line.unitCost);
    if (!Number.isInteger(qty) || qty < 1 || cost == null) {
      return res.status(400).json({ error: "Each line needs a quantity and a unit cost (at most 2 decimals)", errorAr: "كل سطر يحتاج كمية وتكلفة وحدة (منزلتان عشريتان كحد أقصى)", errorEn: "Each line needs a quantity and a unit cost (at most 2 decimals)" });
    }
    let variantId = null;
    if (line.variantId) {
      const variant = await prisma.productVariant.findFirst({
        where: { id: String(line.variantId), productId: product.id, organizationId: req.user.organizationId },
      });
      if (!variant) return res.status(400).json({ error: "A line variant was not found" });
      variantId = variant.id;
    }
    prepared.push({
      productId: product.id,
      variantId,
      quantity: qty,
      unitCost: cost,
    });
  }
  // Expected delivery date and payment terms (Net N days from receipt, or a fixed due date).
  const termsRaw = req.body?.paymentTermsDays;
  const paymentTermsDays = termsRaw == null || termsRaw === "" ? null : Number(termsRaw);
  if (paymentTermsDays != null && (!Number.isInteger(paymentTermsDays) || paymentTermsDays < 0 || paymentTermsDays > 365)) {
    throw fail(400, "TERMS_INVALID", "مدة السداد غير صالحة (0 إلى 365 يوماً)", "Payment terms must be 0 to 365 days");
  }
  const order = await prisma.purchaseOrder.create({
    data: {
      organizationId: req.user.organizationId,
      supplierId: supplier.id,
      branchId,
      userId: req.user.sub,
      expectedDate: optDate(req.body?.expectedDate, "expectedDate"),
      paymentDueDate: optDate(req.body?.paymentDueDate, "paymentDueDate"),
      paymentTermsDays,
      note: req.body?.note ? String(req.body.note).trim() : null,
      lines: { create: prepared },
    },
    include,
  });
  res.status(201).json(await withMoney(order));
});

/** A guarded status step that matched nothing: a newer version means the client's copy was stale. */
async function refuseIfStale(id, version) {
  if (version == null) return;
  const cur = await prisma.purchaseOrder.findUnique({ where: { id }, select: { version: true } });
  if (cur && cur.version !== version) throw staleEditError(cur.version);
}

router.post("/:id/send", requireModule("purchasing", "edit"), async (req, res) => {
  const order = await prisma.purchaseOrder.findFirst({
    where: { id: req.params.id, organizationId: req.user.organizationId },
  });
  if (!order) return res.status(404).json({ error: "Order not found" });
  // Status step: guarded on status; the version (NFR-13) is checked when the client sends it.
  const version = clientVersion(req);
  assertVersion(order, version);
  if (order.status !== "DRAFT") return res.status(400).json({ error: "Only a draft can be sent" });
  const moved = await prisma.purchaseOrder.updateMany({
    where: { id: order.id, status: "DRAFT", ...(version != null ? { version } : {}) },
    data: { status: "SENT", version: { increment: 1 } },
  });
  if (moved.count !== 1) {
    await refuseIfStale(order.id, version);
    return res.status(400).json({ error: "Only a draft can be sent" });
  }
  res.json(api(await prisma.purchaseOrder.findUnique({ where: { id: order.id }, include })));
});

router.post("/:id/cancel", requireModule("purchasing", "edit"), async (req, res) => {
  const order = await prisma.purchaseOrder.findFirst({
    where: { id: req.params.id, organizationId: req.user.organizationId },
  });
  if (!order) return res.status(404).json({ error: "Order not found" });
  const version = clientVersion(req);
  assertVersion(order, version);
  // Only a draft or a sent order with nothing received can be cancelled (checked again in the update).
  const moved = await prisma.purchaseOrder.updateMany({
    where: { id: order.id, status: { in: ["DRAFT", "SENT"] }, ...(version != null ? { version } : {}) },
    data: { status: "CANCELLED", version: { increment: 1 } },
  });
  if (moved.count !== 1) {
    await refuseIfStale(order.id, version);
    return res.status(400).json({
      error: order.status === "CANCELLED" ? "The order is already cancelled" : "A received order cannot be cancelled",
    });
  }
  res.json(api(await prisma.purchaseOrder.findUnique({ where: { id: order.id }, include })));
});

router.post("/:id/receive", requireModule("purchasing", "edit"), async (req, res) => {
  const orgId = req.user.organizationId;
  const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
  const requested = new Map();
  for (const line of lines) {
    const qty = Number(line?.quantity);
    if (!Number.isInteger(qty) || qty < 0) {
      return res.status(400).json({ error: "Each received quantity must be a whole number" });
    }
    requested.set(String(line?.id), qty);
  }
  try {
    const result = await prisma.$transaction(
      (tx) =>
        receivePurchaseOrderTx(tx, {
          orgId,
          userId: req.user.sub,
          orderId: String(req.params.id),
          requested: requested.size ? requested : null,
        }),
      { maxWait: 15000, timeout: 60000 },
    );
    const order = await prisma.purchaseOrder.findUnique({ where: { id: result.orderId }, include });
    await writeAudit({
      userId: req.user.sub,
      action: "PURCHASE_RECEIPT",
      entityType: "PurchaseOrder",
      entityId: order.id,
      branchId: order.branchId,
      summary: `${order.status}: bill ${fmt(result.bill.amount)}`,
      meta: { billId: result.bill.id, received: result.received },
    });
    res.json({ order: api(order), bill: toApi("SupplierBill", result.bill) });
  } catch (e) {
    res.status(e.status || 400).json({
      error: e.message || "Could not receive",
      ...(e?.errorEn ? { errorAr: e.errorAr, errorEn: e.errorEn } : {}),
    });
  }
});

const AGE_BUCKETS = [
  { key: "0-30", min: 0, max: 30 },
  { key: "31-60", min: 31, max: 60 },
  { key: "61-90", min: 61, max: 90 },
  { key: "90+", min: 91, max: Infinity },
];
const DAY_MS = 24 * 60 * 60 * 1000;

function billView(bill, now = new Date()) {
  const owed = d(bill.amount) - d(bill.amountPaid);
  const ageDays = Math.max(0, Math.floor((now.getTime() - new Date(bill.createdAt).getTime()) / DAY_MS));
  const bucket = AGE_BUCKETS.find((b) => ageDays >= b.min && ageDays <= b.max)?.key || "90+";
  const overdue = owed > 0 && bill.dueDate ? new Date(bill.dueDate).toISOString().slice(0, 10) < qatarDayKey(now) : false;
  // fix-ph: the part of amountPaid that is a return / deletion credit (not money paid).
  const credited = (bill.changeCredits || []).reduce((s, c) => s + d(c.amount), 0);
  return { ...toApi("SupplierBill", bill), owed: money(owed), owedDirhams: owed, ageDays, ageBucket: bucket, overdue, credited: money(credited) };
}

/** FR-104: bills with amount, paid and owed. Filters: supplierId, open=1, age=0-30|31-60|61-90|90+. */
router.get("/bills", async (req, res) => {
  const open = ["1", "true", "yes"].includes(String(req.query.open || "").toLowerCase());
  const age = AGE_BUCKETS.some((b) => b.key === String(req.query.age || "")) ? String(req.query.age) : "";
  const rows = await prisma.supplierBill.findMany({
    where: {
      organizationId: req.user.organizationId,
      ...(req.query.supplierId ? { supplierId: String(req.query.supplierId) } : {}),
      ...(open ? { status: { in: ["OPEN", "PARTIAL"] } } : {}),
    },
    orderBy: { createdAt: "desc" },
    include: {
      supplier: { select: { id: true, name: true, isFreight: true } },
      payments: { orderBy: { paidAt: "desc" }, include: { proofFile: { select: FILE_SELECT } } },
      purchaseOrder: { select: { id: true, status: true } },
      proofFile: { select: FILE_SELECT },
      prepaymentApplications: true,
      // fix-ph: credits of returns / deletions on the bill
      changeCredits: { select: { amount: true, changeId: true } },
    },
  });
  const now = new Date();
  res.json(rows.map((bill) => billView(bill, now)).filter((bill) => !age || bill.ageBucket === age).map(({ owedDirhams, ...bill }) => bill));
});

/** FR-104: what is still owed, per supplier and by age. */
router.get("/bills/aging", async (req, res) => {
  const rows = await prisma.supplierBill.findMany({
    where: { organizationId: req.user.organizationId, status: { in: ["OPEN", "PARTIAL"] } },
    include: { supplier: { select: { id: true, name: true } } },
  });
  const now = new Date();
  const bySupplier = new Map();
  const totals = Object.fromEntries(AGE_BUCKETS.map((b) => [b.key, 0]));
  let grand = 0;
  for (const bill of rows) {
    const view = billView(bill, now);
    const owed = view.owedDirhams;
    const entry = bySupplier.get(bill.supplierId) || {
      supplierId: bill.supplierId,
      supplier: bill.supplier?.name || "",
      bills: 0,
      buckets: Object.fromEntries(AGE_BUCKETS.map((b) => [b.key, 0])),
      owed: 0,
    };
    entry.bills += 1;
    entry.buckets[view.ageBucket] += owed;
    entry.owed += owed;
    bySupplier.set(bill.supplierId, entry);
    totals[view.ageBucket] += owed;
    grand += owed;
  }
  const suppliers = [...bySupplier.values()]
    .map((entry) => ({
      ...entry,
      owed: money(entry.owed),
      buckets: Object.fromEntries(Object.entries(entry.buckets).map(([k, v]) => [k, money(v)])),
    }))
    .sort((a, b) => b.owed - a.owed);
  res.json({
    buckets: AGE_BUCKETS.map((b) => b.key),
    suppliers,
    totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, money(v)])),
    owed: money(grand),
  });
});

router.post("/bills/:id/payments", requireModule("purchasing", "create"), async (req, res) => {
  const amount = parseMoney(req.body?.amount, { allowZero: false });
  const method = String(req.body?.method || "").toUpperCase();
  if (!amount) {
    return res.status(400).json({ error: "Enter a payment amount (at most 2 decimals)", errorAr: "أدخل مبلغ الدفعة (منزلتان عشريتان كحد أقصى)", errorEn: "Enter a payment amount (at most 2 decimals)" });
  }
  if (!["CASH", "BANK"].includes(method)) {
    return res.status(400).json({ error: "Choose cash or bank", errorAr: "اختر الدفع نقداً أو من البنك", errorEn: "Choose cash or bank" });
  }
  try {
    const bill = await prisma.$transaction(async (tx) => {
      // Lock the bill row so parallel payments cannot both pass the balance check.
      await tx.$queryRaw`SELECT "id" FROM "SupplierBill" WHERE "id" = ${req.params.id} FOR UPDATE`;
      const row = await tx.supplierBill.findFirst({
        where: { id: req.params.id, organizationId: req.user.organizationId },
      });
      if (!row) {
        const err = new Error("Bill not found");
        err.status = 404;
        err.errorAr = "الفاتورة غير موجودة";
        throw err;
      }
      const balance = d(row.amount) - d(row.amountPaid);
      if (amount > balance) {
        const err = new Error("A payment cannot be larger than the balance");
        err.status = 400;
        err.errorAr = "لا يمكن أن تزيد الدفعة عن الرصيد المتبقي";
        throw err;
      }
      // Proof of payment: required for a bank transfer, optional for cash (owner decision).
      const proofFileId = await checkProof(tx, { orgId: req.user.organizationId, userId: req.user.sub, method, proofFileId: req.body?.proofFileId });
      await tx.supplierPayment.create({
        data: {
          billId: row.id,
          amount,
          method,
          userId: req.user.sub,
          note: req.body?.note ? String(req.body.note).trim().slice(0, 500) : null,
          reference: optText(req.body?.reference, 120),
          proofFileId,
        },
      });
      const amountPaid = d(row.amountPaid) + amount;
      const status = amountPaid >= d(row.amount) ? "PAID" : "PARTIAL";
      return tx.supplierBill.update({
        where: { id: row.id },
        data: { amountPaid, status },
        include: { payments: { include: { proofFile: { select: FILE_SELECT } } }, supplier: { select: { id: true, name: true, isFreight: true } } },
      });
    });
    // The location of the order the bill came from, so the payment shows in that location's audit log.
    const billOrder = bill.purchaseOrderId
      ? await prisma.purchaseOrder.findUnique({ where: { id: bill.purchaseOrderId }, select: { branchId: true } })
      : null;
    await writeAudit({
      userId: req.user.sub,
      action: "SUPPLIER_PAYMENT",
      entityType: "SupplierBill",
      entityId: bill.id,
      branchId: billOrder?.branchId || req.user.branchId || null,
      summary: `${fmt(amount)} ${method} → ${fmt(bill.amountPaid)}`,
    });
    const { owedDirhams, ...view } = billView(bill);
    res.json(view);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message || "Could not record the payment", errorEn: e.errorEn || e.message, errorAr: e.errorAr, ...(e.code ? { code: e.code } : {}) });
  }
});

export default router;
