/**
 * fix-sh: Sales history (docs/testing/sales-history.md).
 *   GET  /api/sales-history                 list (search, status / date / location filters, paging)
 *   GET  /api/sales-history/export          the same list as CSV (format=csv) or Excel (format=xlsx)
 *   GET  /api/sales-history/:id             one sale: header, lines, payments, returns, money given back, audit trail
 *   PATCH /api/sales-history/:id            edit (Till → edit), reason + version
 *   POST /api/sales-history/:id/void        delete (Till → delete), reason + version
 *   POST /api/sales-history/:id/payments    receive a due payment (Finance → create, as account collections)
 */
import { Router } from "express";
import * as XLSX from "xlsx";
import { prisma } from "../lib/prisma.js";
import { authMiddleware, hasModule, requireModule } from "../middleware/auth.js";
import { toApi } from "../lib/moneyFields.js";
import { fmt, money } from "../lib/money.js";
import { hideCostsUnlessAllowed } from "../lib/productCosts.js";
import { EXPORT_HEAD, exportRows, historyAll, historyFilters, historyPage, saleFigures } from "../lib/saleHistory.js";
import { editSale, receiveDuePayment, voidSale } from "../lib/saleChange.js";
import { isDeadlockError, BUSY_RETRY } from "../lib/dbErrors.js";

const router = Router();
router.use(authMiddleware);
router.use(hideCostsUnlessAllowed);
router.use(requireModule("pos", "view"));

function sendError(res, e) {
  if (isDeadlockError(e)) return res.status(409).json(BUSY_RETRY);
  if (e?.errorAr && e?.errorEn) {
    return res.status(e.status || 400).json({ error: e.errorAr, errorAr: e.errorAr, errorEn: e.errorEn, code: e.code, ...(e.extra || {}) });
  }
  console.error("[sales-history]", e);
  return res.status(500).json({ error: "تعذر حفظ التغيير", errorAr: "تعذر حفظ التغيير", errorEn: "The change could not be saved" });
}

router.get("/", async (req, res) => {
  const f = historyFilters(req);
  const out = await historyPage(f, { page: req.query.page, pageSize: req.query.pageSize });
  res.json({ ...out, rights: await rights(req) });
});

router.get("/export", async (req, res) => {
  const f = historyFilters(req);
  const lang = String(req.query.lang || "en") === "ar" ? "ar" : "en";
  const format = String(req.query.format || "csv").toLowerCase() === "xlsx" ? "xlsx" : "csv";
  const rows = exportRows(await historyAll(f), lang);
  const head = EXPORT_HEAD[lang];
  const stamp = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
  if (format === "xlsx") {
    const ws = XLSX.utils.aoa_to_sheet([head, ...rows]);
    ws["!cols"] = head.map((h, i) => ({ wch: [22, 17, 22, 14, 16, 7, 11, 11, 22, 11, 18][i] || 12 }));
    for (let r = 1; r <= rows.length; r += 1) {
      for (const c of [6, 7, 9]) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        if (cell) cell.z = "0.00";
      }
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, lang === "ar" ? "المبيعات" : "Sales");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="sales-history-${stamp}.xlsx"`);
    return res.send(buf);
  }
  const cell = (v) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = [head, ...rows.map((r) => r.map((v, i) => ([6, 7, 9].includes(i) ? Number(v).toFixed(2) : v)))].map((r) => r.map(cell).join(",")).join("\r\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="sales-history-${stamp}.csv"`);
  res.send(`﻿${text}\r\n`);
});

async function rights(req) {
  return {
    edit: await hasModule(req, "pos", "edit"),
    delete: await hasModule(req, "pos", "delete"),
    refund: await hasModule(req, "pos", "refund"),
    receivePayment: await hasModule(req, "finance", "create"),
  };
}

const PERSON = { select: { id: true, name: true, nameEn: true } };

router.get("/:id", async (req, res) => {
  const key = String(req.params.id || "").trim();
  const sale = await prisma.sale.findFirst({
    where: { OR: [{ id: key }, { invoiceNumber: key }, { reference: key.toUpperCase() }], branch: { organizationId: req.user.organizationId } },
    include: {
      items: { include: { product: true, variant: { select: { id: true, label: true, labelEn: true } } }, orderBy: { id: "asc" } },
      branch: true,
      customer: true,
      user: { select: { id: true, name: true, nameEn: true, role: true, email: true } },
      cashSession: { select: { id: true, openedAt: true, closedAt: true } },
      refunds: {
        orderBy: { createdAt: "asc" },
        include: { items: { include: { product: { select: { id: true, name: true, nameEn: true, sellBy: true } } } }, user: PERSON },
      },
      customerAccountLedgers: { orderBy: { createdAt: "asc" }, include: { createdBy: PERSON, collectedBy: PERSON } },
    },
  });
  if (!sale) return res.status(404).json({ error: "الفاتورة غير موجودة", errorAr: "الفاتورة غير موجودة", errorEn: "Sale not found" });
  if (req.user.role !== "ADMIN" && req.user.branchId && sale.branchId !== req.user.branchId) {
    return res.status(403).json({ error: "غير مصرح", errorAr: "غير مصرح", errorEn: "Not allowed" });
  }
  const fig = await saleFigures(prisma, sale.id);
  const refundIds = sale.refunds.map((r) => r.id);
  const audit = await prisma.auditLog.findMany({
    where: { OR: [{ entityType: "Sale", entityId: sale.id }, ...(refundIds.length ? [{ entityType: "Refund", entityId: { in: refundIds } }] : [])] },
    orderBy: { createdAt: "asc" },
    include: { user: PERSON },
    take: 200,
  });
  const voidedBy = sale.voidedByUserId ? await prisma.user.findUnique({ where: { id: sale.voidedByUserId }, ...PERSON }) : null;
  const { refunds, customerAccountLedgers, ...rest } = sale;
  // Till payment(s): one row per tender of the sale itself.
  const tillPayments = [];
  if (sale.paymentMethod === "SPLIT") {
    let splits = sale.paymentSplits;
    if (typeof splits === "string") { try { splits = JSON.parse(splits); } catch { splits = []; } }
    for (const r of Array.isArray(splits) ? splits : []) tillPayments.push({ method: String(r.method).toUpperCase(), amount: fmt(r.amount), reference: null, at: sale.createdAt });
  } else if (Number(sale.amountPaid) > 0) {
    tillPayments.push({ method: sale.paymentMethod, amount: fmt(sale.amountPaid), reference: sale.paymentReference || null, at: sale.createdAt });
  }
  res.json({
    sale: { ...toApi("Sale", rest), voidedBy },
    figures: { ...fig, collected: money(fig.collected), paid: money(fig.paid), due: money(fig.due), returnedAmount: money(fig.returnedAmount) },
    tillPayments,
    duePayments: customerAccountLedgers.filter((l) => l.entryType === "PAYMENT").map((l) => ({
      id: l.id, method: l.paymentMethod, amount: fmt(-l.amount), reference: l.reference, confirmStatus: l.confirmStatus, at: l.createdAt, by: l.collectedBy || l.createdBy, note: l.note,
    })),
    returns: toApi("Refund", refunds.filter((r) => r.kind === "RETURN")),
    moneyBack: toApi("Refund", refunds.filter((r) => r.kind === "SALE_VOID")).map((r) => ({ id: r.id, method: r.method, total: r.total, fromTill: Boolean(r.cashSessionId), at: r.createdAt, by: r.user })),
    audit: audit.map((a) => ({ id: a.id, action: a.action, summary: a.summary, at: a.createdAt, user: a.user })),
    rights: await rights(req),
  });
});

router.patch("/:id", requireModule("pos", "edit"), async (req, res) => {
  try {
    const out = await editSale(prisma, req, String(req.params.id));
    const sale = await prisma.sale.findUnique({ where: { id: out.id }, select: { id: true, version: true, total: true, amountPaid: true, amountDue: true } });
    res.json({ ok: true, sale: toApi("Sale", sale), giveBack: out.giveBack ? fmt(out.giveBack) : null, giveBackMethod: out.giveBackMethod });
  } catch (e) {
    sendError(res, e);
  }
});

router.post("/:id/void", requireModule("pos", "delete"), async (req, res) => {
  try {
    const out = await voidSale(prisma, req, String(req.params.id));
    res.json({ ok: true, ...out });
  } catch (e) {
    sendError(res, e);
  }
});

router.post("/:id/payments", requireModule("finance", "create"), async (req, res) => {
  try {
    const out = await receiveDuePayment(prisma, req, String(req.params.id));
    res.status(201).json({ ok: true, ...out });
  } catch (e) {
    sendError(res, e);
  }
});

export default router;
