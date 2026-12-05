import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { fmt } from "../lib/money.js";
import { writeAudit } from "../lib/auditLog.js";
import { qatarDayStart } from "../lib/qatarTime.js";
import { authMiddleware, hasModule, requireModule } from "../middleware/auth.js";

const router = Router();
router.use(authMiddleware);
router.use(requireModule("settings", "view"));

/**
 * fix-ux: action groups for the audit filter. An action belongs to the first group whose prefix
 * (ends with "_") or exact name matches. The screen shows a bilingual label per key.
 */
export const AUDIT_CATEGORIES = [
  { key: "till", match: ["TILL_", "CASH_SESSION_", "CASHCOUNT_", "HELD_CART_"] },
  { key: "accounting", match: ["JOURNAL_", "ACCOUNT_", "PERIOD_", "YEAR_", "OPENING_", "LEDGER_", "BANKREC_", "ASSET_", "DEPRECIATION_", "ACCOUNTING_", "EXPENSE_", "SUPPLIER_PAYMENT", "SUPPLIER_PREPAYMENT", "CUSTOMER_AR_PAYMENT", "FREIGHT_BILL"] },
  { key: "sales", match: ["SALE_", "REFUND_", "ONLINE_REFUND", "ORDER_STATUS", "SALES_ORDER_", "B2B_", "COUPON_", "PROMOTION_", "PAYMENT_", "CUSTOMER_", "RELOCATION_", "BOOKING_", "GROOMING_"] },
  { key: "stock", match: ["STOCK_", "INVENTORY_", "PURCHASE_", "VAN_RETURN_", "DAMAGED_STOCK_", "LOW_STOCK_", "PRODUCT_", "CATALOG_", "CATEGORY_", "SUBCATEGORY_"] },
  { key: "users", match: ["USER_", "STAFF_", "PERMISSIONS_"] },
  { key: "settings", match: ["ORG_SETTINGS_", "COMPANY_", "RECEIPT_", "BRANCH_", "DELIVERY_", "PET_TYPE_", "VEHICLE_", "AUDIT_EXPORT"] },
];
const CATEGORY_KEYS = AUDIT_CATEGORIES.map((c) => c.key);
/** Journal postings (PostingAudit rows) appear in the list as this action, in the Accounting group. */
export const POSTING_ACTION = "GL_POSTING";

const matchWhere = (m) => (m.endsWith("_") ? { action: { startsWith: m } } : { action: m });

export function auditCategoryOf(action) {
  const a = String(action || "");
  if (a === POSTING_ACTION) return "accounting";
  for (const c of AUDIT_CATEGORIES) {
    if (c.match.some((m) => (m.endsWith("_") ? a.startsWith(m) : a === m))) return c.key;
  }
  return "other";
}

function categoryWhere(key) {
  const c = AUDIT_CATEGORIES.find((x) => x.key === key);
  if (c) return { OR: c.match.map(matchWhere) };
  // "other": in none of the groups
  return { NOT: { OR: AUDIT_CATEGORIES.flatMap((x) => x.match.map(matchWhere)) } };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 3600 * 1000;
const BAD_DATE = { error: "تاريخ غير صالح", errorAr: "تاريخ غير صالح", errorEn: "Invalid date", code: "BAD_DATE" };
const BAD_CURSOR = { error: "رابط الصفحة التالية غير صالح", errorAr: "رابط الصفحة التالية غير صالح", errorEn: "Invalid page cursor", code: "BAD_CURSOR" };

/** Cursor = base64url of "ISO date|id" of the last row shown (newest first). */
function encodeCursor(date, id) {
  return Buffer.from(`${new Date(date).toISOString()}|${id}`).toString("base64url");
}
function decodeCursor(raw) {
  try {
    const [iso, id] = Buffer.from(String(raw), "base64url").toString("utf8").split("|");
    const date = new Date(iso);
    if (!id || Number.isNaN(date.getTime())) return null;
    return { date, id };
  } catch {
    return null;
  }
}

/**
 * Reads the filters: from / to (Qatar days, inclusive), userId, action, category, location
 * (a location id, or "none" = organisation-wide rows), legacy branchId (that location plus
 * organisation-wide rows), entityType, q (record id, reference or details), cursor, limit.
 */
function readFilters(query, maxLimit = 200) {
  const s = (k, max = 120) => (query?.[k] != null ? String(query[k]).trim().slice(0, max) : "");
  const rawDay = (k) => (query?.[k] != null ? String(query[k]).trim() : "");
  const category = s("category", 20);
  const f = {
    from: rawDay("from"),
    to: rawDay("to"),
    userId: s("userId", 60),
    action: s("action", 80).toUpperCase(),
    category: CATEGORY_KEYS.includes(category) || category === "other" ? category : "",
    location: s("location", 60),
    branchId: s("branchId", 60),
    entityType: s("entityType", 80),
    q: s("q", 120),
    limit: Math.min(maxLimit, Math.max(1, parseInt(String(query?.limit || "50"), 10) || 50)),
    cursor: null,
  };
  // A real calendar day "YYYY-MM-DD" (2026-02-30 is refused, not rolled over).
  const realDay = (d) => {
    const t = DAY_RE.test(d) ? Date.parse(`${d}T00:00:00Z`) : NaN;
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
  };
  if ((f.from && !realDay(f.from)) || (f.to && !realDay(f.to))) return { error: BAD_DATE };
  if (query?.cursor) {
    f.cursor = decodeCursor(query.cursor);
    if (!f.cursor) return { error: BAD_CURSOR };
  }
  return { f };
}

const dateParts = (f) => [
  ...(f.from ? [{ createdAt: { gte: qatarDayStart(f.from) } }] : []),
  ...(f.to ? [{ createdAt: { lt: new Date(qatarDayStart(f.to).getTime() + DAY_MS) } }] : []),
];
const cursorPart = (f) => (f.cursor ? [{ OR: [{ createdAt: { lt: f.cursor.date } }, { createdAt: f.cursor.date, id: { lt: f.cursor.id } }] }] : []);

/** Prisma where for the AuditLog rows of this organisation the caller may see, with the filters (null = none). */
function auditWhere(req, f) {
  const orgId = req.user.organizationId;
  // Scope to this org via user (preferred) or branch — avoid cross-org bleed.
  const and = [{ OR: [{ user: { organizationId: orgId } }, { AND: [{ userId: null }, { branch: { organizationId: orgId } }] }] }];
  if (req.user.role !== "ADMIN") {
    if (!req.user.branchId) return null;
    and.push({ branchId: req.user.branchId });
  }
  if (f.location === "none") and.push({ branchId: null });
  else if (f.location) and.push({ branchId: f.location });
  // Legacy ?branchId=: the owner looking at one location also sees organisation-wide rows.
  else if (f.branchId) and.push({ OR: [{ branchId: f.branchId }, { branchId: null }] });
  and.push(...dateParts(f));
  if (f.userId) and.push({ userId: f.userId });
  if (f.action) and.push({ action: f.action });
  if (f.category) and.push(categoryWhere(f.category));
  if (f.entityType) and.push({ entityType: f.entityType });
  if (f.q) {
    and.push({
      OR: [
        { entityId: { contains: f.q, mode: "insensitive" } },
        { summary: { contains: f.q, mode: "insensitive" } },
        { meta: { contains: f.q, mode: "insensitive" } },
        { action: { contains: f.q.replace(/\s+/g, "_"), mode: "insensitive" } },
      ],
    });
  }
  and.push(...cursorPart(f));
  return { AND: and };
}

/** Journal postings join the list for the Accounting group or the GL_POSTING action (accounting viewers only). */
async function postingWhere(req, f) {
  const wanted = f.action === POSTING_ACTION || (!f.action && f.category === "accounting");
  if (!wanted || f.location || f.branchId || (f.entityType && f.entityType !== "JournalEntry")) return null;
  if (!(await hasModule(req, "accounting", "view"))) return null;
  const and = [{ organizationId: req.user.organizationId }, ...dateParts(f)];
  if (f.userId) and.push({ userId: f.userId });
  if (f.q) {
    and.push({
      OR: [
        { journalEntryId: f.q },
        { number: { contains: f.q, mode: "insensitive" } },
        { sourceId: { contains: f.q, mode: "insensitive" } },
        { sourceType: { contains: f.q, mode: "insensitive" } },
        { event: { contains: f.q, mode: "insensitive" } },
      ],
    });
  }
  and.push(...cursorPart(f));
  return { AND: and };
}

/**
 * fix-wo: the value of a stock write-off is in its audit details; staff without Costs → view get the
 * row without the unit cost and value.
 */
const COST_META_ACTIONS = new Set(["STOCK_WRITE_OFF"]);
async function costSafeRows(req, rows) {
  if (!rows.some((r) => COST_META_ACTIONS.has(r.action) && r.meta) || (await hasModule(req, "costs", "view"))) return rows;
  return rows.map((r) => {
    if (!COST_META_ACTIONS.has(r.action) || !r.meta) return r;
    try {
      const { unitCost: _c, value: _v, ...rest } = JSON.parse(r.meta);
      return { ...r, meta: JSON.stringify(rest) };
    } catch {
      return { ...r, meta: null };
    }
  });
}

const userSel = { select: { id: true, name: true, nameEn: true, email: true, removedAt: true } };
const branchSel = { select: { id: true, name: true, nameEn: true } };

/** One page (keyset, newest first) of audit rows, merged with journal postings when asked. */
async function auditPage(req, f) {
  const where = auditWhere(req, f);
  const pw = await postingWhere(req, f);
  const take = f.limit + 1;
  const onlyPostings = f.action === POSTING_ACTION;
  const [logs, posts] = await Promise.all([
    where && !onlyPostings
      ? prisma.auditLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take, include: { user: userSel, branch: branchSel } })
      : [],
    pw ? prisma.postingAudit.findMany({ where: pw, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take }) : [],
  ]);
  let postRows = [];
  if (posts.length) {
    const ids = [...new Set(posts.map((p) => p.userId).filter(Boolean))];
    const users = new Map((await prisma.user.findMany({ where: { id: { in: ids }, organizationId: req.user.organizationId }, ...userSel })).map((u) => [u.id, u]));
    postRows = posts.map((p) => ({
      id: p.id,
      createdAt: p.createdAt,
      action: POSTING_ACTION,
      entityType: "JournalEntry",
      entityId: p.journalEntryId,
      branchId: null,
      branch: null,
      userId: p.userId,
      user: users.get(p.userId) || null,
      summary: `${p.number || ""} · ${p.kind}${p.sourceType ? ` · ${p.sourceType}` : ""}${p.event ? ` ${p.event}` : ""}${p.sourceId ? ` (${p.sourceId})` : ""} · Dr ${fmt(p.totalDebit)} / Cr ${fmt(p.totalCredit)} · ${p.lineCount} lines`,
      meta: null,
    }));
  }
  const merged = [...logs, ...postRows].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const rows = (await costSafeRows(req, merged.slice(0, f.limit))).map((r) => ({ ...r, category: auditCategoryOf(r.action) }));
  const last = rows[rows.length - 1];
  return { rows, nextCursor: merged.length > f.limit && last ? encodeCursor(last.createdAt, last.id) : null };
}

/** Legacy list (array, newest first): ?branchId=&limit=&action= — the new filters work here too. */
router.get("/", async (req, res) => {
  const { f, error } = readFilters({ limit: "100", ...req.query }, 500);
  if (error) return res.status(400).json(error);
  const where = auditWhere(req, f);
  if (!where) return res.json([]);
  const rows = await prisma.auditLog.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: f.limit,
    include: { user: { select: { id: true, name: true, email: true } }, branch: { select: { id: true, name: true } } },
  });
  res.json(await costSafeRows(req, rows));
});

/** fix-ux: filtered, keyset-paged list: { rows, nextCursor }. */
router.get("/page", async (req, res) => {
  const { f, error } = readFilters(req.query);
  if (error) return res.status(400).json(error);
  res.json(await auditPage(req, f));
});

/** fix-ux: what the filter dropdowns offer: actions present, record types, people, locations, groups. */
router.get("/facets", async (req, res) => {
  const orgId = req.user.organizationId;
  const where = auditWhere(req, {}) || { id: "-" };
  const [actions, types, users, branches, postings] = await Promise.all([
    prisma.auditLog.findMany({ where, distinct: ["action"], select: { action: true }, orderBy: { action: "asc" } }),
    prisma.auditLog.findMany({ where: { AND: [where, { entityType: { not: null } }] }, distinct: ["entityType"], select: { entityType: true }, orderBy: { entityType: "asc" } }),
    prisma.user.findMany({ where: { organizationId: orgId }, select: { id: true, name: true, nameEn: true, removedAt: true, active: true }, orderBy: { name: "asc" } }),
    prisma.branch.findMany({ where: { organizationId: orgId }, select: { id: true, name: true, nameEn: true, isActive: true }, orderBy: [{ isMain: "desc" }, { name: "asc" }] }),
    hasModule(req, "accounting", "view").then((ok) => (ok ? prisma.postingAudit.count({ where: { organizationId: orgId } }) : 0)),
  ]);
  const actionList = actions.map((a) => a.action);
  if (postings) actionList.push(POSTING_ACTION);
  const entityTypes = types.map((t) => t.entityType);
  if (postings && !entityTypes.includes("JournalEntry")) entityTypes.push("JournalEntry");
  res.json({
    actions: actionList.sort().map((action) => ({ action, category: auditCategoryOf(action) })),
    categories: [...CATEGORY_KEYS, "other"],
    entityTypes: entityTypes.sort(),
    users,
    branches,
  });
});

/** fix-ux: CSV of the filtered list (at most 10 000 rows), itself audited as AUDIT_EXPORT. */
router.get("/export", async (req, res) => {
  const { f, error } = readFilters({ ...req.query, cursor: undefined, limit: "200" });
  if (error) return res.status(400).json(error);
  const lang = String(req.query.lang || "en") === "ar" ? "ar" : "en";
  const MAX = 10000;
  const all = [];
  for (;;) {
    const page = await auditPage(req, f);
    all.push(...page.rows);
    if (!page.nextCursor || all.length >= MAX) break;
    f.cursor = decodeCursor(page.nextCursor);
  }
  const rows = all.slice(0, MAX);
  const doha = (d) => new Date(new Date(d).getTime() + 3 * 3600000).toISOString().slice(0, 19).replace("T", " ");
  const head = lang === "ar"
    ? ["التاريخ والوقت (الدوحة)", "الإجراء", "المجموعة", "المستخدم", "الموقع", "نوع السجل", "رقم السجل", "التفاصيل"]
    : ["Date / time (Doha)", "Action", "Group", "User", "Location", "Record type", "Record id", "Details"];
  const name = (o) => (o ? (lang === "en" ? o.nameEn || o.name : o.name) || "" : "");
  // A cell that starts like a formula is prefixed so a spreadsheet shows it as text.
  const cell = (v) => {
    let s = v == null ? "" : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [head, ...rows.map((r) => [doha(r.createdAt), r.action, r.category, name(r.user) || r.user?.email || "", name(r.branch), r.entityType || "", r.entityId || "", r.summary || ""])];
  const csv = "﻿" + lines.map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n";
  const params = Object.fromEntries(["from", "to", "userId", "action", "category", "location", "entityType", "q"].filter((k) => req.query[k]).map((k) => [k, String(req.query[k]).slice(0, 100)]));
  await writeAudit({ userId: req.user.sub, action: "AUDIT_EXPORT", entityType: "AuditLog", branchId: req.user.branchId || null, summary: `Audit log exported (CSV, ${lang.toUpperCase()}, ${rows.length} rows)`, meta: { params, rows: rows.length } });
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="audit-log-${doha(new Date()).slice(0, 10)}-${lang}.csv"`);
  res.send(csv);
});

export default router;
