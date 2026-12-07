/**
 * fix-sh: Sales history (docs/testing/sales-history.md). One SQL query lists till, van and website
 * sales with what the owner asks for on every row: customer and phone, location, number of lines,
 * total, paid, payment status (Paid / Partial / Due, or Deleted / Cancelled), what is still due
 * ("sell due", 0 when nothing is owed), returns (none / partly / fully returned) and the cashier.
 * Search, status / date / location filters and paging are done in the database, so the list stays
 * fast with thousands of sales. The export uses the same query without paging.
 *
 * Money rules (whole dirhams, NFR-03):
 *  - paid = paid at the till (Sale.amountPaid) + due payments received on this sale later
 *    (customer-account PAYMENT entries that name the sale and were not rejected);
 *  - due  = Sale.amountDue − those payments, never below 0.
 */
import { prisma } from "./prisma.js";
import { Prisma } from "./prisma-client-bundle.js";
import { money } from "./money.js";
import { ts } from "./analytics.js";
import { qatarDayStart } from "./qatarTime.js";

export const HISTORY_STATUSES = ["PAID", "PARTIAL", "DUE", "DELETED", "CANCELLED", "RETURNED"];
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const PAGE_MAX = 100;
export const EXPORT_MAX = 20000;

/** A plain day is a whole Qatar day; anything else is taken as an instant. Invalid → null. */
function parseBound(raw, end = false) {
  const s = raw != null ? String(raw).trim() : "";
  if (!s) return null;
  if (DAY_RE.test(s)) {
    const start = qatarDayStart(s);
    return end ? new Date(start.getTime() + DAY_MS) : start;
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return end ? new Date(d.getTime() + 1) : d;
}

/** Filters from the query string. Staff tied to one location only see that location. */
export function historyFilters(req) {
  const q = req.query || {};
  let branchId = q.branchId ? String(q.branchId) : "";
  if (req.user.role !== "ADMIN" && req.user.branchId) branchId = req.user.branchId;
  const status = String(q.status || "").toUpperCase();
  return {
    orgId: req.user.organizationId,
    branchId,
    from: parseBound(q.from),
    to: parseBound(q.to, true),
    q: String(q.q || "").trim().slice(0, 80),
    status: HISTORY_STATUSES.includes(status) ? status : "",
  };
}

/** Per-sale figures (alias h): collected, paid, due, status, return state. */
const FIGURES = Prisma.sql`
  SELECT s.id, s."createdAt", s.total, s."amountPaid", s."amountDue", s."voidedAt",
    COALESCE(col.amt, 0)::bigint AS collected,
    COALESCE(it.lines, 0)::int AS lines,
    COALESCE(it.qty, 0)::bigint AS "soldQty",
    COALESCE(ret.qty, 0)::bigint AS "returnedQty",
    COALESCE(ret.cnt, 0)::int AS "returnCount",
    COALESCE(ret.amt, 0)::bigint AS "returnedAmount",
    (s."amountPaid" + COALESCE(col.amt, 0))::bigint AS paid,
    GREATEST(s."amountDue" - COALESCE(col.amt, 0), 0)::bigint AS due,
    CASE
      WHEN s."voidedAt" IS NOT NULL THEN 'DELETED'
      WHEN s."invoiceStatus" = 'CANCELLED' OR s."webStatus" = 'CANCELLED' THEN 'CANCELLED'
      WHEN GREATEST(s."amountDue" - COALESCE(col.amt, 0), 0) = 0 THEN 'PAID'
      WHEN s."amountPaid" + COALESCE(col.amt, 0) > 0 THEN 'PARTIAL'
      ELSE 'DUE'
    END AS status,
    CASE
      WHEN COALESCE(ret.cnt, 0) = 0 THEN 'NONE'
      WHEN COALESCE(it.qty, 0) > 0 AND COALESCE(ret.qty, 0) >= COALESCE(it.qty, 0) THEN 'FULL'
      ELSE 'PARTIAL'
    END AS "returnState"
  FROM "Sale" s
  JOIN "Branch" b ON b.id = s."branchId"
  LEFT JOIN "Customer" c ON c.id = s."customerId"
  LEFT JOIN LATERAL (
    SELECT SUM(-l.amount) AS amt FROM "CustomerAccountLedger" l
    WHERE l."saleId" = s.id AND l."entryType" = 'PAYMENT' AND l."confirmStatus" <> 'REJECTED'
  ) col ON true
  LEFT JOIN LATERAL (
    SELECT COUNT(*) AS lines, SUM(si.quantity) FILTER (WHERE NOT si."isFree") AS qty FROM "SaleItem" si WHERE si."saleId" = s.id
  ) it ON true
  LEFT JOIN LATERAL (
    SELECT COUNT(*) AS cnt, SUM(r.total) AS amt,
      (SELECT SUM(ri.quantity) FROM "RefundItem" ri JOIN "Refund" r2 ON r2.id = ri."refundId" WHERE r2."saleId" = s.id AND r2.kind = 'RETURN') AS qty
    FROM "Refund" r WHERE r."saleId" = s.id AND r.kind = 'RETURN'
  ) ret ON true`;

function whereSql(f) {
  const parts = [Prisma.sql`b."organizationId" = ${f.orgId}`];
  if (f.branchId) parts.push(Prisma.sql`s."branchId" = ${f.branchId}`);
  if (f.from) parts.push(Prisma.sql`s."createdAt" >= ${ts(f.from)}`);
  if (f.to) parts.push(Prisma.sql`s."createdAt" < ${ts(f.to)}`);
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const digits = f.q.replace(/\D/g, "");
    const ors = [
      Prisma.sql`s."invoiceNumber" ILIKE ${like}`,
      Prisma.sql`s.reference ILIKE ${like}`,
      Prisma.sql`s.id = ${f.q}`,
      Prisma.sql`c.name ILIKE ${like}`,
      Prisma.sql`c.phone ILIKE ${like}`,
    ];
    // A phone typed with spaces, + or dashes still finds the customer.
    if (digits.length >= 3) ors.push(Prisma.sql`regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g') LIKE ${`%${digits}%`}`);
    parts.push(Prisma.sql`(${Prisma.join(ors, " OR ")})`);
  }
  return Prisma.join(parts, " AND ");
}

function statusSql(status) {
  if (!status) return Prisma.empty;
  if (status === "RETURNED") return Prisma.sql`WHERE h."returnState" <> 'NONE'`;
  return Prisma.sql`WHERE h.status = ${status}`;
}

/** Ids + figures for one page (or the whole set for an export), newest first. */
async function figureRows(f, { limit, offset }) {
  return prisma.$queryRaw`
    SELECT h.*, COUNT(*) OVER () AS "totalRows",
      SUM(h.total) OVER () AS "sumTotal", SUM(h.paid) OVER () AS "sumPaid", SUM(h.due) OVER () AS "sumDue"
    FROM (${FIGURES} WHERE ${whereSql(f)}) h
    ${statusSql(f.status)}
    ORDER BY h."createdAt" DESC, h.id DESC
    LIMIT ${limit} OFFSET ${offset}`;
}

const ROW_SELECT = {
  id: true,
  invoiceNumber: true,
  reference: true,
  createdAt: true,
  orderChannel: true,
  paymentMethod: true,
  webStatus: true,
  invoiceStatus: true,
  version: true,
  revision: true,
  voidedAt: true,
  voidReason: true,
  customer: { select: { id: true, name: true, phone: true } },
  branch: { select: { id: true, name: true, nameEn: true } },
  user: { select: { id: true, name: true, nameEn: true } },
};

function rowView(fig, sale) {
  return {
    id: fig.id,
    invoiceNumber: sale?.invoiceNumber || null,
    reference: sale?.reference || null,
    createdAt: fig.createdAt,
    orderChannel: sale?.orderChannel || null,
    paymentMethod: sale?.paymentMethod || null,
    customer: sale?.customer ? { id: sale.customer.id, name: sale.customer.name, phone: sale.customer.phone || null } : null,
    walkIn: !sale?.customer,
    branch: sale?.branch || null,
    cashier: sale?.user || null,
    lines: Number(fig.lines),
    total: money(Number(fig.total)),
    paid: money(Number(fig.paid)),
    due: money(Number(fig.due)),
    status: fig.status,
    returnState: fig.returnState,
    returnedAmount: money(Number(fig.returnedAmount)),
    edited: Number(sale?.revision || 0) > 0,
    voidedAt: sale?.voidedAt || null,
    version: sale?.version ?? null,
  };
}

/** One page of the history: { rows, total, page, pageSize, totals }. */
export async function historyPage(f, { page = 1, pageSize = 25 } = {}) {
  const size = Math.min(PAGE_MAX, Math.max(1, Number(pageSize) || 25));
  const p = Math.max(1, Number(page) || 1);
  const figs = await figureRows(f, { limit: size, offset: (p - 1) * size });
  const ids = figs.map((r) => r.id);
  const sales = ids.length ? await prisma.sale.findMany({ where: { id: { in: ids } }, select: ROW_SELECT }) : [];
  const byId = new Map(sales.map((s) => [s.id, s]));
  let total = figs.length ? Number(figs[0].totalRows) : 0;
  let sums = figs[0] || null;
  if (!figs.length && p > 1) {
    // Past the last page: still report how many rows match.
    const all = await figureRows(f, { limit: 1, offset: 0 });
    total = all.length ? Number(all[0].totalRows) : 0;
    sums = all[0] || null;
  }
  return {
    rows: figs.map((fig) => rowView(fig, byId.get(fig.id))),
    total,
    page: p,
    pageSize: size,
    totals: {
      total: money(Number(sums?.sumTotal || 0)),
      paid: money(Number(sums?.sumPaid || 0)),
      due: money(Number(sums?.sumDue || 0)),
    },
  };
}

/** Every matching row (export), capped. */
export async function historyAll(f) {
  const figs = await figureRows(f, { limit: EXPORT_MAX, offset: 0 });
  const out = [];
  for (let i = 0; i < figs.length; i += 1000) {
    const chunk = figs.slice(i, i + 1000);
    const sales = await prisma.sale.findMany({ where: { id: { in: chunk.map((r) => r.id) } }, select: ROW_SELECT });
    const byId = new Map(sales.map((s) => [s.id, s]));
    for (const fig of chunk) out.push(rowView(fig, byId.get(fig.id)));
  }
  return out;
}

/** Figures of one sale (same rules as the list). */
export async function saleFigures(db, saleId) {
  const rows = await db.$queryRaw`SELECT h.* FROM (${FIGURES} WHERE s.id = ${saleId}) h`;
  const r = rows[0];
  if (!r) return null;
  return {
    collected: Number(r.collected),
    paid: Number(r.paid),
    due: Number(r.due),
    status: r.status,
    returnState: r.returnState,
    returnCount: Number(r.returnCount),
    returnedAmount: Number(r.returnedAmount),
    lines: Number(r.lines),
  };
}

/** Labels used by the export, both languages. */
export const STATUS_LABELS = {
  PAID: { en: "Paid", ar: "مدفوعة" },
  PARTIAL: { en: "Partial", ar: "مدفوعة جزئياً" },
  DUE: { en: "Due", ar: "مستحقة" },
  DELETED: { en: "Deleted", ar: "محذوفة" },
  CANCELLED: { en: "Cancelled", ar: "ملغاة" },
};
export const RETURN_LABELS = {
  PARTIAL: { en: "Partly returned", ar: "مرتجعة جزئياً" },
  FULL: { en: "Returned", ar: "مرتجعة" },
};

export const EXPORT_HEAD = {
  en: ["Invoice no", "Date / time", "Customer", "Contact", "Location", "Items", "Total", "Paid", "Payment status", "Sell due", "Cashier"],
  ar: ["رقم الفاتورة", "التاريخ / الوقت", "العميل", "التواصل", "الموقع", "عدد الأصناف", "الإجمالي", "المدفوع", "حالة الدفع", "المتبقي", "الكاشير"],
};

/** Export rows (arrays in EXPORT_HEAD order). Money as numbers (riyals). */
export function exportRows(rows, lang = "en") {
  const ar = lang === "ar";
  const when = (d) => new Date(new Date(d).getTime() + 3 * 3600000).toISOString().slice(0, 16).replace("T", " ");
  return rows.map((r) => {
    const status = [STATUS_LABELS[r.status]?.[ar ? "ar" : "en"] || r.status];
    if (r.returnState !== "NONE" && r.status !== "DELETED") status.push(RETURN_LABELS[r.returnState][ar ? "ar" : "en"]);
    const person = r.cashier ? (ar ? r.cashier.name : r.cashier.nameEn || r.cashier.name) : "";
    const place = r.branch ? (ar ? r.branch.name : r.branch.nameEn || r.branch.name) : "";
    return [
      r.invoiceNumber || r.reference || r.id,
      when(r.createdAt),
      r.customer ? r.customer.name : ar ? "زبون عابر" : "Walk-in",
      r.customer?.phone || "—",
      place,
      r.lines,
      Number(r.total),
      Number(r.paid),
      status.join(" · "),
      Number(r.due),
      person,
    ];
  });
}
