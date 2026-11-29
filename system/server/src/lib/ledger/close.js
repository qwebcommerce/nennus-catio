/**
 * fix-gl: month-end and year-end close.
 *  - Month close (accounting → refund, "close periods"): first posts anything missing, then the
 *    checklist must be clear — no unposted source records dated in the month, no failed posts, no
 *    draft or submitted manual journals dated in the month; a non-zero suspense balance must be
 *    acknowledged. CLOSED: nothing posts into it (database trigger); late automatic events go to
 *    the first open period (lib/ledger/periods.js).
 *  - Reopen a month: top admin only, audited. A LOCKED month (closed year) reopens with its year.
 *  - Year close (accounting → refund): January–November closed, December open and its checklist
 *    clear; posts the closing entry on 31 December (every income and expense account to retained
 *    earnings), then locks the twelve months. Reopen a year (top admin): December reopens, the
 *    closing entry is reversed on 31 December, the other months go back to CLOSED.
 */
import { prisma } from "../prisma.js";
import { fail } from "../bizError.js";
import { writeAudit } from "../auditLog.js";
import { lockLedger, postJournals, reverseJournal } from "./engine.js";
import { ensurePeriod, monthBounds, periodKey } from "./periods.js";
import { systemAccounts } from "./chart.js";
import { pendingCounts, postPending, valuationDifferences } from "./runner.js";
import { depreciationDue } from "./assets.js";

const TX = { maxWait: 20000, timeout: 120000 };

async function suspenseBalance(db, orgId, before) {
  const rows = await db.$queryRaw`
    SELECT (COALESCE(SUM(l.debit), 0) - COALESCE(SUM(l.credit), 0))::bigint AS bal
    FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId" JOIN "Account" a ON a.id = l."accountId"
    WHERE l."organizationId" = ${orgId} AND a."systemKey" = 'SUSPENSE' AND j.status = 'POSTED' AND j."entryDate" < ${before}`;
  return Number(rows[0]?.bal || 0);
}

/** Checklist of a month: { items: [{ key, ok, count|amount, blocking }], ok }. */
export async function monthChecklist(orgId, period, db = prisma) {
  const range = { from: period.startsAt, to: period.endsAt };
  const [pending, errors, drafts, suspense, valuation, depreciation] = await Promise.all([
    pendingCounts(db, orgId, range),
    db.ledgerPostError.count({ where: { organizationId: orgId, resolvedAt: null } }),
    db.journalEntry.findMany({
      where: { organizationId: orgId, status: { in: ["DRAFT", "SUBMITTED"] }, entryDate: { gte: period.startsAt, lt: period.endsAt } },
      select: { id: true, number: true, status: true, description: true },
    }),
    suspenseBalance(db, orgId, period.endsAt),
    valuationDifferences(db, orgId),
    // fix-gl phase 2: fixed assets whose depreciation for the month is not posted yet.
    depreciationDue(db, orgId, period.year, period.month),
  ]);
  const unposted = Object.values(pending).reduce((a, b) => a + b, 0);
  const items = [
    { key: "unposted", ok: unposted === 0, count: unposted, detail: pending, blocking: true },
    { key: "failedPosts", ok: errors === 0, count: errors, blocking: true },
    { key: "unapprovedJournals", ok: drafts.length === 0, count: drafts.length, detail: drafts, blocking: true },
    { key: "suspense", ok: suspense === 0, amount: suspense, blocking: false, acknowledge: suspense !== 0 },
    { key: "stockValuation", ok: valuation.length === 0, amount: valuation.reduce((s, v) => s + v.diff, 0), blocking: false, info: true },
    { key: "depreciation", ok: depreciation.length === 0, count: depreciation.length, detail: depreciation, blocking: true },
  ];
  return { items, ok: items.every((i) => i.ok || !i.blocking) };
}

/** A period by id, or by "YYYY-MM" (created when first needed: the periods screen lists months without rows). */
export async function periodById(orgId, id, db = prisma) {
  const ym = /^(\d{4})-(\d{2})$/.exec(String(id));
  if (ym && Number(ym[2]) >= 1 && Number(ym[2]) <= 12) return ensurePeriod(db, orgId, Number(ym[1]), Number(ym[2]));
  const p = await db.accountingPeriod.findFirst({ where: { id, organizationId: orgId } });
  if (!p) throw fail(404, "PERIOD_NOT_FOUND", "الفترة غير موجودة", "Period not found");
  return p;
}

function assertVersion(row, version) {
  if (version == null || version === "") throw fail(428, "VERSION_REQUIRED", "أعد تحميل الصفحة وحاول مرة أخرى (رقم النسخة مطلوب)", "Reload and try again (the record version is required)");
  if (Number(version) !== row.version) throw fail(409, "STALE_EDIT", "تم تعديل هذا السجل من قِبل شخص آخر. أعد التحميل وحاول مرة أخرى.", "This record was changed by someone else. Reload and try again.", { currentVersion: row.version });
}

export async function closeMonth(orgId, user, id, { version, acknowledgeSuspense = false }) {
  await postPending(orgId, { includeFailed: true });
  const period = await periodById(orgId, id);
  assertVersion(period, version);
  if (period.status !== "OPEN") throw fail(409, "PERIOD_NOT_OPEN", "الفترة ليست مفتوحة", "The period is not open");
  if (period.startsAt > new Date()) throw fail(400, "PERIOD_FUTURE", "لا يمكن إقفال شهر لم يبدأ بعد", "A month that has not started cannot be closed");
  const list = await monthChecklist(orgId, period);
  if (!list.ok) throw fail(409, "PERIOD_CHECKLIST", "قائمة الإقفال غير مكتملة: رحّل القيود الناقصة واعتمد القيود اليدوية أولاً", "The close checklist is not clear: post the missing journals and approve the manual journals first", { checklist: list.items });
  const susp = list.items.find((i) => i.key === "suspense");
  if (susp.amount !== 0 && !acknowledgeSuspense) throw fail(409, "PERIOD_SUSPENSE", "رصيد الحساب المعلّق ليس صفراً؛ أكّد أنك راجعته قبل الإقفال", "The suspense account is not zero; confirm you reviewed it before closing", { suspense: susp.amount });
  return prisma.$transaction(async (tx) => {
    await lockLedger(tx, orgId);
    const moved = await tx.accountingPeriod.updateMany({ where: { id: period.id, version: period.version, status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date(), closedByUserId: user.sub } });
    if (!moved.count) throw fail(409, "STALE_EDIT", "تم تعديل هذا السجل من قِبل شخص آخر. أعد التحميل وحاول مرة أخرى.", "This record was changed by someone else. Reload and try again.");
    await writeAudit({ userId: user.sub, action: "PERIOD_CLOSE", entityType: "AccountingPeriod", entityId: period.id, summary: `Period ${periodKey(period.year, period.month)} closed`, meta: { suspense: susp.amount } }, tx);
    return tx.accountingPeriod.findUnique({ where: { id: period.id } });
  }, TX);
}

export async function reopenMonth(orgId, user, id, { version, reason }) {
  if (user.role !== "ADMIN") throw fail(403, "PERIOD_REOPEN_ADMIN", "إعادة فتح فترة مقفلة للمشرف الأعلى فقط", "Only the top admin can reopen a closed period");
  const why = String(reason || "").trim();
  if (!why) throw fail(400, "PERIOD_REOPEN_REASON", "اكتب سبب إعادة الفتح", "Enter the reason for reopening");
  const period = await periodById(orgId, id);
  assertVersion(period, version);
  if (period.status === "LOCKED") throw fail(409, "PERIOD_LOCKED", "السنة مقفلة؛ أعد فتح السنة أولاً", "The year is closed; reopen the year first");
  if (period.status !== "CLOSED") throw fail(409, "PERIOD_NOT_CLOSED", "الفترة ليست مقفلة", "The period is not closed");
  return prisma.$transaction(async (tx) => {
    await tx.accountingPeriod.update({ where: { id: period.id }, data: { status: "OPEN", reopenedAt: new Date(), reopenedByUserId: user.sub } });
    await writeAudit({ userId: user.sub, action: "PERIOD_REOPEN", entityType: "AccountingPeriod", entityId: period.id, summary: `Period ${periodKey(period.year, period.month)} reopened: ${why}`, meta: { reason: why } }, tx);
    return tx.accountingPeriod.findUnique({ where: { id: period.id } });
  }, TX);
}

/** The twelve periods of a year (created when missing). */
export async function yearPeriods(orgId, year, db = prisma) {
  const out = [];
  for (let m = 1; m <= 12; m += 1) out.push(await ensurePeriod(db, orgId, year, m));
  return out;
}

const closingDate = (year) => new Date(monthBounds(year, 12).endsAt.getTime() - 60000);

/** The twelve months of a year without writing: a month with no row is shown OPEN by its key. */
async function yearView(orgId, year) {
  const rows = await prisma.accountingPeriod.findMany({ where: { organizationId: orgId, year } });
  return Array.from({ length: 12 }, (_, i) => rows.find((r) => r.month === i + 1) || { id: `${year}-${String(i + 1).padStart(2, "0")}`, version: 1, year, month: i + 1, status: "OPEN", ...monthBounds(year, i + 1) });
}

export async function yearChecklist(orgId, year) {
  const periods = await yearView(orgId, year);
  const dec = periods[11];
  const earlierOpen = periods.slice(0, 11).filter((p) => p.status === "OPEN").map((p) => p.month);
  const closing = await prisma.journalEntry.findFirst({ where: { organizationId: orgId, sourceType: "YEAR_CLOSE", sourceId: String(year), status: "POSTED", reversedBy: { is: null } }, select: { id: true, number: true } });
  const decList = dec.status === "OPEN" ? await monthChecklist(orgId, { ...dec, startsAt: periods[0].startsAt }) : { items: [], ok: true };
  const items = [
    { key: "monthsClosed", ok: earlierOpen.length === 0, detail: earlierOpen, blocking: true },
    { key: "decemberOpen", ok: dec.status === "OPEN", blocking: true },
    { key: "notClosedYet", ok: !closing && dec.status !== "LOCKED", blocking: true },
    { key: "yearEnded", ok: dec.endsAt <= new Date(), blocking: true },
    ...decList.items,
  ];
  return { year, periods, items, ok: items.every((i) => i.ok || !i.blocking), closing };
}

export async function closeYear(orgId, user, year) {
  await postPending(orgId, { includeFailed: true });
  await yearPeriods(orgId, year);
  const list = await yearChecklist(orgId, year);
  if (!list.ok) throw fail(409, "YEAR_CHECKLIST", "لا يمكن إقفال السنة: أقفل الأشهر من يناير إلى نوفمبر، واترك ديسمبر مفتوحاً، وأكمل قائمة الإقفال", "The year cannot be closed: close January to November, keep December open and clear the checklist", { checklist: list.items });
  const { startsAt } = monthBounds(year, 1);
  const { endsAt } = monthBounds(year, 12);
  return prisma.$transaction(async (tx) => {
    await lockLedger(tx, orgId);
    const rows = await tx.$queryRaw`
      SELECT l."accountId" AS id, (COALESCE(SUM(l.debit), 0) - COALESCE(SUM(l.credit), 0))::bigint AS bal
      FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId" JOIN "Account" a ON a.id = l."accountId"
      WHERE l."organizationId" = ${orgId} AND j.status = 'POSTED' AND a.type IN ('INCOME', 'EXPENSE')
        AND j."entryDate" >= ${startsAt} AND j."entryDate" < ${endsAt}
      GROUP BY l."accountId" HAVING SUM(l.debit) <> SUM(l.credit)`;
    const accounts = await systemAccounts(tx, orgId);
    let profit = 0;
    const lines = rows.map((r) => {
      const bal = Number(r.bal);
      profit -= bal;
      return { accountId: r.id, debit: bal < 0 ? -bal : 0, credit: bal > 0 ? bal : 0 };
    });
    lines.push({ key: "RETAINED_EARNINGS", debit: profit < 0 ? -profit : 0, credit: profit > 0 ? profit : 0 });
    const previous = await tx.journalEntry.count({ where: { organizationId: orgId, sourceType: "YEAR_CLOSE", sourceId: String(year), kind: "CLOSING" } });
    const [res] = await postJournals(tx, orgId, [{
      sourceType: "YEAR_CLOSE",
      sourceId: String(year),
      event: `CLOSE:${previous + 1}`,
      kind: "CLOSING",
      eventDate: closingDate(year),
      description: `قيد إقفال السنة ${year}: الإيرادات والمصروفات إلى الأرباح المحتجزة`,
      descriptionEn: `Year-end close ${year}: income and expenses to retained earnings`,
      createdByUserId: user.sub,
      approvedByUserId: user.sub,
      approvedAt: new Date(),
      lines: lines.length > 1 ? lines : [],
    }], { userId: user.sub, accounts });
    const now = new Date();
    await tx.accountingPeriod.updateMany({ where: { organizationId: orgId, year }, data: { status: "LOCKED", lockedAt: now } });
    await tx.accountingPeriod.updateMany({ where: { organizationId: orgId, year, month: 12, closedAt: null }, data: { closedAt: now, closedByUserId: user.sub } });
    await writeAudit({ userId: user.sub, action: "YEAR_CLOSE", entityType: "AccountingPeriod", entityId: String(year), summary: `Year ${year} closed; profit ${profit / 100} to retained earnings (${res.number || "no entry"})`, meta: { year, profit, journalId: res.id || null } }, tx);
    return { year, profit, journalId: res.id || null, number: res.number || null };
  }, TX);
}

export async function reopenYear(orgId, user, year, { reason }) {
  if (user.role !== "ADMIN") throw fail(403, "PERIOD_REOPEN_ADMIN", "إعادة فتح فترة مقفلة للمشرف الأعلى فقط", "Only the top admin can reopen a closed period");
  const why = String(reason || "").trim();
  if (!why) throw fail(400, "PERIOD_REOPEN_REASON", "اكتب سبب إعادة الفتح", "Enter the reason for reopening");
  const periods = await yearPeriods(orgId, year);
  if (periods[11].status !== "LOCKED") throw fail(409, "YEAR_NOT_CLOSED", "السنة ليست مقفلة", "The year is not closed");
  return prisma.$transaction(async (tx) => {
    await lockLedger(tx, orgId);
    await tx.accountingPeriod.updateMany({ where: { organizationId: orgId, year }, data: { status: "CLOSED", lockedAt: null } });
    await tx.accountingPeriod.updateMany({ where: { organizationId: orgId, year, month: 12 }, data: { status: "OPEN", reopenedAt: new Date(), reopenedByUserId: user.sub } });
    const closing = await tx.journalEntry.findFirst({ where: { organizationId: orgId, sourceType: "YEAR_CLOSE", sourceId: String(year), kind: "CLOSING", status: "POSTED", reversedBy: { is: null } } });
    let reversal = null;
    if (closing) reversal = await reverseJournal(tx, orgId, closing.id, { date: closingDate(year), userId: user.sub, event: `REOPEN:${closing.id}` });
    await writeAudit({ userId: user.sub, action: "YEAR_REOPEN", entityType: "AccountingPeriod", entityId: String(year), summary: `Year ${year} reopened: ${why}`, meta: { reason: why, reversal: reversal?.id || null } }, tx);
    return { year, reversalId: reversal?.id || null };
  }, TX);
}
