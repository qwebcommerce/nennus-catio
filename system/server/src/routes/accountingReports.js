/**
 * fix-gl phase 2: accounting reports and tools (docs/testing/accounting-reports.md), mounted under
 * /api/accounting by routes/accounting.js (authenticated there). Module `accounting`:
 *   view    financial statements, customer / supplier ledgers and aging, inventory valuation,
 *           reconciliations (read), fixed asset register, audit log
 *   create  statement lines (import / enter), matching, journals for statement items, cash counts,
 *           fixed assets (acquisition / disposal journals go through approval)
 *   edit    finalise a reconciliation, run depreciation
 *   export  every report as Excel / CSV / PDF in English or Arabic (each export is audited)
 * Reopening a finalised reconciliation: top admin only. Money in the API is riyals ("12.50").
 */
import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { requireModule } from "../middleware/auth.js";
import { fail } from "../lib/bizError.js";
import { fmt, toDirhams } from "../lib/money.js";
import { writeAudit } from "../lib/auditLog.js";
import { qatarDayKey } from "../lib/qatarTime.js";
import { singleFile } from "./files.js";
import { ensureChart } from "../lib/ledger/chart.js";
import { integrityChecks } from "../lib/ledger/reconcile.js";
import { accountStatement, balanceSheet, incomeStatement, trialBalance } from "../lib/ledger/statements.js";
import { aging, partyStatement } from "../lib/ledger/subledger.js";
import { inventoryValuation } from "../lib/ledger/inventoryReport.js";
import { ASSET_CATEGORIES, depreciationDue, loadAssets, missingMonths, runDepreciation, schedule, ymIndex, ymOfDate } from "../lib/ledger/assets.js";
import {
  addStatementLines, autoMatch, cashCounts, checkAccount, createCashCount, createMatch, createRec, deleteMatch, deleteRec, deleteStatementLine,
  editStatementLine, finaliseRec, ledgerBalance, loadRec, parseStatementFile, prepareJournal, reconcilableAccounts, reopenRec, syncPrepared, updateRec, workspace,
} from "../lib/ledger/bankrec.js";
import { createDraft, deleteDraft, journalDate } from "../lib/ledger/manual.js";
import { buildTable, writeTable } from "../lib/ledger/exportTables.js";
import { pdfCompany } from "../lib/companyProfile.js";

const router = Router();

const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (e) {
    const msg = String(e?.message || "");
    if (msg.includes("LEDGER_PERIOD_CLOSED")) return next(fail(409, "LEDGER_PERIOD_CLOSED", "الفترة المحاسبية لهذا التاريخ مقفلة؛ اختر تاريخاً في فترة مفتوحة", "The accounting period of this date is closed; choose a date in an open period"));
    next(e);
  }
};

// ---------------------------------------------------------------- helpers

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function dayParam(v, fallback) {
  const s = v == null || v === "" ? fallback : String(v).slice(0, 10);
  if (!DAY_RE.test(String(s)) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw fail(400, "DATE_INVALID", "تاريخ غير صالح", "Invalid date");
  return s;
}
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const monthStart = (day = qatarDayKey()) => `${day.slice(0, 8)}01`;
const bool = (v) => v === true || v === "true" || v === "1";
function riyalsIn(v, { field = "amount", negative = false, required = true } = {}) {
  if (v == null || String(v).trim() === "") {
    if (!required) return null;
    throw fail(400, "AMOUNT_INVALID", "المبلغ غير صالح (رقمان عشريان كحد أقصى)", "Invalid amount (at most 2 decimals)", { field });
  }
  const n = toDirhams(v, { allowNegative: negative });
  if (n == null) throw fail(400, "AMOUNT_INVALID", "المبلغ غير صالح (رقمان عشريان كحد أقصى)", "Invalid amount (at most 2 decimals)", { field });
  return n;
}

const MONEY = new Set([
  "debit", "credit", "balance", "opening", "closing", "openingDebit", "openingCredit", "closingDebit", "closingCredit", "total", "amount",
  "current", "d1_30", "d31_60", "d61_90", "d90plus", "charges", "settlements", "charge", "settlement", "controlTotal", "subledgerTotal", "unassigned",
  "ledgerBalance", "statementBalance", "statementComputed", "openingBalance", "ledgerBeforeStart", "openingDifference", "ledgerNotOnStatement",
  "statementNotInLedger", "adjustedStatement", "adjustedLedger", "difference", "unitCost", "value", "goods", "damaged", "stockValue", "glInventory",
  "glDamaged", "ledger", "pendingValuation", "cost", "salvage", "openingAccumulated", "accumulated", "bookValue", "closingBalance", "disposalProceeds",
  "netRevenue", "grossProfit", "operatingProfit", "netProfit", "priorYearsProfit", "currentYearProfit", "liabilitiesAndEquity", "expected", "diff", "counted", "gain",
]);
const CONTAINERS = new Set(["amounts", "channels", "buckets", "totals", "total", "priorYearsProfit", "currentYearProfit", "liabilitiesAndEquity", "netRevenue", "grossProfit", "operatingProfit", "netProfit"]);
/** Dirham figures → riyal strings, by key (dates, counts and quantities untouched). */
function R(v, key = null, parent = null) {
  if (typeof v === "number") return (key && MONEY.has(key)) || (parent && CONTAINERS.has(parent)) ? fmt(v) : v;
  if (v instanceof Date || v == null) return v;
  if (Array.isArray(v)) return v.map((x) => R(x, key, key));
  if (typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = R(x, k, key);
    return out;
  }
  return v;
}

async function branchName(orgId, branchId) {
  if (!branchId) return null;
  const b = await prisma.branch.findFirst({ where: { id: String(branchId), organizationId: orgId }, select: { name: true, nameEn: true } });
  if (!b) throw fail(400, "JOURNAL_LOCATION_INVALID", "الموقع غير موجود", "Unknown location");
  return b;
}
const partyOf = (p) => {
  const x = String(p || "").toLowerCase().replace(/s$/, "");
  if (x !== "customer" && x !== "supplier") throw fail(400, "PARTY_INVALID", "اختر العملاء أو الموردين", "Choose customers or suppliers");
  return x;
};

// ---------------------------------------------------------------- report loaders (dirhams)

const LOADERS = {
  "trial-balance": async (orgId, q) => trialBalance(orgId, { fromDay: dayParam(q.from, monthStart()), toDay: dayParam(q.to, qatarDayKey()), branchId: q.branchId || null, includeClosing: bool(q.includeClosing) }),
  "balance-sheet": async (orgId, q) => balanceSheet(orgId, { days: [dayParam(q.asOf, qatarDayKey()), ...(q.compareTo ? [dayParam(q.compareTo)] : [])], branchId: q.branchId || null }),
  "income-statement": async (orgId, q) => incomeStatement(orgId, { fromDay: dayParam(q.from, monthStart()), toDay: dayParam(q.to, qatarDayKey()), branchId: q.branchId || null, byChannel: bool(q.byChannel), compare: bool(q.compare), basis: q.basis === "event" ? "event" : "posting" }),
  "account-statement": async (orgId, q) => {
    const out = await accountStatement(orgId, { accountId: String(q.accountId || ""), fromDay: dayParam(q.from, monthStart()), toDay: dayParam(q.to, qatarDayKey()), branchId: q.branchId || null });
    if (!out) throw fail(400, "ACCOUNT_REQUIRED", "اختر الحساب", "Choose an account");
    return out;
  },
  "customer-statement": async (orgId, q) => partyStatement(orgId, "customer", String(q.partyId || ""), { fromDay: dayParam(q.from, addDays(qatarDayKey(), -90)), toDay: dayParam(q.to, qatarDayKey()) }),
  "supplier-statement": async (orgId, q) => partyStatement(orgId, "supplier", String(q.partyId || ""), { fromDay: dayParam(q.from, addDays(qatarDayKey(), -90)), toDay: dayParam(q.to, qatarDayKey()) }),
  aging: async (orgId, q) => aging(orgId, partyOf(q.party), { asOfDay: dayParam(q.asOf, qatarDayKey()), basis: q.basis === "document" ? "document" : "due" }),
  "inventory-valuation": async (orgId, q) => inventoryValuation(orgId, { asOfDay: dayParam(q.asOf, qatarDayKey()), branchId: q.branchId || null }),
  "fixed-assets": async (orgId) => assetRows(orgId),
  "asset-schedule": async (orgId, q) => assetDetail(orgId, String(q.assetId || "")),
  reconciliation: async (orgId, q) => recView(orgId, String(q.id || "")),
  "cash-counts": async (orgId, q) => cashCountRows(orgId, q),
  "audit-log": async (orgId, q) => (await auditRows(orgId, { ...q, limit: 5000 })).actions,
};

// ---------------------------------------------------------------- financial statements

router.get("/reports/:report", requireModule("accounting", "view"), wrap(async (req, res) => {
  const key = String(req.params.report);
  if (!["trial-balance", "balance-sheet", "income-statement", "account-statement"].includes(key)) throw fail(404, "REPORT_NOT_FOUND", "التقرير غير موجود", "Report not found");
  if (req.query.branchId) await branchName(req.user.organizationId, req.query.branchId);
  res.json(R(await LOADERS[key](req.user.organizationId, req.query)));
}));

// ---------------------------------------------------------------- customers and suppliers

router.get("/subledger/aging", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const out = await LOADERS.aging(orgId, req.query);
  // Today: the operational subledgers too (customer balances, sales orders, supplier bills).
  let operational = null;
  if (out.asOf === qatarDayKey()) {
    const checks = (await integrityChecks(orgId)).checks;
    const keys = out.party === "customer" ? ["arEqualsCustomerBalances", "salesOrdersReceivableLessDeposits"] : ["apEqualsSupplierBalances"];
    operational = checks.filter((c) => keys.includes(c.key)).map((c) => ({ key: c.key, ok: c.ok, ledger: c.ledger, expected: c.expected, diff: c.diff }));
  }
  res.json(R({ ...out, operational }));
}));

router.get("/subledger/:party/:id/statement", requireModule("accounting", "view"), wrap(async (req, res) => {
  const party = partyOf(req.params.party);
  res.json(R(await LOADERS[`${party}-statement`](req.user.organizationId, { ...req.query, partyId: req.params.id })));
}));

router.get("/subledger/:party/:id/aging", requireModule("accounting", "view"), wrap(async (req, res) => {
  const party = partyOf(req.params.party);
  res.json(R(await aging(req.user.organizationId, party, { asOfDay: dayParam(req.query.asOf, qatarDayKey()), basis: req.query.basis === "document" ? "document" : "due", partyId: String(req.params.id), withItems: true })));
}));

router.get("/subledger/parties", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const party = partyOf(req.query.party);
  const q = String(req.query.q || "").trim();
  if (party === "supplier") {
    const rows = await prisma.supplier.findMany({ where: { organizationId: orgId, ...(q ? { name: { contains: q, mode: "insensitive" } } : {}) }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 100 });
    return res.json({ rows });
  }
  const rows = await prisma.customer.findMany({ where: { organizationId: orgId, ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }, { companyName: { contains: q, mode: "insensitive" } }] } : {}) }, select: { id: true, name: true, companyName: true, phone: true }, orderBy: { name: "asc" }, take: 100 });
  res.json({ rows });
}));

// ---------------------------------------------------------------- inventory valuation

router.get("/inventory-valuation", requireModule("accounting", "view"), wrap(async (req, res) => {
  if (req.query.branchId) await branchName(req.user.organizationId, req.query.branchId);
  res.json(R(await LOADERS["inventory-valuation"](req.user.organizationId, req.query)));
}));

// ---------------------------------------------------------------- bank / cash reconciliation

router.get("/bank-rec/accounts", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const accounts = await reconcilableAccounts(prisma, orgId);
  const branches = await prisma.branch.findMany({ where: { organizationId: orgId }, select: { id: true, name: true, nameEn: true, isActive: true }, orderBy: { name: "asc" } });
  const recs = await prisma.bankReconciliation.findMany({ where: { organizationId: orgId, kind: "BANK" }, orderBy: { statementDate: "desc" }, select: { id: true, number: true, accountId: true, branchId: true, status: true, statementDate: true } });
  const unmatched = await prisma.bankStatementLine.groupBy({ by: ["accountId", "branchId"], where: { organizationId: orgId, matchId: null }, _count: { _all: true } });
  const now = new Date(Date.now() + 86400000 * 2);
  const rows = [];
  for (const a of accounts) {
    const scopes = a.systemKey === "CASH" ? branches.filter((b) => b.isActive).map((b) => b.id) : [null];
    for (const b of scopes) {
      const mine = recs.filter((r) => r.accountId === a.id && (r.branchId || null) === b);
      rows.push({
        accountId: a.id, code: a.code, name: a.name, nameEn: a.nameEn || a.name, systemKey: a.systemKey, branchId: b,
        branch: b ? branches.find((x) => x.id === b) : null,
        balance: await ledgerBalance(prisma, orgId, a.id, b, now),
        lastFinalised: mine.find((r) => r.status === "FINALISED") || null,
        draft: mine.find((r) => r.status === "DRAFT") || null,
        unmatchedLines: unmatched.find((u) => u.accountId === a.id && (u.branchId || null) === b)?._count._all || 0,
      });
    }
  }
  res.json(R({ rows, branches }));
}));

router.get("/bank-rec", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const where = { organizationId: orgId, kind: "BANK" };
  if (req.query.accountId) where.accountId = String(req.query.accountId);
  if (req.query.accountId) where.branchId = req.query.branchId ? String(req.query.branchId) : null;
  const rows = await prisma.bankReconciliation.findMany({ where, orderBy: { statementDate: "desc" }, take: 200 });
  const users = await userMap(rows.flatMap((r) => [r.createdByUserId, r.finalisedByUserId]));
  res.json(R({ rows: rows.map((r) => ({ ...r, snapshot: undefined, createdBy: users.get(r.createdByUserId) || null, finalisedBy: users.get(r.finalisedByUserId) || null })) }));
}));

async function userMap(ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const rows = await prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true, nameEn: true } });
  return new Map(rows.map((u) => [u.id, { id: u.id, name: u.name, nameEn: u.nameEn || u.name }]));
}

/** Reconciliation with its workspace (a finalised one shows its snapshot figures). */
async function recView(orgId, id, { userId = null } = {}) {
  const rec = await loadRec(prisma, orgId, id);
  if (rec.status === "DRAFT") await syncPrepared(orgId, rec.accountId, rec.branchId, userId);
  const ws = await workspace(orgId, rec);
  if (rec.status === "FINALISED" && rec.snapshot) {
    ws.summary = { ...ws.summary, ...Object.fromEntries(Object.entries(rec.snapshot).filter(([k]) => !["outstandingLedger", "outstandingLedgerMore"].includes(k))), canFinalise: false };
    ws.outstanding = { ledger: rec.snapshot.outstandingLedger || [], statement: [] };
  }
  const journalIds = ws.statementLines?.map((s) => s.journalEntryId).filter(Boolean) || [];
  const journals = journalIds.length ? await prisma.journalEntry.findMany({ where: { id: { in: journalIds } }, select: { id: true, number: true, status: true, version: true } }) : [];
  const users = await userMap([rec.createdByUserId, rec.finalisedByUserId]);
  const branch = rec.branchId ? await prisma.branch.findUnique({ where: { id: rec.branchId }, select: { id: true, name: true, nameEn: true } }) : null;
  return {
    ...rec,
    snapshot: undefined,
    statementDay: qatarDayKey(rec.statementDate),
    startDay: qatarDayKey(rec.startDate),
    branch,
    createdBy: users.get(rec.createdByUserId) || null,
    finalisedBy: users.get(rec.finalisedByUserId) || null,
    ...ws,
    statementLines: ws.statementLines?.map((s) => ({ ...s, journal: journals.find((j) => j.id === s.journalEntryId) || null })),
    ledgerLines: ws.ledgerLines?.map((l) => ({ ...l, amount: Number(l.debit) - Number(l.credit) })),
    outstanding: { ledger: ws.outstanding.ledger.map((l) => ({ ...l, amount: l.amount ?? Number(l.debit) - Number(l.credit) })), statement: ws.outstanding.statement },
  };
}

router.get("/bank-rec/:id", requireModule("accounting", "view"), wrap(async (req, res) => {
  res.json(R(await recView(req.user.organizationId, String(req.params.id), { userId: req.user.sub })));
}));

router.post("/bank-rec", requireModule("accounting", "create"), wrap(async (req, res) => {
  const b = req.body || {};
  const rec = await createRec(req.user.organizationId, req.user, {
    accountId: String(b.accountId || ""),
    branchId: b.branchId ? String(b.branchId) : null,
    statementDay: dayParam(b.statementDate),
    closingBalance: riyalsIn(b.closingBalance, { field: "closingBalance", negative: true }),
    openingBalance: riyalsIn(b.openingBalance, { field: "openingBalance", negative: true, required: false }),
    startDay: b.startDate ? dayParam(b.startDate) : null,
    note: b.note ? String(b.note).slice(0, 500) : null,
  });
  res.status(201).json(R(rec));
}));

router.patch("/bank-rec/:id", requireModule("accounting", "create"), wrap(async (req, res) => {
  const b = req.body || {};
  const body = { version: b.version };
  if (b.statementDate !== undefined) body.statementDate = dayParam(b.statementDate);
  if (b.startDate !== undefined) body.startDate = dayParam(b.startDate);
  if (b.closingBalance !== undefined) body.closingBalance = riyalsIn(b.closingBalance, { field: "closingBalance", negative: true });
  if (b.openingBalance !== undefined) body.openingBalance = riyalsIn(b.openingBalance, { field: "openingBalance", negative: true });
  if (b.note !== undefined) body.note = b.note;
  res.json(R(await updateRec(req.user.organizationId, req.user, String(req.params.id), body)));
}));

router.delete("/bank-rec/:id", requireModule("accounting", "create"), wrap(async (req, res) => {
  res.json(await deleteRec(req.user.organizationId, req.user, String(req.params.id), req.body?.version ?? req.query.version));
}));

router.post("/bank-rec/:id/finalise", requireModule("accounting", "edit"), wrap(async (req, res) => {
  res.json(R(await finaliseRec(req.user.organizationId, req.user, String(req.params.id), req.body?.version)));
}));

router.post("/bank-rec/:id/reopen", requireModule("accounting", "view"), wrap(async (req, res) => {
  res.json(R(await reopenRec(req.user.organizationId, req.user, String(req.params.id), { version: req.body?.version, reason: req.body?.reason })));
}));

router.post("/bank-rec/:id/auto-match", requireModule("accounting", "create"), wrap(async (req, res) => {
  const rec = await loadRec(prisma, req.user.organizationId, String(req.params.id));
  if (rec.status !== "DRAFT") throw fail(409, "BANKREC_NOT_DRAFT", "التسوية مُعتمدة؛ لا تُعدّل", "The reconciliation is finalised and cannot be changed");
  res.json(await autoMatch(req.user.organizationId, req.user, rec));
}));

router.post("/bank-rec/matches", requireModule("accounting", "create"), wrap(async (req, res) => {
  const b = req.body || {};
  const orgId = req.user.organizationId;
  await checkAccount(prisma, orgId, String(b.accountId || ""), b.branchId ? String(b.branchId) : null);
  const out = await createMatch(orgId, req.user, { accountId: String(b.accountId), branchId: b.branchId ? String(b.branchId) : null, statementLineIds: b.statementLineIds, journalLineIds: b.journalLineIds });
  await writeAudit({ userId: req.user.sub, action: "BANKREC_MATCH", entityType: "BankMatch", entityId: out.id, branchId: b.branchId || null, summary: `${out.statementLines} statement line(s) matched to ${out.ledgerLines} ledger line(s): ${fmt(out.amount)}` });
  res.status(201).json(R(out));
}));

router.delete("/bank-rec/matches/:id", requireModule("accounting", "create"), wrap(async (req, res) => {
  res.json(await deleteMatch(req.user.organizationId, req.user, String(req.params.id)));
}));

router.get("/bank-rec-lines", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const where = { organizationId: orgId, accountId: String(req.query.accountId || ""), branchId: req.query.branchId ? String(req.query.branchId) : null };
  const rows = await prisma.bankStatementLine.findMany({ where, orderBy: [{ lineDate: "desc" }, { createdAt: "desc" }], take: 1000 });
  res.json(R({ rows }));
}));

function linesIn(list) {
  if (!Array.isArray(list) || !list.length) throw fail(400, "BANKREC_LINES_REQUIRED", "أدخل سطراً واحداً على الأقل", "Enter at least one line");
  if (list.length > 500) throw fail(400, "BANKREC_FILE_TOO_LONG", "الملف طويل جداً (5000 سطر كحد أقصى)", "The file is too long (at most 5,000 lines)");
  return list.map((l, i) => {
    let amount;
    if (l?.amount != null && String(l.amount).trim() !== "") amount = riyalsIn(l.amount, { field: `lines[${i}].amount`, negative: true });
    else amount = (riyalsIn(l?.moneyIn, { field: `lines[${i}].moneyIn`, required: false }) || 0) - (riyalsIn(l?.moneyOut, { field: `lines[${i}].moneyOut`, required: false }) || 0);
    if (!amount) throw fail(400, "AMOUNT_INVALID", "المبلغ غير صالح (رقمان عشريان كحد أقصى)", "Invalid amount (at most 2 decimals)", { field: `lines[${i}].amount` });
    const description = String(l?.description || "").trim();
    if (!description) throw fail(400, "BANKREC_DESCRIPTION_REQUIRED", "اكتب بيان السطر", "Enter the line description", { line: i + 1 });
    return { row: i + 1, day: dayParam(l?.date), description: description.slice(0, 300), reference: l?.reference ? String(l.reference).trim().slice(0, 120) : null, amount };
  });
}

router.post("/bank-rec-lines", requireModule("accounting", "create"), wrap(async (req, res) => {
  const b = req.body || {};
  const out = await addStatementLines(req.user.organizationId, req.user, { accountId: String(b.accountId || ""), branchId: b.branchId ? String(b.branchId) : null, lines: linesIn(b.lines), source: "MANUAL" });
  res.status(201).json(out);
}));

router.post("/bank-rec-lines/import", requireModule("accounting", "create"), singleFile, wrap(async (req, res) => {
  const accountId = String(req.query.accountId || req.body?.accountId || "");
  const branchId = req.query.branchId || req.body?.branchId ? String(req.query.branchId || req.body.branchId) : null;
  await checkAccount(prisma, req.user.organizationId, accountId, branchId);
  const parsed = parseStatementFile(req.file?.buffer);
  if (parsed.errors.length) throw fail(400, "BANKREC_FILE_ROWS", "بعض الأسطر غير صالحة (تاريخ أو مبلغ)؛ صحّح الملف ثم أعد الاستيراد", "Some rows are not valid (date or amount); correct the file and import again", { rows: parsed.errors.slice(0, 50) });
  if (!parsed.rows.length) throw fail(400, "BANKREC_FILE_EMPTY", "الملف فارغ", "The file is empty");
  const out = await addStatementLines(req.user.organizationId, req.user, { accountId, branchId, lines: parsed.rows, source: "IMPORT", fileName: String(req.file?.originalname || "").slice(0, 120) });
  res.status(201).json({ ...out, rows: parsed.rows.length });
}));

router.patch("/bank-rec-lines/:id", requireModule("accounting", "create"), wrap(async (req, res) => {
  const b = req.body || {};
  if (b.date !== undefined) b.date = dayParam(b.date);
  res.json(R(await editStatementLine(req.user.organizationId, req.user, String(req.params.id), b)));
}));

router.delete("/bank-rec-lines/:id", requireModule("accounting", "create"), wrap(async (req, res) => {
  res.json(await deleteStatementLine(req.user.organizationId, req.user, String(req.params.id), req.body?.version ?? req.query.version));
}));

router.post("/bank-rec-lines/:id/journal", requireModule("accounting", "create"), wrap(async (req, res) => {
  const b = req.body || {};
  const j = await prepareJournal(req.user.organizationId, req.user, String(req.params.id), {
    type: b.type,
    counterAccountId: b.counterAccountId ? String(b.counterAccountId) : null,
    counterBranchId: b.counterBranchId ? String(b.counterBranchId) : null,
    fee: b.fee ? riyalsIn(b.fee, { field: "fee" }) : 0,
    date: b.date ? dayParam(b.date) : null,
    description: b.description,
  });
  res.status(201).json({ id: j.id, number: j.number, status: j.status, version: j.version });
}));

// ---------------------------------------------------------------- cash counts

async function cashCountRows(orgId, q = {}) {
  const rows = await cashCounts(orgId, { branchId: q.branchId ? String(q.branchId) : null });
  const branches = await prisma.branch.findMany({ where: { organizationId: orgId }, select: { id: true, name: true, nameEn: true } });
  const users = await userMap(rows.map((r) => r.createdByUserId));
  return rows.map((r) => ({ ...r, snapshot: undefined, branch: branches.find((b) => b.id === r.branchId) || null, createdBy: users.get(r.createdByUserId) || null }));
}

router.get("/cash-counts", requireModule("accounting", "view"), wrap(async (req, res) => {
  res.json(R({ rows: await cashCountRows(req.user.organizationId, req.query) }));
}));

router.post("/cash-counts", requireModule("accounting", "create"), wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.branchId) throw fail(400, "BANKREC_LOCATION_REQUIRED", "اختر الموقع لحساب النقد", "Choose the location for the cash account");
  const row = await createCashCount(req.user.organizationId, req.user, { branchId: String(b.branchId), day: dayParam(b.date, qatarDayKey()), counted: riyalsIn(b.counted, { field: "counted" }), note: b.note ? String(b.note).slice(0, 500) : null });
  res.status(201).json(R(row));
}));

// ---------------------------------------------------------------- fixed assets

async function assetRows(orgId) {
  const assets = await loadAssets(prisma, orgId);
  const branches = await prisma.branch.findMany({ where: { organizationId: orgId }, select: { id: true, name: true, nameEn: true } });
  const accounts = await prisma.account.findMany({ where: { organizationId: orgId }, select: { id: true, code: true, name: true, nameEn: true } });
  const acc = (id) => accounts.find((a) => a.id === id) || null;
  return assets.map((a) => ({
    id: a.id, version: a.version, number: a.number, name: a.name, nameEn: a.nameEn || a.name, category: a.category, branchId: a.branchId,
    branchName: branches.find((b) => b.id === a.branchId) || null, cost: a.cost, salvage: a.salvage, acquisitionDate: a.acquisitionDate,
    acquisitionDay: qatarDayKey(a.acquisitionDate), usefulLifeMonths: a.usefulLifeMonths, method: a.method, startMonth: a.startMonth,
    openingAccumulated: a.openingAccumulated, assetAccount: acc(a.assetAccountId), accumAccount: acc(a.accumAccountId), expenseAccount: acc(a.expenseAccountId),
    fundingAccount: acc(a.fundingAccountId), status: a.status, acquisition: a.acquisition, disposal: a.disposal, disposalDate: a.disposalDate,
    disposalProceeds: a.disposalProceeds, accumulated: a.accumulated, bookValue: a.bookValue, monthsPosted: a.depreciation.length, note: a.note,
    lastMonth: a.depreciation.length ? a.depreciation.map((r) => `${r.year}-${String(r.month).padStart(2, "0")}`).sort().pop() : null,
  }));
}

async function assetDetail(orgId, id) {
  const [a] = await loadAssets(prisma, orgId, { id });
  if (!a) throw fail(404, "ASSET_NOT_FOUND", "الأصل غير موجود", "Fixed asset not found");
  const row = (await assetRows(orgId)).find((x) => x.id === id);
  return { ...row, schedule: schedule(a, a.posted) };
}

router.get("/fixed-assets", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  await ensureChart(prisma, orgId);
  const rows = await assetRows(orgId);
  const month = ymOfDate(new Date());
  const due = await depreciationDue(prisma, orgId, Math.floor(ymIndex(month) / 12), (ymIndex(month) % 12) + 1);
  res.json(R({ rows, categories: ASSET_CATEGORIES, currentMonth: month, dueThisMonth: due.length, totals: { cost: rows.reduce((s, r) => s + r.cost, 0), accumulated: rows.reduce((s, r) => s + (r.status === "DISPOSED" ? 0 : r.accumulated), 0), bookValue: rows.reduce((s, r) => s + r.bookValue, 0) } }));
}));

router.get("/fixed-assets/depreciation/due", requireModule("accounting", "view"), wrap(async (req, res) => {
  const ym = String(req.query.month || ymOfDate(new Date()));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw fail(400, "DEPRECIATION_MONTH_INVALID", "اختر الشهر (YYYY-MM)", "Choose the month (YYYY-MM)");
  const idx = ymIndex(ym);
  res.json(R({ month: ym, rows: await depreciationDue(prisma, req.user.organizationId, Math.floor(idx / 12), (idx % 12) + 1) }));
}));

router.post("/fixed-assets/depreciation/run", requireModule("accounting", "edit"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const out = await runDepreciation(orgId, req.user, String(req.body?.month || ""));
  await writeAudit({ userId: req.user.sub, action: "DEPRECIATION_RUN", entityType: "Organization", entityId: orgId, summary: `Depreciation ${out.month}: ${out.posted.length} month(s) posted (${out.journals.join(", ") || "none"}), ${out.blocked.length} blocked by closed periods, ${out.already} already posted`, meta: { month: out.month, posted: out.posted, blocked: out.blocked } });
  res.json(R(out));
}));

router.get("/fixed-assets/:id", requireModule("accounting", "view"), wrap(async (req, res) => {
  res.json(R(await assetDetail(req.user.organizationId, String(req.params.id))));
}));

async function assetAccounts(orgId, b, category) {
  const accounts = await prisma.account.findMany({ where: { organizationId: orgId } });
  const key = (k) => accounts.find((a) => a.systemKey === k);
  const pick = (id, fallback) => (id ? accounts.find((a) => a.id === String(id)) : fallback);
  const asset = pick(b.assetAccountId, key(category === "VEHICLE" ? "VEHICLES" : "FIXED_ASSETS"));
  const accum = pick(b.accumAccountId, key("ACCUM_DEPRECIATION"));
  const expense = pick(b.expenseAccountId, key("DEPRECIATION"));
  const ok = (a, test) => a && !a.isGroup && a.active && test(a);
  if (!ok(asset, (a) => a.type === "ASSET" && !a.isControl && a.normalBalance === "DEBIT")) throw fail(400, "ASSET_ACCOUNT_INVALID", "حساب الأصل غير صالح (حساب أصول غير رقابي)", "Invalid asset account (a non-control asset account)");
  if (!ok(accum, (a) => a.type === "ASSET" && a.normalBalance === "CREDIT")) throw fail(400, "ASSET_ACCUM_INVALID", "حساب مجمع الإهلاك غير صالح (حساب أصول دائن الطبيعة)", "Invalid accumulated depreciation account (a credit-balance asset account)");
  if (!ok(expense, (a) => a.type === "EXPENSE")) throw fail(400, "ASSET_EXPENSE_INVALID", "حساب مصروف الإهلاك غير صالح", "Invalid depreciation expense account");
  return { accounts, asset, accum, expense };
}

function fundingOk(a) {
  return a && !a.isGroup && a.active && (!a.isControl || a.systemKey === "CASH") && !["INCOME", "EXPENSE"].includes(a.type);
}

router.post("/fixed-assets", requireModule("accounting", "create"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const b = req.body || {};
  await ensureChart(prisma, orgId);
  const name = String(b.name || "").trim();
  if (!name) throw fail(400, "ASSET_NAME_REQUIRED", "اكتب اسم الأصل بالعربية", "Enter the asset name in Arabic");
  const category = String(b.category || "EQUIPMENT").toUpperCase();
  if (!ASSET_CATEGORIES.includes(category)) throw fail(400, "ASSET_CATEGORY_INVALID", "فئة الأصل غير صالحة", "Invalid asset category");
  const cost = riyalsIn(b.cost, { field: "cost" });
  if (cost <= 0) throw fail(400, "AMOUNT_INVALID", "المبلغ غير صالح (رقمان عشريان كحد أقصى)", "Invalid amount (at most 2 decimals)", { field: "cost" });
  const salvage = riyalsIn(b.salvage, { field: "salvage", required: false }) || 0;
  const openingAccumulated = riyalsIn(b.openingAccumulated, { field: "openingAccumulated", required: false }) || 0;
  const life = Number(b.usefulLifeMonths);
  if (!Number.isInteger(life) || life < 1 || life > 600) throw fail(400, "ASSET_LIFE_INVALID", "العمر الإنتاجي بالأشهر بين 1 و600", "Useful life in months, between 1 and 600");
  if (salvage + openingAccumulated > cost) throw fail(400, "ASSET_AMOUNTS_INVALID", "قيمة الخردة والإهلاك السابق أكبر من التكلفة", "Salvage value and earlier depreciation are more than the cost");
  const acqDay = dayParam(b.acquisitionDate);
  const acquisitionDate = journalDate(acqDay);
  const startMonth = b.startMonth ? String(b.startMonth) : acqDay.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth) || ymIndex(startMonth) < ymIndex(acqDay.slice(0, 7))) throw fail(400, "ASSET_START_INVALID", "شهر بداية الإهلاك يجب ألا يسبق شهر الشراء", "The first depreciation month cannot be before the acquisition month");
  if (ymIndex(startMonth) - ymIndex(acqDay.slice(0, 7)) >= life) throw fail(400, "ASSET_START_INVALID", "شهر بداية الإهلاك يجب ألا يسبق شهر الشراء", "The first depreciation month cannot be before the acquisition month");
  const branchId = b.branchId ? String(b.branchId) : null;
  if (branchId) await branchName(orgId, branchId);
  const { accounts, asset, accum, expense } = await assetAccounts(orgId, b, category);
  const funding = accounts.find((a) => a.id === String(b.fundingAccountId || ""));
  if (!fundingOk(funding) || funding.id === asset.id) throw fail(400, "ASSET_FUNDING_INVALID", "اختر الحساب الذي دُفع منه (بنك، نقد، ذمم دائنة أخرى، حقوق ملكية الأرصدة الافتتاحية)", "Choose the account it was paid from (bank, cash, other payables, opening balance equity)");
  const fundingBranchId = funding.systemKey === "CASH" ? String(b.fundingBranchId || branchId || "") : null;
  if (funding.systemKey === "CASH" && !fundingBranchId) throw fail(400, "BANKREC_LOCATION_REQUIRED", "اختر الموقع لحساب النقد", "Choose the location for the cash account");
  const nameEn = String(b.nameEn || "").trim() || null;
  const lines = [{ accountId: asset.id, debit: fmt(cost), branchId, memo: name }];
  if (openingAccumulated) lines.push({ accountId: accum.id, credit: fmt(openingAccumulated), branchId, memo: "Depreciation before the system" });
  if (cost - openingAccumulated > 0) lines.push({ accountId: funding.id, credit: fmt(cost - openingAccumulated), branchId: fundingBranchId });
  const postingDay = b.postingDate ? dayParam(b.postingDate) : acqDay;
  const j = await createDraft(orgId, req.user, {
    date: postingDay,
    description: `شراء أصل ثابت: ${name}`,
    descriptionEn: `Fixed asset acquired: ${nameEn || name}`,
    lines,
    kind: "MANUAL",
    submit: true,
    canControl: true,
  });
  const row = await prisma.fixedAsset.create({
    data: {
      organizationId: orgId, name: name.slice(0, 200), nameEn: nameEn ? nameEn.slice(0, 200) : null, category, branchId, cost, salvage, acquisitionDate,
      usefulLifeMonths: life, startMonth, openingAccumulated, assetAccountId: asset.id, accumAccountId: accum.id, expenseAccountId: expense.id,
      fundingAccountId: funding.id, supplierId: b.supplierId ? String(b.supplierId) : null, acquisitionJournalId: j.id, note: b.note ? String(b.note).slice(0, 500) : null, createdByUserId: req.user.sub,
    },
  });
  await writeAudit({ userId: req.user.sub, action: "ASSET_CREATE", entityType: "FixedAsset", entityId: row.id, branchId, summary: `${row.number} ${nameEn || name}: cost ${fmt(cost)}, ${life} months; acquisition ${j.number} for approval`, meta: { journalId: j.id } });
  res.status(201).json(R({ ...row, acquisition: { id: j.id, number: j.number, status: j.status } }));
}));

router.patch("/fixed-assets/:id", requireModule("accounting", "create"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const b = req.body || {};
  const [a] = await loadAssets(prisma, orgId, { id: String(req.params.id) });
  if (!a) throw fail(404, "ASSET_NOT_FOUND", "الأصل غير موجود", "Fixed asset not found");
  if (b.version == null) throw fail(428, "VERSION_REQUIRED", "أعد تحميل الصفحة وحاول مرة أخرى (رقم النسخة مطلوب)", "Reload and try again (the record version is required)");
  if (Number(b.version) !== a.version) throw fail(409, "STALE_EDIT", "تم تعديل هذا السجل من قِبل شخص آخر. أعد التحميل وحاول مرة أخرى.", "This record was changed by someone else. Reload and try again.", { currentVersion: a.version });
  if (a.status === "DISPOSED") throw fail(409, "ASSET_DISPOSED", "الأصل مُستبعد", "The asset has been disposed of");
  const data = {};
  if (b.name !== undefined) {
    const name = String(b.name || "").trim();
    if (!name) throw fail(400, "ASSET_NAME_REQUIRED", "اكتب اسم الأصل بالعربية", "Enter the asset name in Arabic");
    data.name = name.slice(0, 200);
  }
  if (b.nameEn !== undefined) data.nameEn = String(b.nameEn || "").trim().slice(0, 200) || null;
  if (b.category !== undefined) {
    const c = String(b.category).toUpperCase();
    if (!ASSET_CATEGORIES.includes(c)) throw fail(400, "ASSET_CATEGORY_INVALID", "فئة الأصل غير صالحة", "Invalid asset category");
    data.category = c;
  }
  if (b.branchId !== undefined) {
    if (b.branchId) await branchName(orgId, b.branchId);
    data.branchId = b.branchId ? String(b.branchId) : null;
  }
  if (b.note !== undefined) data.note = String(b.note || "").slice(0, 500) || null;
  // Life and salvage change the months not posted yet (the remaining amount over the remaining months).
  if (b.usefulLifeMonths !== undefined) {
    const life = Number(b.usefulLifeMonths);
    const used = ymIndex(a.startMonth) - ymIndex(ymOfDate(a.acquisitionDate)) + a.depreciation.length;
    if (!Number.isInteger(life) || life < 1 || life > 600 || life <= used) throw fail(400, "ASSET_LIFE_INVALID", "العمر الإنتاجي بالأشهر بين 1 و600", "Useful life in months, between 1 and 600");
    data.usefulLifeMonths = life;
  }
  if (b.salvage !== undefined) {
    const s = riyalsIn(b.salvage, { field: "salvage" });
    if (s + a.accumulated > a.cost) throw fail(400, "ASSET_AMOUNTS_INVALID", "قيمة الخردة والإهلاك السابق أكبر من التكلفة", "Salvage value and earlier depreciation are more than the cost");
    data.salvage = s;
  }
  const row = await prisma.fixedAsset.update({ where: { id: a.id }, data });
  await writeAudit({ userId: req.user.sub, action: "ASSET_EDIT", entityType: "FixedAsset", entityId: a.id, branchId: row.branchId, summary: `${a.number} edited`, meta: { changes: data } });
  res.json(R(row));
}));

router.delete("/fixed-assets/:id", requireModule("accounting", "create"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const [a] = await loadAssets(prisma, orgId, { id: String(req.params.id) });
  if (!a) throw fail(404, "ASSET_NOT_FOUND", "الأصل غير موجود", "Fixed asset not found");
  const version = req.body?.version ?? req.query.version;
  if (version == null || version === "") throw fail(428, "VERSION_REQUIRED", "أعد تحميل الصفحة وحاول مرة أخرى (رقم النسخة مطلوب)", "Reload and try again (the record version is required)");
  if (Number(version) !== a.version) throw fail(409, "STALE_EDIT", "تم تعديل هذا السجل من قِبل شخص آخر. أعد التحميل وحاول مرة أخرى.", "This record was changed by someone else. Reload and try again.", { currentVersion: a.version });
  if (a.acquisition && !["DRAFT", "REJECTED"].includes(a.acquisition.status)) throw fail(409, "ASSET_NOT_DELETABLE", "يُحذف الأصل فقط إذا كان قيد شرائه مسودة أو مرفوضاً؛ الأصل المرحّل يُستبعد", "An asset can be deleted only while its acquisition journal is a draft or rejected; a posted asset is disposed of");
  if (a.acquisition) await deleteDraft(orgId, req.user, a.acquisition.id, { version: a.acquisition.version });
  await prisma.fixedAsset.delete({ where: { id: a.id } });
  await writeAudit({ userId: req.user.sub, action: "ASSET_DELETE", entityType: "FixedAsset", entityId: a.id, branchId: a.branchId, summary: `${a.number} ${a.nameEn || a.name} deleted` });
  res.json({ ok: true });
}));

router.post("/fixed-assets/:id/dispose", requireModule("accounting", "create"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const b = req.body || {};
  const [a] = await loadAssets(prisma, orgId, { id: String(req.params.id) });
  if (!a) throw fail(404, "ASSET_NOT_FOUND", "الأصل غير موجود", "Fixed asset not found");
  if (b.version == null) throw fail(428, "VERSION_REQUIRED", "أعد تحميل الصفحة وحاول مرة أخرى (رقم النسخة مطلوب)", "Reload and try again (the record version is required)");
  if (Number(b.version) !== a.version) throw fail(409, "STALE_EDIT", "تم تعديل هذا السجل من قِبل شخص آخر. أعد التحميل وحاول مرة أخرى.", "This record was changed by someone else. Reload and try again.", { currentVersion: a.version });
  if (a.status !== "ACTIVE") throw fail(409, "ASSET_NOT_ACTIVE", "الأصل ليس نشطاً (قيد الشراء غير مرحّل أو الأصل مُستبعد)", "The asset is not active (acquisition not posted, or already disposed of)");
  const dayStr = dayParam(b.date, qatarDayKey());
  const disposalIdx = ymIndex(dayStr.slice(0, 7));
  if (disposalIdx < ymIndex(ymOfDate(a.acquisitionDate))) throw fail(400, "ASSET_DISPOSAL_DATE", "تاريخ الاستبعاد قبل تاريخ الشراء", "The disposal date is before the acquisition date");
  const missing = missingMonths(a, disposalIdx);
  if (missing.length) throw fail(409, "ASSET_DEPRECIATION_MISSING", "رحّل إهلاك الأشهر السابقة للاستبعاد أولاً", "Post the depreciation of the months before the disposal first", { months: missing.slice(0, 24) });
  const proceeds = riyalsIn(b.proceeds, { field: "proceeds", required: false }) || 0;
  const accounts = await prisma.account.findMany({ where: { organizationId: orgId } });
  let money = null;
  let moneyBranch = null;
  if (proceeds) {
    money = (await reconcilableAccounts(prisma, orgId)).find((x) => x.id === String(b.accountId || ""));
    if (!money) throw fail(400, "BANKREC_ACCOUNT_INVALID", "اختر حساب بنك أو نقد أو تسوية", "Choose a bank, cash or clearing account");
    if (money.systemKey === "CASH") {
      moneyBranch = String(b.branchId || a.branchId || "");
      if (!moneyBranch) throw fail(400, "BANKREC_LOCATION_REQUIRED", "اختر الموقع لحساب النقد", "Choose the location for the cash account");
    }
  }
  const gainKey = accounts.find((x) => x.systemKey === "ASSET_DISPOSAL");
  const nbv = a.cost - a.accumulated;
  const gain = proceeds - nbv;
  const lines = [];
  if (a.accumulated) lines.push({ accountId: a.accumAccountId, debit: fmt(a.accumulated), branchId: a.branchId, memo: a.number });
  if (proceeds) lines.push({ accountId: money.id, debit: fmt(proceeds), branchId: moneyBranch, memo: a.number });
  lines.push({ accountId: a.assetAccountId, credit: fmt(a.cost), branchId: a.branchId, memo: a.number });
  if (gain > 0) lines.push({ accountId: gainKey.id, credit: fmt(gain), branchId: a.branchId, memo: "Gain on disposal" });
  if (gain < 0) lines.push({ accountId: gainKey.id, debit: fmt(-gain), branchId: a.branchId, memo: "Loss on disposal" });
  const j = await createDraft(orgId, req.user, {
    date: dayStr,
    description: `استبعاد أصل ثابت ${a.number}: ${a.name}`,
    descriptionEn: `Fixed asset disposed of ${a.number}: ${a.nameEn || a.name}`,
    lines,
    kind: "MANUAL",
    submit: true,
    canControl: true,
  });
  const row = await prisma.fixedAsset.update({ where: { id: a.id }, data: { disposalDate: journalDate(dayStr), disposalProceeds: proceeds, disposalAccountId: money?.id || null, disposalJournalId: j.id } });
  await writeAudit({ userId: req.user.sub, action: "ASSET_DISPOSE", entityType: "FixedAsset", entityId: a.id, branchId: a.branchId, summary: `${a.number} disposal ${dayStr}: proceeds ${fmt(proceeds)}, book value ${fmt(nbv)}, ${gain >= 0 ? "gain" : "loss"} ${fmt(Math.abs(gain))}; ${j.number} for approval`, meta: { journalId: j.id, proceeds, nbv, gain } });
  res.status(201).json(R({ ...row, disposal: { id: j.id, number: j.number, status: j.status }, gain }));
}));

router.post("/fixed-assets/:id/cancel-disposal", requireModule("accounting", "create"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const [a] = await loadAssets(prisma, orgId, { id: String(req.params.id) });
  if (!a) throw fail(404, "ASSET_NOT_FOUND", "الأصل غير موجود", "Fixed asset not found");
  if (!a.disposal || !["DRAFT", "REJECTED"].includes(a.disposal.status)) throw fail(409, "ASSET_DISPOSAL_NOT_CANCELLABLE", "يُلغى الاستبعاد فقط إذا كان قيده مسودة أو مرفوضاً", "A disposal can be cancelled only while its journal is a draft or rejected");
  await deleteDraft(orgId, req.user, a.disposal.id, { version: a.disposal.version });
  await prisma.fixedAsset.update({ where: { id: a.id }, data: { disposalDate: null, disposalProceeds: null, disposalAccountId: null, disposalJournalId: null } });
  await writeAudit({ userId: req.user.sub, action: "ASSET_DISPOSAL_CANCEL", entityType: "FixedAsset", entityId: a.id, branchId: a.branchId, summary: `${a.number} disposal cancelled` });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- audit log

const AUDIT_PREFIXES = ["JOURNAL_", "ACCOUNT_", "PERIOD_", "YEAR_", "OPENING_", "LEDGER_", "BANKREC_", "CASHCOUNT_", "ASSET_", "DEPRECIATION_", "ACCOUNTING_"];

async function auditRows(orgId, q) {
  const limit = Math.min(Math.max(Number(q.limit) || 200, 1), 5000);
  const offset = Math.max(Number(q.offset) || 0, 0);
  const and = [{ user: { organizationId: orgId } }, { OR: AUDIT_PREFIXES.map((p) => ({ action: { startsWith: p } })) }];
  const pw = { organizationId: orgId };
  if (q.userId) {
    and.push({ userId: String(q.userId) });
    pw.userId = String(q.userId);
  }
  if (q.action) and.push({ action: String(q.action) });
  if (q.from || q.to) {
    const from = q.from ? new Date(Date.parse(`${dayParam(q.from)}T00:00:00Z`) - 3 * 3600000) : new Date(0);
    const to = q.to ? new Date(Date.parse(`${dayParam(q.to)}T00:00:00Z`) + 21 * 3600000) : new Date(8.64e15);
    and.push({ createdAt: { gte: from, lt: to } });
    pw.createdAt = { gte: from, lt: to };
  }
  let journal = null;
  if (q.journal) {
    const text = String(q.journal).trim();
    journal = await prisma.journalEntry.findFirst({ where: { organizationId: orgId, OR: [{ number: { equals: text, mode: "insensitive" } }, { id: text }] }, select: { id: true, number: true } });
    and.push(journal ? { OR: [{ entityId: journal.id }, { summary: { contains: journal.number } }] } : { id: "-" });
    pw.journalEntryId = journal ? journal.id : "-";
  }
  const [actions, count, postings, postingCount] = await Promise.all([
    prisma.auditLog.findMany({ where: { AND: and }, orderBy: { createdAt: "desc" }, skip: offset, take: limit, select: { id: true, action: true, entityType: true, entityId: true, summary: true, createdAt: true, userId: true, branchId: true } }),
    prisma.auditLog.count({ where: { AND: and } }),
    q.action ? [] : prisma.postingAudit.findMany({ where: pw, orderBy: { createdAt: "desc" }, skip: offset, take: Math.min(limit, 500) }),
    q.action ? 0 : prisma.postingAudit.count({ where: pw }),
  ]);
  const users = await userMap([...actions.map((a) => a.userId), ...postings.map((p) => p.userId)]);
  return {
    journal,
    count,
    postingCount,
    actions: actions.map((a) => ({ ...a, user: users.get(a.userId) || null })),
    postings: postings.map((p) => ({ ...p, user: users.get(p.userId) || null })),
  };
}

router.get("/audit-log", requireModule("accounting", "view"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const out = await auditRows(orgId, req.query);
  const users = await prisma.user.findMany({ where: { organizationId: orgId }, select: { id: true, name: true, nameEn: true }, orderBy: { name: "asc" } });
  const actionList = await prisma.auditLog.findMany({ where: { user: { organizationId: orgId }, OR: AUDIT_PREFIXES.map((p) => ({ action: { startsWith: p } })) }, distinct: ["action"], select: { action: true }, orderBy: { action: "asc" } });
  res.json(R({ ...out, postings: out.postings.map((p) => ({ ...p, totalDebit: fmt(p.totalDebit), totalCredit: fmt(p.totalCredit) })), users: users.map((u) => ({ ...u, nameEn: u.nameEn || u.name })), actionList: actionList.map((a) => a.action) }));
}));

// ---------------------------------------------------------------- exports

const EXPORTS = Object.keys(LOADERS);

router.get("/export/:report", requireModule("accounting", "export"), wrap(async (req, res) => {
  const orgId = req.user.organizationId;
  const report = String(req.params.report);
  if (!EXPORTS.includes(report)) throw fail(404, "REPORT_NOT_FOUND", "التقرير غير موجود", "Report not found");
  const lang = String(req.query.lang || "en").toLowerCase() === "ar" ? "ar" : "en";
  const format = ["xlsx", "csv", "pdf"].includes(String(req.query.format)) ? String(req.query.format) : "xlsx";
  const b = req.query.branchId ? await branchName(orgId, req.query.branchId) : null;
  const data = await LOADERS[report](orgId, req.query);
  const ctx = { branchName: b ? (lang === "ar" ? b.name : b.nameEn || b.name) : null, today: qatarDayKey(), filters: ["userId", "action", "from", "to", "journal"].filter((k) => req.query[k]).map((k) => `${k}: ${req.query[k]}`).join(" · ") };
  const table = buildTable(report, data, lang, ctx);
  const file = await writeTable(table, format, lang, format === "pdf" ? await pdfCompany(orgId) : null);
  const params = Object.fromEntries(Object.entries(req.query).filter(([k]) => !["format", "lang"].includes(k)).map(([k, v]) => [k, String(v).slice(0, 100)]));
  await writeAudit({ userId: req.user.sub, action: "ACCOUNTING_EXPORT", entityType: "AccountingReport", entityId: report, branchId: req.query.branchId ? String(req.query.branchId) : null, summary: `${table.title} exported (${format.toUpperCase()}, ${lang.toUpperCase()}, ${table.rows.length} rows)`, meta: { report, format, lang, params, rows: table.rows.length } });
  const name = `${report}-${qatarDayKey()}-${lang}.${file.ext}`;
  res.setHeader("Content-Type", file.mime);
  res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
  res.send(file.buffer);
}));

export default router;
