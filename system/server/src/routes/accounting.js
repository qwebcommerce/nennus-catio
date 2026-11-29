/**
 * fix-gl: accounting API (docs/testing/accounting-core.md). Module `accounting`:
 *   view    chart, journals, ledger, periods, checks, reconciliation
 *   create  prepare manual journals and opening balances, attach files
 *   edit    approve / reject journals (maker-checker), manage the chart, post missing journals
 *   delete  reverse a posted journal
 *   export  (phase 2 exports)
 *   refund  repurposed: close months / the year, and post to control accounts in manual journals
 * Reopening a closed month or year is top admin only.
 */
import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { authMiddleware, hasModule, requireModule } from "../middleware/auth.js";
import { fail } from "../lib/bizError.js";
import { d, fmt, toDirhams } from "../lib/money.js";
import { writeAudit } from "../lib/auditLog.js";
import { qatarDayKey, qatarRange } from "../lib/qatarTime.js";
import { saveBusinessFile, signedFileLink, FILE_SELECT } from "../lib/businessFiles.js";
import { singleFile } from "./files.js";
import { ACCOUNT_TYPES, NORMAL_FOR_TYPE, REPORT_GROUPS, ensureChart } from "../lib/ledger/chart.js";
import { LedgerError, lockLedger, reverseJournal } from "../lib/ledger/engine.js";
import { monthBounds, qatarMonthOf } from "../lib/ledger/periods.js";
import { approveJournal, createDraft, deleteDraft, journalDate, rejectJournal, submitJournal, updateDraft } from "../lib/ledger/manual.js";
import { closeMonth, closeYear, monthChecklist, periodById, reopenMonth, reopenYear, yearChecklist } from "../lib/ledger/close.js";
import { pendingCounts, postValuation, repair } from "../lib/ledger/runner.js";
import { integrityChecks, ledgerPnl, reconcileWithFinance } from "../lib/ledger/reconcile.js";
import { SOURCE_LABELS, SOURCE_TYPES } from "../lib/ledger/sources.js";
// fix-gl phase 2: reports, reconciliation, fixed assets, exports, audit log (same guards and JSON rules).
import accountingReports from "./accountingReports.js";

const router = Router();
router.use(authMiddleware);
// Journal rows carry postedTxid (bigint): never sent; any other bigint goes out as a number.
router.use((req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => json(JSON.parse(JSON.stringify(body, (k, v) => (k === "postedTxid" ? undefined : typeof v === "bigint" ? Number(v) : v))));
  next();
});

const EXPENSE_CATEGORIES = ["RENT", "PAYROLL", "ELECTRICITY", "INTERNET", "OTHER"];

/** Engine errors (LedgerError) and database rule errors as bilingual API errors. */
function ledgerFail(e) {
  if (e instanceof LedgerError) {
    const map = {
      JOURNAL_NOT_FOUND: [404, "القيد غير موجود", "Journal not found"],
      JOURNAL_NOT_POSTED: [409, "يمكن عكس القيد المرحّل فقط", "Only a posted journal can be reversed"],
      JOURNAL_ALREADY_REVERSED: [409, "تم عكس هذا القيد من قبل", "This journal is already reversed"],
      JOURNAL_IS_REVERSAL: [409, "لا يمكن عكس قيد عكسي؛ أنشئ قيداً جديداً", "A reversal cannot be reversed; post a new journal instead"],
      LEDGER_PERIOD_CLOSED: [409, "الفترة المحاسبية لهذا التاريخ مقفلة؛ اختر تاريخاً في فترة مفتوحة", "The accounting period of this date is closed; choose a date in an open period"],
      LEDGER_UNBALANCED: [400, "القيد غير متوازن: مجموع المدين لا يساوي مجموع الدائن", "The journal does not balance: debits and credits differ"],
    };
    const [status, ar, en] = map[e.code] || [400, "تعذّر ترحيل القيد", "The journal could not be posted"];
    return fail(status, e.code, ar, en, e.extra);
  }
  const msg = String(e?.message || "");
  if (msg.includes("LEDGER_PERIOD_CLOSED")) return fail(409, "LEDGER_PERIOD_CLOSED", "الفترة المحاسبية لهذا التاريخ مقفلة؛ اختر تاريخاً في فترة مفتوحة", "The accounting period of this date is closed; choose a date in an open period");
  if (msg.includes("LEDGER_IMMUTABLE")) return fail(409, "LEDGER_IMMUTABLE", "القيد المرحّل لا يُعدّل ولا يُحذف؛ استخدم العكس", "A posted journal cannot be changed or deleted; reverse it instead");
  if (msg.includes("ACCOUNT_SYSTEM")) return fail(409, "ACCOUNT_SYSTEM", "حساب النظام لا يُحذف ولا يتغيّر نوعه", "A system account cannot be deleted or retyped");
  return e;
}

const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (e) {
    next(ledgerFail(e));
  }
};

const money = (v) => fmt(v);

async function canControl(req) {
  return hasModule(req, "accounting", "refund");
}

// ---------------------------------------------------------------- chart of accounts

async function accountRows(orgId) {
  await ensureChart(prisma, orgId);
  const [accounts, sums] = await Promise.all([
    prisma.account.findMany({ where: { organizationId: orgId }, orderBy: { code: "asc" } }),
    prisma.$queryRaw`
      SELECT l."accountId" AS id, COALESCE(SUM(l.debit), 0)::bigint AS dr, COALESCE(SUM(l.credit), 0)::bigint AS cr, COUNT(*)::int AS n
      FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId"
      WHERE l."organizationId" = ${orgId} AND j.status = 'POSTED' GROUP BY l."accountId"`,
  ]);
  const anyLines = await prisma.journalLine.groupBy({ by: ["accountId"], where: { organizationId: orgId }, _count: { _all: true } });
  const used = new Map(anyLines.map((r) => [r.accountId, r._count._all]));
  const bal = new Map(sums.map((r) => [r.id, r]));
  return accounts.map((a) => {
    const s = bal.get(a.id);
    const dr = Number(s?.dr || 0);
    const cr = Number(s?.cr || 0);
    const natural = a.normalBalance === "CREDIT" ? cr - dr : dr - cr;
    return {
      id: a.id,
      version: a.version,
      code: a.code,
      name: a.name,
      nameEn: a.nameEn,
      type: a.type,
      normalBalance: a.normalBalance,
      parentId: a.parentId,
      isGroup: a.isGroup,
      isControl: a.isControl,
      systemKey: a.systemKey,
      reportGroup: a.reportGroup,
      expenseCategory: a.expenseCategory,
      description: a.description,
      active: a.active,
      debit: money(dr),
      credit: money(cr),
      balance: money(natural),
      postings: Number(s?.n || 0),
      hasLines: (used.get(a.id) || 0) > 0,
    };
  });
}

router.get("/accounts", requireModule("accounting", "view"), wrap(async (req, res) => {
  const rows = await accountRows(req.user.organizationId);
  // Group balances: sum of their children (recursively).
  const byParent = new Map();
  for (const r of rows) {
    if (!byParent.has(r.parentId)) byParent.set(r.parentId, []);
    byParent.get(r.parentId).push(r);
  }
  const total = (r) => {
    if (!r.isGroup) return toDirhams(r.balance) * (r.normalBalance === "CREDIT" ? -1 : 1);
    return (byParent.get(r.id) || []).reduce((s, c) => s + total(c), 0);
  };
  for (const r of rows) {
    if (r.isGroup) {
      const signed = total(r);
      r.balance = money(r.normalBalance === "CREDIT" ? -signed : signed);
    }
  }
  res.json({ accounts: rows, types: ACCOUNT_TYPES, reportGroups: REPORT_GROUPS, expenseCategories: EXPENSE_CATEGORIES });
}));

function accountInput(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.code !== undefined) {
    const code = String(body.code || "").trim();
    if (!/^[0-9A-Za-z.-]{1,20}$/.test(code)) throw fail(400, "ACCOUNT_CODE_INVALID", "رمز الحساب غير صالح (أرقام وحروف حتى 20)", "Invalid account code (letters and digits, up to 20)");
    out.code = code;
  }
  if (!partial || body.name !== undefined) {
    const name = String(body.name || "").trim();
    if (!name) throw fail(400, "ACCOUNT_NAME_REQUIRED", "اكتب اسم الحساب بالعربية", "Enter the Arabic account name");
    out.name = name.slice(0, 200);
  }
  if (body.nameEn !== undefined) out.nameEn = String(body.nameEn || "").trim().slice(0, 200) || null;
  if (!partial || body.type !== undefined) {
    const type = String(body.type || "").toUpperCase();
    if (!ACCOUNT_TYPES.includes(type)) throw fail(400, "ACCOUNT_TYPE_INVALID", "نوع الحساب غير صالح", "Invalid account type");
    out.type = type;
  }
  if (body.normalBalance !== undefined) {
    const nb = String(body.normalBalance || "").toUpperCase();
    if (!["DEBIT", "CREDIT"].includes(nb)) throw fail(400, "ACCOUNT_NORMAL_INVALID", "طبيعة الرصيد غير صالحة", "Invalid normal balance");
    out.normalBalance = nb;
  } else if (out.type) out.normalBalance = NORMAL_FOR_TYPE[out.type];
  if (body.reportGroup !== undefined) {
    const g = body.reportGroup ? String(body.reportGroup).toUpperCase() : null;
    if (g && !REPORT_GROUPS.includes(g)) throw fail(400, "ACCOUNT_GROUP_INVALID", "مجموعة التقرير غير صالحة", "Invalid report group");
    out.reportGroup = g;
  }
  if (body.expenseCategory !== undefined) {
    const c = body.expenseCategory ? String(body.expenseCategory).toUpperCase() : null;
    if (c && !EXPENSE_CATEGORIES.includes(c)) throw fail(400, "ACCOUNT_CATEGORY_INVALID", "فئة المصروف غير صالحة", "Invalid expense category");
    out.expenseCategory = c;
  }
  if (body.isGroup !== undefined) out.isGroup = Boolean(body.isGroup);
  if (body.active !== undefined) out.active = Boolean(body.active);
  if (body.description !== undefined) out.description = String(body.description || "").trim().slice(0, 500) || null;
  if (body.parentId !== undefined) out.parentId = body.parentId ? String(body.parentId) : null;
  return out;
}

async function checkParent(orgId, parentId, selfId = null) {
  if (!parentId) return;
  let cur = await prisma.account.findFirst({ where: { id: parentId, organizationId: orgId }, select: { id: true, parentId: true, isGroup: true } });
  if (!cur) throw fail(400, "ACCOUNT_PARENT_INVALID", "الحساب الرئيسي غير موجود", "Unknown parent account");
  if (!cur.isGroup) throw fail(400, "ACCOUNT_PARENT_NOT_GROUP", "الحساب الرئيسي يجب أن يكون مجموعة", "The parent must be a heading (group) account");
  for (let i = 0; cur && i < 50; i += 1) {
    if (cur.id === selfId) throw fail(400, "ACCOUNT_PARENT_CYCLE", "لا يمكن أن يكون الحساب تابعاً لنفسه", "An account cannot sit under itself");
    cur = cur.parentId ? await prisma.account.findUnique({ where: { id: cur.parentId }, select: { id: true, parentId: true } }) : null;
  }
}

router.post("/accounts", requireModule("accounting", "edit"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const data = accountInput(req.body || {});
  await checkParent(orgId, data.parentId);
  if (await prisma.account.findFirst({ where: { organizationId: orgId, code: data.code } })) throw fail(409, "ACCOUNT_CODE_TAKEN", "رمز الحساب مستخدم", "This account code is already used");
  const row = await prisma.account.create({ data: { organizationId: orgId, ...data } });
  await writeAudit({ userId: req.user.sub, action: "ACCOUNT_CREATE", entityType: "Account", entityId: row.id, summary: `${row.code} ${row.nameEn || row.name} (${row.type})` });
  res.status(201).json(row);
}));

router.patch("/accounts/:id", requireModule("accounting", "edit"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const acc = await prisma.account.findFirst({ where: { id: String(req.params.id), organizationId: orgId } });
  if (!acc) throw fail(404, "ACCOUNT_NOT_FOUND", "الحساب غير موجود", "Account not found");
  const version = req.body?.version;
  if (version == null) throw fail(428, "VERSION_REQUIRED", "أعد تحميل الصفحة وحاول مرة أخرى (رقم النسخة مطلوب)", "Reload and try again (the record version is required)");
  if (Number(version) !== acc.version) throw fail(409, "STALE_EDIT", "تم تعديل هذا السجل من قِبل شخص آخر. أعد التحميل وحاول مرة أخرى.", "This record was changed by someone else. Reload and try again.", { currentVersion: acc.version });
  const data = accountInput(req.body || {}, { partial: true });
  const lines = await prisma.journalLine.count({ where: { accountId: acc.id } });
  if (acc.systemKey) {
    if ((data.type && data.type !== acc.type) || (data.normalBalance && data.normalBalance !== acc.normalBalance && req.body.normalBalance !== undefined)) {
      throw fail(409, "ACCOUNT_SYSTEM", "حساب النظام لا يُحذف ولا يتغيّر نوعه", "A system account cannot be deleted or retyped");
    }
    if (data.active === false) throw fail(409, "ACCOUNT_SYSTEM_ACTIVE", "حساب النظام يبقى نشطاً لأن الترحيل الآلي يستخدمه", "A system account stays active: automatic posting uses it");
    if (data.isGroup !== undefined && data.isGroup !== acc.isGroup) throw fail(409, "ACCOUNT_SYSTEM", "حساب النظام لا يُحذف ولا يتغيّر نوعه", "A system account cannot be deleted or retyped");
    delete data.type;
    delete data.normalBalance;
  } else if (lines > 0) {
    if ((data.type && data.type !== acc.type) || (req.body.normalBalance !== undefined && data.normalBalance !== acc.normalBalance)) {
      throw fail(409, "ACCOUNT_HAS_POSTINGS", "الحساب عليه قيود: لا يتغيّر نوعه ولا يُحذف، ويمكن تعطيله فقط", "The account has postings: it cannot be retyped or deleted, only deactivated");
    }
    if (data.isGroup === true) throw fail(409, "ACCOUNT_HAS_POSTINGS", "الحساب عليه قيود: لا يتغيّر نوعه ولا يُحذف، ويمكن تعطيله فقط", "The account has postings: it cannot be retyped or deleted, only deactivated");
    delete data.type;
    delete data.normalBalance;
  }
  if (data.code && data.code !== acc.code && (await prisma.account.findFirst({ where: { organizationId: orgId, code: data.code } }))) throw fail(409, "ACCOUNT_CODE_TAKEN", "رمز الحساب مستخدم", "This account code is already used");
  if (data.parentId !== undefined) await checkParent(orgId, data.parentId, acc.id);
  if (data.isGroup === false && (await prisma.account.count({ where: { parentId: acc.id } }))) throw fail(409, "ACCOUNT_HAS_CHILDREN", "تحت هذا الحساب حسابات أخرى", "Other accounts sit under this account");
  const row = await prisma.account.update({ where: { id: acc.id }, data });
  await writeAudit({ userId: req.user.sub, action: data.active === false ? "ACCOUNT_DEACTIVATE" : "ACCOUNT_EDIT", entityType: "Account", entityId: acc.id, summary: `${row.code} ${row.nameEn || row.name}`, meta: { before: { code: acc.code, name: acc.name, nameEn: acc.nameEn, active: acc.active, type: acc.type, parentId: acc.parentId }, changes: data } });
  res.json(row);
}));

router.delete("/accounts/:id", requireModule("accounting", "edit"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const acc = await prisma.account.findFirst({ where: { id: String(req.params.id), organizationId: orgId } });
  if (!acc) throw fail(404, "ACCOUNT_NOT_FOUND", "الحساب غير موجود", "Account not found");
  if (acc.systemKey) throw fail(409, "ACCOUNT_SYSTEM", "حساب النظام لا يُحذف ولا يتغيّر نوعه", "A system account cannot be deleted or retyped");
  if (await prisma.journalLine.count({ where: { accountId: acc.id } })) throw fail(409, "ACCOUNT_HAS_POSTINGS", "الحساب عليه قيود: لا يتغيّر نوعه ولا يُحذف، ويمكن تعطيله فقط", "The account has postings: it cannot be retyped or deleted, only deactivated");
  if (await prisma.account.count({ where: { parentId: acc.id } })) throw fail(409, "ACCOUNT_HAS_CHILDREN", "تحت هذا الحساب حسابات أخرى", "Other accounts sit under this account");
  await prisma.account.delete({ where: { id: acc.id } });
  await writeAudit({ userId: req.user.sub, action: "ACCOUNT_DELETE", entityType: "Account", entityId: acc.id, summary: `${acc.code} ${acc.nameEn || acc.name}` });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- journals

async function userNames(ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const rows = await prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true, nameEn: true } });
  return new Map(rows.map((u) => [u.id, { id: u.id, name: u.name, nameEn: u.nameEn || u.name }]));
}

function journalWhere(orgId, q) {
  const where = { organizationId: orgId, status: { not: "NIL" } };
  const range = q.from || q.to ? qatarRange(q, { defaultFrom: new Date(0) }) : null;
  if (range) where.entryDate = { gte: range.from, lt: range.to };
  if (q.status) where.status = String(q.status).toUpperCase();
  if (q.kind) where.kind = String(q.kind).toUpperCase();
  if (q.sourceType) where.sourceType = String(q.sourceType).toUpperCase();
  if (q.sourceId) where.sourceId = String(q.sourceId);
  const line = {};
  if (q.accountId) line.accountId = String(q.accountId);
  if (q.branchId) line.branchId = String(q.branchId);
  if (q.customerId) line.customerId = String(q.customerId);
  if (q.supplierId) line.supplierId = String(q.supplierId);
  if (Object.keys(line).length) where.lines = { some: line };
  const text = String(q.q || "").trim();
  if (text) where.OR = [{ number: { contains: text, mode: "insensitive" } }, { description: { contains: text, mode: "insensitive" } }, { descriptionEn: { contains: text, mode: "insensitive" } }];
  return where;
}

function journalRow(j, users) {
  return {
    id: j.id,
    version: j.version,
    number: j.number,
    entryDate: j.entryDate,
    eventDate: j.eventDate,
    redirected: j.eventDate && j.entryDate && qatarMonthOf(j.eventDate).month !== qatarMonthOf(j.entryDate).month,
    description: j.description,
    descriptionEn: j.descriptionEn || j.description,
    kind: j.kind,
    status: j.status,
    sourceType: j.sourceType,
    sourceId: j.sourceId,
    event: j.event,
    total: money(j.totalDebit),
    reversalOfId: j.reversalOfId,
    reversedById: j.reversedBy?.id || null,
    reversedByNumber: j.reversedBy?.number || null,
    createdBy: users.get(j.createdByUserId) || null,
    approvedBy: users.get(j.approvedByUserId) || null,
    submittedAt: j.submittedAt,
    approvedAt: j.approvedAt,
    rejectedAt: j.rejectedAt,
    rejectedBy: users.get(j.rejectedByUserId) || null,
    rejectReason: j.rejectReason,
    createdAt: j.createdAt,
  };
}

router.get("/journals", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const where = journalWhere(orgId, req.query);
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const [rows, count] = await Promise.all([
    prisma.journalEntry.findMany({ where, orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }], skip: offset, take: limit, include: { reversedBy: { select: { id: true, number: true } } } }),
    prisma.journalEntry.count({ where }),
  ]);
  const users = await userNames(rows.flatMap((j) => [j.createdByUserId, j.approvedByUserId, j.rejectedByUserId]));
  res.json({ rows: rows.map((j) => journalRow(j, users)), count, limit, offset, sourceTypes: SOURCE_TYPES });
}));

/** Screen the journal's source opens (client paths). */
async function sourceLink(j) {
  if (!j.sourceType || !j.sourceId) return null;
  const id = j.sourceId;
  switch (j.sourceType) {
    case "TILL_SALE": {
      const s = await prisma.sale.findUnique({ where: { id }, select: { reference: true, invoiceNumber: true, orderChannel: true } });
      return { label: s?.reference || s?.invoiceNumber || id, path: s?.orderChannel === "WEBSITE" ? `/online-orders?q=${encodeURIComponent(s?.reference || "")}` : `/sales?q=${encodeURIComponent(s?.invoiceNumber || s?.reference || "")}` };
    }
    case "REFUND":
      return { label: id.slice(-8).toUpperCase(), path: "/returns" };
    case "SERVICE_PAYMENT": {
      const p = await prisma.payment.findUnique({ where: { id }, select: { appointment: { select: { reference: true } }, relocationRequest: { select: { reference: true } } } });
      return p?.appointment ? { label: p.appointment.reference, path: "/appointments" } : { label: p?.relocationRequest?.reference || id, path: "/admin/relocation" };
    }
    case "CUSTOMER_LEDGER": {
      const l = await prisma.customerAccountLedger.findUnique({ where: { id }, select: { customerId: true, customer: { select: { name: true } } } });
      return l ? { label: l.customer?.name || "", path: `/customer-accounts/${l.customerId}` } : null;
    }
    case "SO_PAYMENT": {
      const p = await prisma.salesOrderPayment.findUnique({ where: { id }, select: { order: { select: { id: true, reference: true } } } });
      return p ? { label: p.order.reference, path: `/sales-orders?order=${p.order.id}` } : null;
    }
    case "SO_DELIVERY": {
      const p = await prisma.salesOrderDelivery.findUnique({ where: { id }, select: { order: { select: { id: true, reference: true } } } });
      return p ? { label: p.order.reference, path: `/sales-orders?order=${p.order.id}` } : null;
    }
    case "EXPENSE":
      return { label: id.slice(-8).toUpperCase(), path: "/reports" };
    case "SUPPLIER_BILL":
    case "FREIGHT_BILL": {
      const b = await prisma.supplierBill.findUnique({ where: { id }, select: { purchaseOrderId: true, reference: true } });
      return { label: b?.reference || id.slice(-8).toUpperCase(), path: b?.purchaseOrderId ? `/purchase-orders?order=${b.purchaseOrderId}` : "/purchase-orders" };
    }
    case "SUPPLIER_PAYMENT":
    case "SUPPLIER_PREPAYMENT":
    case "PREPAY_APPLICATION":
      return { label: id.slice(-8).toUpperCase(), path: "/purchase-orders" };
    case "VAN_RETURN": {
      const v = await prisma.vanReturn.findUnique({ where: { id }, select: { reference: true } });
      return { label: v?.reference || id, path: "/van-returns" };
    }
    case "DAMAGED_STOCK":
      return { label: id.slice(-8).toUpperCase(), path: "/damaged-stock" };
    case "CASH_SESSION":
      return { label: id.slice(-8).toUpperCase(), path: "/cash" };
    case "STOCK_TRANSFER": {
      const t = await prisma.stockTransfer.findUnique({ where: { id }, select: { reference: true } });
      return { label: t?.reference || id, path: `/transfer/history/${id}` };
    }
    case "STOCK_MOVEMENT":
      return { label: id.slice(-8).toUpperCase(), path: "/count" };
    default:
      return null;
  }
}

router.get("/journals/:id", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const j = await prisma.journalEntry.findFirst({
    where: { id: String(req.params.id), organizationId: orgId },
    include: {
      lines: { orderBy: { lineNo: "asc" }, include: { account: { select: { id: true, code: true, name: true, nameEn: true, systemKey: true, isControl: true } } } },
      reversedBy: { select: { id: true, number: true } },
      reversalOf: { select: { id: true, number: true } },
      attachments: { select: FILE_SELECT },
      period: { select: { id: true, year: true, month: true, status: true } },
      postingAudits: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!j) throw fail(404, "JOURNAL_NOT_FOUND", "القيد غير موجود", "Journal not found");
  const bIds = [...new Set(j.lines.map((l) => l.branchId).filter(Boolean))];
  const cIds = [...new Set(j.lines.map((l) => l.customerId).filter(Boolean))];
  const sIds = [...new Set(j.lines.map((l) => l.supplierId).filter(Boolean))];
  const [branches, customers, suppliers, users, source, audit] = await Promise.all([
    prisma.branch.findMany({ where: { id: { in: bIds } }, select: { id: true, name: true, nameEn: true } }),
    prisma.customer.findMany({ where: { id: { in: cIds } }, select: { id: true, name: true, companyName: true } }),
    prisma.supplier.findMany({ where: { id: { in: sIds } }, select: { id: true, name: true } }),
    userNames([j.createdByUserId, j.approvedByUserId, j.rejectedByUserId, j.submittedByUserId, ...j.postingAudits.map((a) => a.userId)]),
    sourceLink(j),
    prisma.auditLog.findMany({ where: { entityType: "JournalEntry", entityId: j.id }, orderBy: { createdAt: "asc" }, select: { action: true, summary: true, createdAt: true, userId: true } }),
  ]);
  const auditUsers = await userNames(audit.map((a) => a.userId));
  const bMap = new Map(branches.map((b) => [b.id, b]));
  const cMap = new Map(customers.map((c) => [c.id, c]));
  const sMap = new Map(suppliers.map((s) => [s.id, s]));
  res.json({
    ...journalRow(j, users),
    submittedBy: users.get(j.submittedByUserId) || null,
    reversalOfNumber: j.reversalOf?.number || null,
    period: j.period,
    source,
    canSelfApprove: req.user.role === "ADMIN",
    lines: j.lines.map((l) => ({
      id: l.id,
      lineNo: l.lineNo,
      accountId: l.accountId,
      account: l.account,
      debit: money(l.debit),
      credit: money(l.credit),
      branchId: l.branchId,
      branch: l.branchId ? bMap.get(l.branchId) || { id: l.branchId, name: "?", nameEn: "?" } : null,
      customerId: l.customerId,
      customer: l.customerId ? cMap.get(l.customerId) || { id: l.customerId, name: "?" } : null,
      supplierId: l.supplierId,
      supplier: l.supplierId ? sMap.get(l.supplierId) || { id: l.supplierId, name: "?" } : null,
      channel: l.channel,
      documentRef: l.documentRef,
      memo: l.memo,
    })),
    attachments: j.attachments,
    postingAudit: j.postingAudits.map((a) => ({ ...a, totalDebit: money(a.totalDebit), totalCredit: money(a.totalCredit), user: users.get(a.userId) || null })),
    audit: audit.map((a) => ({ ...a, user: auditUsers.get(a.userId) || null })),
  });
}));

router.post("/journals", requireModule("accounting", "create"), wrap(async (req, res) => {
  const b = req.body || {};
  const row = await createDraft(req.user.organizationId, req.user, {
    date: b.date,
    description: b.description,
    descriptionEn: b.descriptionEn,
    lines: b.lines,
    kind: "MANUAL",
    submit: b.submit === true,
    canControl: await canControl(req),
  });
  res.status(201).json(row);
}));

router.patch("/journals/:id", requireModule("accounting", "create"), wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await updateDraft(req.user.organizationId, req.user, String(req.params.id), { version: b.version, date: b.date, description: b.description, descriptionEn: b.descriptionEn, lines: b.lines, canControl: await canControl(req) }));
}));

router.delete("/journals/:id", requireModule("accounting", "create"), wrap(async (req, res) => {
  res.json(await deleteDraft(req.user.organizationId, req.user, String(req.params.id), { version: req.body?.version ?? req.query.version }));
}));

router.post("/journals/:id/submit", requireModule("accounting", "create"), wrap(async (req, res) => {
  res.json(await submitJournal(req.user.organizationId, req.user, String(req.params.id), { version: req.body?.version }));
}));

router.post("/journals/:id/approve", requireModule("accounting", "edit"), wrap(async (req, res) => {
  res.json(await approveJournal(req.user.organizationId, req.user, String(req.params.id), { version: req.body?.version }));
}));

router.post("/journals/:id/reject", requireModule("accounting", "edit"), wrap(async (req, res) => {
  res.json(await rejectJournal(req.user.organizationId, req.user, String(req.params.id), { version: req.body?.version, reason: req.body?.reason }));
}));

/** Reverse a posted journal (manual or automatic) on a date in an open period. */
router.post("/journals/:id/reverse", requireModule("accounting", "delete"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const id = String(req.params.id);
  const reason = String(req.body?.reason || "").trim();
  if (!reason) throw fail(400, "JOURNAL_REVERSE_REASON", "اكتب سبب العكس", "Enter the reason for the reversal");
  const date = journalDate(req.body?.date || qatarDayKey());
  const out = await prisma.$transaction(async (tx) => {
    await lockLedger(tx, orgId);
    const j = await tx.journalEntry.findFirst({ where: { id, organizationId: orgId } });
    if (!j) throw fail(404, "JOURNAL_NOT_FOUND", "القيد غير موجود", "Journal not found");
    if (req.body?.version != null && Number(req.body.version) !== j.version) throw fail(409, "STALE_EDIT", "تم تعديل هذا السجل من قِبل شخص آخر. أعد التحميل وحاول مرة أخرى.", "This record was changed by someone else. Reload and try again.");
    if (j.kind === "CLOSING") throw fail(409, "JOURNAL_CLOSING", "قيد إقفال السنة يُعكس بإعادة فتح السنة", "The year-end closing entry is reversed by reopening the year");
    const r = await reverseJournal(tx, orgId, id, {
      date,
      userId: req.user.sub,
      strictPeriod: true,
      description: `عكس ${j.number}: ${reason}`,
      descriptionEn: `Reversal of ${j.number}: ${reason}`,
    });
    await writeAudit({ userId: req.user.sub, action: "JOURNAL_REVERSE", entityType: "JournalEntry", entityId: id, summary: `${j.number} reversed by ${r.number}: ${reason}`, meta: { reversalId: r.id, reason, date } }, tx);
    await writeAudit({ userId: req.user.sub, action: "JOURNAL_REVERSE", entityType: "JournalEntry", entityId: r.id, summary: `${r.number} reverses ${j.number}: ${reason}`, meta: { originalId: id, reason } }, tx);
    return r;
  }, { maxWait: 20000, timeout: 60000 });
  res.status(201).json({ id: out.id, number: out.number });
}));

router.post("/journals/:id/attachments", requireModule("accounting", "create"), singleFile, wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const j = await prisma.journalEntry.findFirst({ where: { id: String(req.params.id), organizationId: orgId }, select: { id: true, number: true } });
  if (!j) throw fail(404, "JOURNAL_NOT_FOUND", "القيد غير موجود", "Journal not found");
  const file = await saveBusinessFile({ orgId, userId: req.user.sub, purpose: "JOURNAL_ATTACHMENT", buffer: req.file?.buffer, originalName: req.file?.originalname });
  const row = await prisma.businessFile.update({ where: { id: file.id }, data: { journalEntryId: j.id }, select: FILE_SELECT });
  await writeAudit({ userId: req.user.sub, action: "JOURNAL_ATTACH", entityType: "JournalEntry", entityId: j.id, summary: `${j.number}: ${row.fileName}` });
  res.status(201).json(row);
}));

router.get("/journals/:id/attachments/:fileId/link", requireModule("accounting", "view"), wrap(async (req, res) => {
  const file = await prisma.businessFile.findFirst({ where: { id: String(req.params.fileId), journalEntryId: String(req.params.id), organizationId: req.user.organizationId }, select: FILE_SELECT });
  if (!file) throw fail(404, "FILE_NOT_FOUND", "الملف غير موجود", "File not found");
  res.json({ ...signedFileLink(file.id, req.user.sub), fileName: file.fileName, mime: file.mime });
}));

// ---------------------------------------------------------------- general ledger, trial balance

/** Lines of one account with a running balance (natural sign), opening balance before `from`. */
router.get("/ledger", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const accountId = String(req.query.accountId || "");
  const account = await prisma.account.findFirst({ where: { id: accountId, organizationId: orgId } });
  if (!account) throw fail(400, "ACCOUNT_REQUIRED", "اختر الحساب", "Choose an account");
  const range = qatarRange(req.query, { defaultFrom: new Date(Date.now() - 31 * 86400000) });
  if (!range) throw fail(400, "DATE_INVALID", "تاريخ غير صالح", "Invalid date");
  const dims = {};
  if (req.query.branchId) dims.branchId = String(req.query.branchId);
  if (req.query.customerId) dims.customerId = String(req.query.customerId);
  if (req.query.supplierId) dims.supplierId = String(req.query.supplierId);
  const sign = account.normalBalance === "CREDIT" ? -1 : 1;
  const before = await prisma.journalLine.aggregate({ where: { accountId, ...dims, journalEntry: { status: "POSTED", entryDate: { lt: range.from } } }, _sum: { debit: true, credit: true } });
  let running = sign * (d(before._sum.debit) - d(before._sum.credit));
  const opening = running;
  const lines = await prisma.journalLine.findMany({
    where: { accountId, ...dims, journalEntry: { status: "POSTED", entryDate: { gte: range.from, lt: range.to } } },
    include: { journalEntry: { select: { id: true, number: true, entryDate: true, eventDate: true, description: true, descriptionEn: true, sourceType: true, kind: true } } },
    orderBy: [{ journalEntry: { entryDate: "asc" } }, { journalEntry: { createdAt: "asc" } }, { lineNo: "asc" }],
    take: 5000,
  });
  const rows = lines.map((l) => {
    running += sign * (l.debit - l.credit);
    return { id: l.id, journalId: l.journalEntryId, number: l.journalEntry.number, entryDate: l.journalEntry.entryDate, description: l.journalEntry.description, descriptionEn: l.journalEntry.descriptionEn || l.journalEntry.description, sourceType: l.journalEntry.sourceType, kind: l.journalEntry.kind, debit: money(l.debit), credit: money(l.credit), balance: money(running), branchId: l.branchId, customerId: l.customerId, supplierId: l.supplierId, channel: l.channel, memo: l.memo };
  });
  res.json({ account: { id: account.id, code: account.code, name: account.name, nameEn: account.nameEn, normalBalance: account.normalBalance }, from: range.from, to: range.to, opening: money(opening), closing: money(running), rows, truncated: lines.length >= 5000 });
}));

/** Balances per account up to a date (inclusive Qatar day). Phase 2 builds the full report on this. */
router.get("/trial-balance", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const range = qatarRange({ from: "1970-01-01", to: req.query.asOf || qatarDayKey() });
  if (!range) throw fail(400, "DATE_INVALID", "تاريخ غير صالح", "Invalid date");
  const rows = await prisma.$queryRaw`
    SELECT a.id, a.code, a.name, a."nameEn", a.type, a."normalBalance", COALESCE(SUM(l.debit), 0)::bigint AS dr, COALESCE(SUM(l.credit), 0)::bigint AS cr
    FROM "Account" a JOIN "JournalLine" l ON l."accountId" = a.id JOIN "JournalEntry" j ON j.id = l."journalEntryId"
    WHERE a."organizationId" = ${orgId} AND j.status = 'POSTED' AND j."entryDate" < ${range.to}
    GROUP BY a.id ORDER BY a.code`;
  let tdr = 0;
  let tcr = 0;
  const out = rows.map((r) => {
    const net = Number(r.dr) - Number(r.cr);
    const debit = net > 0 ? net : 0;
    const credit = net < 0 ? -net : 0;
    tdr += debit;
    tcr += credit;
    return { id: r.id, code: r.code, name: r.name, nameEn: r.nameEn, type: r.type, debit: money(debit), credit: money(credit) };
  });
  res.json({ asOf: qatarDayKey(new Date(range.to.getTime() - 1)), rows: out, totals: { debit: money(tdr), credit: money(tcr) }, balanced: tdr === tcr });
}));

// ---------------------------------------------------------------- periods

function periodRow(p) {
  return { id: p.id, version: p.version, year: p.year, month: p.month, startsAt: p.startsAt, endsAt: p.endsAt, status: p.status, closedAt: p.closedAt, closedByUserId: p.closedByUserId, reopenedAt: p.reopenedAt, lockedAt: p.lockedAt };
}

router.get("/periods", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const now = qatarMonthOf(new Date());
  const year = Number(req.query.year) || now.year;
  if (year < 2000 || year > 2100) throw fail(400, "DATE_INVALID", "تاريخ غير صالح", "Invalid date");
  const periods = [];
  for (let m = 1; m <= 12; m += 1) {
    const existing = await prisma.accountingPeriod.findUnique({ where: { organizationId_year_month: { organizationId: orgId, year, month: m } } });
    // Reading never writes: a month without a row is shown by its key ("YYYY-MM"); closing it creates it.
    const started = year < now.year || (year === now.year && m <= now.month);
    const b = monthBounds(year, m);
    periods.push(existing || (started ? { id: `${year}-${String(m).padStart(2, "0")}`, version: 1, year, month: m, startsAt: b.startsAt, endsAt: b.endsAt, status: "OPEN" } : null));
  }
  const counts = await prisma.journalEntry.groupBy({ by: ["periodId"], where: { organizationId: orgId, status: "POSTED", periodId: { in: periods.filter(Boolean).map((p) => p.id) } }, _count: { _all: true } });
  const cMap = new Map(counts.map((c) => [c.periodId, c._count._all]));
  const users = await userNames(periods.filter(Boolean).map((p) => p.closedByUserId));
  const years = await prisma.accountingPeriod.findMany({ where: { organizationId: orgId }, distinct: ["year"], select: { year: true }, orderBy: { year: "asc" } });
  res.json({
    year,
    years: [...new Set([...years.map((y) => y.year), now.year])].sort(),
    periods: periods.map((p, i) => (p ? { ...periodRow(p), journals: cMap.get(p.id) || 0, closedBy: users.get(p.closedByUserId) || null } : { year, month: i + 1, status: "OPEN", future: true })),
    canReopen: req.user.role === "ADMIN",
    canClose: await hasModule(req, "accounting", "refund"),
  });
}));

router.get("/periods/:id/checklist", requireModule("accounting", "view"), wrap(async (req, res) => {
  const p = await periodById(req.user.organizationId, String(req.params.id));
  const list = await monthChecklist(req.user.organizationId, p);
  res.json({ period: periodRow(p), ...list, items: list.items.map((i) => (i.amount != null ? { ...i, amount: money(i.amount) } : i)) });
}));

router.post("/periods/:id/close", requireModule("accounting", "refund"), wrap(async (req, res) => {
  const p = await closeMonth(req.user.organizationId, req.user, String(req.params.id), { version: req.body?.version, acknowledgeSuspense: req.body?.acknowledgeSuspense === true });
  res.json(periodRow(p));
}));

router.post("/periods/:id/reopen", requireModule("accounting", "view"), wrap(async (req, res) => {
  const p = await reopenMonth(req.user.organizationId, req.user, String(req.params.id), { version: req.body?.version, reason: req.body?.reason });
  res.json(periodRow(p));
}));

router.get("/years/:year/checklist", requireModule("accounting", "view"), wrap(async (req, res) => {
  const list = await yearChecklist(req.user.organizationId, Number(req.params.year));
  res.json({ ...list, periods: list.periods.map(periodRow), items: list.items.map((i) => (i.amount != null ? { ...i, amount: money(i.amount) } : i)) });
}));

router.post("/years/:year/close", requireModule("accounting", "refund"), wrap(async (req, res) => {
  const out = await closeYear(req.user.organizationId, req.user, Number(req.params.year));
  res.json({ ...out, profit: money(out.profit) });
}));

router.post("/years/:year/reopen", requireModule("accounting", "view"), wrap(async (req, res) => {
  res.json(await reopenYear(req.user.organizationId, req.user, Number(req.params.year), { reason: req.body?.reason }));
}));

// ---------------------------------------------------------------- opening balances

async function firstActivity(orgId) {
  const row = await prisma.journalEntry.findFirst({ where: { organizationId: orgId, status: "POSTED", kind: "AUTO" }, orderBy: { eventDate: "asc" }, select: { eventDate: true } });
  return row?.eventDate || null;
}

router.get("/opening-balances", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  await ensureChart(prisma, orgId);
  const [journals, first, stock] = await Promise.all([
    prisma.journalEntry.findMany({ where: { organizationId: orgId, kind: "OPENING" }, orderBy: { createdAt: "desc" }, include: { reversedBy: { select: { id: true, number: true } } } }),
    firstActivity(orgId),
    prisma.$queryRaw`
      SELECT COALESCE(SUM(l.debit - l.credit), 0)::bigint AS v FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId" JOIN "Account" a ON a.id = l."accountId"
      WHERE l."organizationId" = ${orgId} AND j.status = 'POSTED' AND a."systemKey" IN ('INVENTORY', 'DAMAGED_STOCK')
        AND EXISTS (SELECT 1 FROM "JournalLine" l2 JOIN "Account" a2 ON a2.id = l2."accountId" WHERE l2."journalEntryId" = j.id AND a2."systemKey" = 'OPENING_EQUITY')
        AND j.kind <> 'OPENING'`,
  ]);
  const users = await userNames(journals.flatMap((j) => [j.createdByUserId, j.approvedByUserId]));
  const firstDay = first ? qatarDayKey(first) : null;
  res.json({
    journals: journals.map((j) => journalRow(j, users)),
    firstActivity: firstDay,
    suggestedDate: firstDay ? qatarDayKey(new Date(Date.parse(`${firstDay}T00:00:00Z`) - 86400000)) : qatarDayKey(),
    stockAlreadyInBooks: money(Number(stock[0]?.v || 0)),
  });
}));

/**
 * Opening balances → one OPENING journal (draft, or submitted with submit = true) for approval.
 * body: { date, description?, bank, cash: [{ branchId, amount }], customers: [{ customerId, amount }],
 *   suppliers: [{ supplierId, amount }], stock: [{ branchId, amount }], fixedAssets, vehicles,
 *   accumulatedDepreciation, submit }. The offset goes to opening balance equity.
 */
router.post("/opening-balances", requireModule("accounting", "create"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const b = req.body || {};
  const date = journalDate(b.date);
  const first = await firstActivity(orgId);
  if (first && qatarDayKey(date) >= qatarDayKey(first)) {
    throw fail(400, "OPENING_DATE_AFTER_ACTIVITY", "تاريخ الأرصدة الافتتاحية يجب أن يكون قبل أول عملية في النظام", "The opening balances date must be before the first transaction in the system", { firstActivity: qatarDayKey(first) });
  }
  await ensureChart(prisma, orgId);
  const keys = await prisma.account.findMany({ where: { organizationId: orgId, systemKey: { in: ["BANK", "CASH", "AR", "AP", "INVENTORY", "FIXED_ASSETS", "VEHICLES", "ACCUM_DEPRECIATION", "OPENING_EQUITY"] } } });
  const acc = Object.fromEntries(keys.map((a) => [a.systemKey, a.id]));
  const amt = (v, field) => {
    if (v == null || String(v).trim() === "") return 0;
    const n = toDirhams(v, { allowNegative: false });
    if (n == null) throw fail(400, "AMOUNT_INVALID", "المبلغ غير صالح (رقمان عشريان كحد أقصى)", "Invalid amount (at most 2 decimals)", { field });
    return n;
  };
  const lines = [];
  let net = 0;
  const debit = (accountId, value, extra = {}) => {
    if (!value) return;
    lines.push({ accountId, debit: value / 100, ...extra });
    net += value;
  };
  const credit = (accountId, value, extra = {}) => {
    if (!value) return;
    lines.push({ accountId, credit: value / 100, ...extra });
    net -= value;
  };
  debit(acc.BANK, amt(b.bank, "bank"), { memo: "Bank" });
  for (const c of Array.isArray(b.cash) ? b.cash : []) debit(acc.CASH, amt(c.amount, "cash"), { branchId: c.branchId || null, memo: "Cash" });
  for (const c of Array.isArray(b.customers) ? b.customers : []) {
    if (!c?.customerId) throw fail(400, "JOURNAL_CUSTOMER_REQUIRED", "اختر العميل لرصيد الذمم", "Choose the customer for a receivable");
    debit(acc.AR, amt(c.amount, "customers"), { customerId: c.customerId });
  }
  for (const s of Array.isArray(b.suppliers) ? b.suppliers : []) {
    if (!s?.supplierId) throw fail(400, "JOURNAL_SUPPLIER_REQUIRED", "اختر المورد لرصيد الذمم الدائنة", "Choose the supplier for a payable");
    credit(acc.AP, amt(s.amount, "suppliers"), { supplierId: s.supplierId });
  }
  for (const s of Array.isArray(b.stock) ? b.stock : []) debit(acc.INVENTORY, amt(s.amount, "stock"), { branchId: s.branchId || null, memo: "Stock before the system" });
  debit(acc.FIXED_ASSETS, amt(b.fixedAssets, "fixedAssets"), { memo: "Fixed assets at cost" });
  debit(acc.VEHICLES, amt(b.vehicles, "vehicles"), { memo: "Vehicles at cost" });
  credit(acc.ACCUM_DEPRECIATION, amt(b.accumulatedDepreciation, "accumulatedDepreciation"), { memo: "Accumulated depreciation" });
  if (!lines.length) throw fail(400, "OPENING_EMPTY", "أدخل رصيداً افتتاحياً واحداً على الأقل", "Enter at least one opening balance");
  if (net > 0) lines.push({ accountId: acc.OPENING_EQUITY, credit: net / 100, memo: "Opening balance equity" });
  else if (net < 0) lines.push({ accountId: acc.OPENING_EQUITY, debit: -net / 100, memo: "Opening balance equity" });
  const row = await createDraft(orgId, req.user, {
    date: qatarDayKey(date),
    description: String(b.description || "").trim() || `أرصدة افتتاحية في ${qatarDayKey(date)}`,
    descriptionEn: String(b.descriptionEn || "").trim() || `Opening balances at ${qatarDayKey(date)}`,
    lines: lines.map((l) => ({ ...l, debit: l.debit != null ? l.debit.toFixed(2) : undefined, credit: l.credit != null ? l.credit.toFixed(2) : undefined })),
    kind: "OPENING",
    submit: b.submit === true,
  });
  res.status(201).json(row);
}));

// ---------------------------------------------------------------- checks, reconciliation, repair

router.get("/status", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const [pending, errors, queue] = await Promise.all([
    pendingCounts(prisma, orgId),
    prisma.ledgerPostError.findMany({ where: { organizationId: orgId, resolvedAt: null }, orderBy: { lastAttemptAt: "desc" }, take: 50 }),
    prisma.journalEntry.count({ where: { organizationId: orgId, status: "SUBMITTED" } }),
  ]);
  res.json({ pending, pendingTotal: Object.values(pending).reduce((a, b) => a + b, 0), errors, awaitingApproval: queue, sourceLabels: SOURCE_LABELS });
}));

router.get("/checks", requireModule("accounting", "view"), wrap(async (req, res) => {
  const out = await integrityChecks(req.user.organizationId);
  const MONEY_CHECKS = new Set(["debitsEqualCredits", "inventoryEqualsStockValue", "arEqualsCustomerBalances", "salesOrdersReceivableLessDeposits", "apEqualsSupplierBalances"]);
  res.json({ ok: out.ok, checks: out.checks.map((c) => (MONEY_CHECKS.has(c.key) ? { ...c, ledgerQar: money(c.ledger), expectedQar: money(c.expected), diffQar: money(c.diff) } : c)) });
}));

/** Ledger P&L by channel vs Finance for the range (Qatar days, inclusive), in riyals. */
router.get("/reconcile", requireModule("accounting", "view"), wrap(async (req, res) => {
  const range = qatarRange(req.query);
  if (!range) throw fail(400, "DATE_INVALID", "تاريخ غير صالح", "Invalid date");
  const out = await reconcileWithFinance(req.user.organizationId, range);
  res.json({ ...out, lines: out.lines.map((l) => ({ ...l, ledger: money(l.ledger), finance: money(l.finance), diff: money(l.diff) })), notInFinance: money(out.notInFinance), unassigned: money(out.unassigned) });
}));

router.get("/pnl", requireModule("accounting", "view"), wrap(async (req, res) => {
  const range = qatarRange(req.query);
  if (!range) throw fail(400, "DATE_INVALID", "تاريخ غير صالح", "Invalid date");
  const p = await ledgerPnl(req.user.organizationId, range);
  res.json({ ...p, channels: Object.fromEntries(Object.entries(p.channels).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([a, b]) => [a, money(b)]))])), freightOnSold: money(p.freightOnSold), expenses: money(p.expenses), other: money(p.other) });
}));

/** "Post missing journals": everything not yet posted (failed ones again) and the stock valuation. */
router.post("/post-missing", requireModule("accounting", "edit"), wrap(async (req, res) => {
  const out = await repair(req.user.organizationId, { userId: req.user.sub });
  await writeAudit({ userId: req.user.sub, action: "LEDGER_REPAIR", entityType: "Organization", entityId: req.user.organizationId, summary: `Posted ${out.posted} journal(s), ${out.failed} failed, ${out.valuation} valuation adjustment(s)`, meta: out });
  res.json(out);
}));

router.post("/valuation", requireModule("accounting", "edit"), wrap(async (req, res) => {
  const out = await postValuation(req.user.organizationId, { userId: req.user.sub });
  if (out.posted) await writeAudit({ userId: req.user.sub, action: "LEDGER_VALUATION", entityType: "Organization", entityId: req.user.organizationId, summary: `Stock valuation adjustment: ${out.posted} journal(s)`, meta: { diffs: out.diffs } });
  res.json({ posted: out.posted, diffs: out.diffs.map((x) => ({ ...x, stock: money(x.stock), ledger: money(x.ledger), diff: money(x.diff) })) });
}));

/** Pickers for the journal editor and opening balances. */
router.get("/options", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const q = String(req.query.q || "").trim();
  const [branches, suppliers, customers] = await Promise.all([
    prisma.branch.findMany({ where: { organizationId: orgId }, select: { id: true, name: true, nameEn: true, kind: true, isActive: true }, orderBy: { name: "asc" } }),
    prisma.supplier.findMany({ where: { organizationId: orgId }, select: { id: true, name: true, isFreight: true, isActive: true }, orderBy: { name: "asc" } }),
    prisma.customer.findMany({
      where: { organizationId: orgId, ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }, { companyName: { contains: q, mode: "insensitive" } }] } : {}) },
      select: { id: true, name: true, phone: true, companyName: true, accountBalance: true },
      orderBy: { name: "asc" },
      take: 50,
    }),
  ]);
  res.json({ branches, suppliers, customers: customers.map((c) => ({ ...c, accountBalance: money(c.accountBalance) })), canControl: await canControl(req), isTopAdmin: req.user.role === "ADMIN", userId: req.user.sub });
}));

router.use(accountingReports);

export default router;
