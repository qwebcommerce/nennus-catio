/**
 * fix-ux: deleting a staff account.
 *
 * A user with no history at all (never sold, moved stock, posted, approved, signed an audit row…)
 * is really deleted. Anyone with history is "removed" instead: the row stays so past records keep
 * their author's name, but the account is archived for good — inactive, every session revoked,
 * password cleared, email freed (rewritten to a tombstone so it can be reused), hidden from the
 * Users list by default and not counted towards MAX_ACTIVE_USERS.
 *
 * History is found from the database itself: every column that points at a user (foreign keys and
 * the plain `…UserId` / `…ById` columns of the accounting tables), so new tables are covered.
 */

/** Rows that belong to the person only and go with a real delete (never "history"). */
const PERSONAL_TABLES = new Set(["NotificationRead"]);

/** Readable names for the history summary in the confirmation dialog. */
const TABLE_LABELS = {
  Sale: ["مبيعات", "Sales"],
  Refund: ["مرتجعات", "Refunds"],
  AuditLog: ["سجل التدقيق", "Audit log entries"],
  StockMovement: ["حركات المخزون", "Stock movements"],
  JournalEntry: ["قيود محاسبية", "Journal entries"],
  PostingAudit: ["سجل الترحيل", "Posting log entries"],
  CashSession: ["جلسات الصندوق", "Till sessions"],
  Purchase: ["مشتريات", "Purchases"],
  PurchaseOrder: ["أوامر شراء", "Purchase orders"],
  SalesOrder: ["أوامر بيع", "Sales orders"],
  SalesOrderPayment: ["دفعات أوامر البيع", "Sales order payments"],
  DispatchJob: ["مهام التوصيل", "Delivery jobs"],
  DispatchEvent: ["أحداث التوصيل", "Delivery events"],
  StockTransfer: ["تحويلات المخزون", "Stock transfers"],
  VanReturn: ["مرتجعات الفان", "Van returns"],
  Expense: ["مصروفات", "Expenses"],
  Employee: ["ملف موظف", "Employee record"],
  HeldCart: ["سلال معلّقة", "Parked carts"],
  Appointment: ["حجوزات", "Bookings"],
};

let columnCache = null;

/** [{ table, column }] of every column that stores a user id (cached per process). */
export async function userReferenceColumns(db) {
  if (columnCache) return columnCache;
  const fk = await db.$queryRaw`
    SELECT c.conrelid::regclass::text AS "table", a.attname::text AS "column"
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.contype = 'f' AND c.confrelid = '"User"'::regclass`;
  const plain = await db.$queryRaw`
    SELECT table_name::text AS "table", column_name::text AS "column"
    FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name <> 'User'
      AND (column_name ~* '(userid|byid)$' OR (table_name = 'Organization' AND column_name = 'onboardingReviewedBy'))
      AND data_type = 'text'`;
  const seen = new Set();
  const out = [];
  for (const r of [...fk, ...plain]) {
    const table = String(r.table).replace(/^"|"$/g, "");
    const key = `${table}.${r.column}`;
    if (seen.has(key) || table === "User") continue;
    seen.add(key);
    out.push({ table, column: String(r.column) });
  }
  out.sort((a, b) => (a.table + a.column).localeCompare(b.table + b.column));
  columnCache = out;
  return out;
}

const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;

/** Linked rows per table (a row that names the person in two columns counts once). */
export async function userHistory(db, userId) {
  const cols = await userReferenceColumns(db);
  const byTable = new Map();
  for (const { table, column } of cols) byTable.set(table, [...(byTable.get(table) || []), column]);
  const items = [];
  let personal = 0;
  for (const [table, columns] of byTable) {
    const where = columns.map((c) => `${ident(c)} = $1`).join(" OR ");
    const rows = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${ident(table)} WHERE ${where}`, userId);
    const count = Number(rows?.[0]?.n || 0);
    if (!count) continue;
    if (PERSONAL_TABLES.has(table)) {
      personal += count;
      continue;
    }
    const [labelAr, labelEn] = TABLE_LABELS[table] || [table, table.replace(/([a-z])([A-Z])/g, "$1 $2")];
    items.push({ table, count, labelAr, labelEn });
  }
  items.sort((a, b) => b.count - a.count || a.table.localeCompare(b.table));
  return { total: items.reduce((s, i) => s + i.count, 0), personal, items };
}

/**
 * Open work that removing the person would orphan: a till they still have open, delivery jobs
 * assigned to them and not finished, driver-change requests still waiting for a decision.
 */
export async function userOpenWork(db, userId) {
  const [tills, jobs, requests] = await Promise.all([
    db.cashSession.count({ where: { openedByUserId: userId, closedAt: null } }),
    db.dispatchJob.count({ where: { driverUserId: userId, status: { in: ["ASSIGNED", "ACCEPTED"] } } }),
    db.driverChangeRequest.count({ where: { requestedByUserId: userId, status: "PENDING" } }),
  ]);
  const out = [];
  if (tills) out.push({ code: "OPEN_TILL", count: tills, ar: `جلسة صندوق مفتوحة (${tills}) — أغلقها أولاً`, en: `${tills} open till session(s) — close it first` });
  if (jobs) out.push({ code: "OPEN_DELIVERIES", count: jobs, ar: `مهام توصيل مسندة غير منتهية (${jobs}) — أعد إسنادها لسائق آخر أولاً`, en: `${jobs} delivery job(s) still assigned — reassign them to another driver first` });
  if (requests) out.push({ code: "PENDING_REQUESTS", count: requests, ar: `طلبات تغيير سائق بانتظار القرار (${requests}) — قرّر فيها أولاً`, en: `${requests} driver change request(s) awaiting a decision — decide them first` });
  return out;
}

/** The email a removed account gets: unique, never deliverable, frees the real address. */
export function tombstoneEmail(userId) {
  return `removed+${userId}@removed.invalid`;
}
