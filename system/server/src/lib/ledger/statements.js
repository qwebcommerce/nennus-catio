/**
 * fix-gl phase 2: financial statements, plain sums over POSTED journal lines (whole dirhams).
 *  - trialBalance: opening (before `from`), movement in [from, to) and closing per account;
 *  - balanceSheet: assets, liabilities and equity at a date, with the profit not yet closed into
 *    retained earnings (earlier years and the current year) so assets = liabilities + equity;
 *  - incomeStatement: a range by report group (optionally by channel, with the previous period);
 *  - accountStatement: one account's lines with a running balance.
 * Period reports use entryDate (the posting date, always inside an open period). The year-end
 * closing entry (kind CLOSING) is left out of period P&L figures, otherwise a closed year shows
 * zero; it is part of the balances at a date. basis = "event" reproduces ledgerPnl (event dates,
 * automatic journals only) for the comparison with Finance.
 */
import { prisma } from "../prisma.js";
import { CHANNELS } from "../financeData.js";
import { qatarDayKey, qatarDayStart } from "../qatarTime.js";

const DAY = 86400000;

/**
 * Sums per account (and per channel when byChannel): Map key -> { dr, cr }.
 * opts: { from, to, branchId, excludeClosing, basis: "posting" | "event", byChannel }
 */
export async function lineSums(db, orgId, { from = null, to = null, branchId = null, excludeClosing = false, basis = "posting", byChannel = false, accountIds = null } = {}) {
  const params = [orgId];
  const p = (v) => {
    params.push(v);
    return `$${params.length}`;
  };
  const date = basis === "event" ? `COALESCE(j."eventDate", j."entryDate")` : `j."entryDate"`;
  const where = [`l."organizationId" = $1`, `j.status = 'POSTED'`];
  if (from) where.push(`${date} >= ${p(from)}`);
  if (to) where.push(`${date} < ${p(to)}`);
  if (branchId) where.push(`l."branchId" = ${p(branchId)}`);
  if (excludeClosing) where.push(`j.kind <> 'CLOSING'`);
  if (basis === "event") {
    where.push(`j."sourceType" IS NOT NULL AND j.kind IN ('AUTO', 'REVERSAL') AND j."sourceType" NOT IN ('INVENTORY_VALUATION', 'YEAR_CLOSE', 'MANUAL', 'OPENING')`);
  }
  if (accountIds) where.push(`l."accountId" = ANY(${p(accountIds)}::text[])`);
  const rows = await db.$queryRawUnsafe(
    `SELECT l."accountId" AS a, ${byChannel ? `l.channel` : `NULL::text`} AS ch, COALESCE(SUM(l.debit), 0)::bigint AS dr, COALESCE(SUM(l.credit), 0)::bigint AS cr
     FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId"
     WHERE ${where.join(" AND ")} GROUP BY 1, 2`,
    ...params,
  );
  const out = new Map();
  for (const r of rows) {
    const k = byChannel ? `${r.a}|${r.ch || ""}` : r.a;
    out.set(k, { dr: Number(r.dr), cr: Number(r.cr) });
  }
  return out;
}

export async function chartOf(db, orgId) {
  return db.account.findMany({ where: { organizationId: orgId }, orderBy: { code: "asc" } });
}

/** [from, to) of inclusive Qatar days "YYYY-MM-DD". */
export function dayRange(fromDay, toDay) {
  return { from: qatarDayStart(fromDay), to: new Date(qatarDayStart(toDay).getTime() + DAY) };
}

export function yearStartOf(day) {
  return qatarDayStart(`${String(day).slice(0, 4)}-01-01`);
}

const side = (net) => ({ debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 });
const sign = (a) => (a.normalBalance === "CREDIT" ? -1 : 1);

/** Trial balance for [from, to] (Qatar days). */
export async function trialBalance(orgId, { fromDay, toDay, branchId = null, includeClosing = false }, db = prisma) {
  const { from, to } = dayRange(fromDay, toDay);
  const [accounts, open, move] = await Promise.all([
    chartOf(db, orgId),
    lineSums(db, orgId, { to: from, branchId }),
    lineSums(db, orgId, { from, to, branchId, excludeClosing: !includeClosing }),
  ]);
  const rows = [];
  const tot = { openingDebit: 0, openingCredit: 0, debit: 0, credit: 0, closingDebit: 0, closingCredit: 0 };
  for (const a of accounts) {
    if (a.isGroup) continue;
    const o = open.get(a.id) || { dr: 0, cr: 0 };
    const m = move.get(a.id) || { dr: 0, cr: 0 };
    if (!o.dr && !o.cr && !m.dr && !m.cr) continue;
    const os = side(o.dr - o.cr);
    const cs = side(o.dr - o.cr + m.dr - m.cr);
    const row = { id: a.id, code: a.code, name: a.name, nameEn: a.nameEn || a.name, type: a.type, openingDebit: os.debit, openingCredit: os.credit, debit: m.dr, credit: m.cr, closingDebit: cs.debit, closingCredit: cs.credit };
    for (const k of Object.keys(tot)) tot[k] += row[k];
    rows.push(row);
  }
  return {
    from: fromDay,
    to: toDay,
    branchId,
    includeClosing,
    rows,
    totals: tot,
    balanced: tot.openingDebit === tot.openingCredit && tot.debit === tot.credit && tot.closingDebit === tot.closingCredit,
  };
}

/** Group tree rows (headings with the sum of their accounts) for one section. */
function sectionRows(accounts, amountOf, types) {
  const byParent = new Map();
  for (const a of accounts) {
    if (!byParent.has(a.parentId)) byParent.set(a.parentId, []);
    byParent.get(a.parentId).push(a);
  }
  const out = [];
  const walk = (a, level) => {
    if (!a.isGroup) {
      const v = amountOf(a);
      if (v.some((x) => x !== 0)) out.push({ id: a.id, code: a.code, name: a.name, nameEn: a.nameEn || a.name, level, isGroup: false, amounts: v });
      return v;
    }
    const at = out.length;
    out.push(null);
    let sums = null;
    for (const c of byParent.get(a.id) || []) {
      const v = walk(c, level + 1);
      sums = sums ? sums.map((x, i) => x + v[i]) : [...v];
    }
    sums = sums || amountOf({ ...a, isGroup: true }).map(() => 0);
    if (sums.some((x) => x !== 0) || out.length > at + 1) out[at] = { id: a.id, code: a.code, name: a.name, nameEn: a.nameEn || a.name, level, isGroup: true, amounts: sums };
    else out.splice(at, 1);
    return sums;
  };
  const roots = accounts.filter((a) => types.includes(a.type) && (!a.parentId || !accounts.some((p) => p.id === a.parentId)));
  const totals = [];
  for (const r of roots) {
    const v = walk(r, 0);
    v.forEach((x, i) => (totals[i] = (totals[i] || 0) + x));
  }
  return { rows: out.filter(Boolean), totals };
}

/** Balance sheet at one or more dates (Qatar days, inclusive). */
export async function balanceSheet(orgId, { days, branchId = null }, db = prisma) {
  const accounts = await chartOf(db, orgId);
  const cols = [];
  for (const day of days) {
    const end = new Date(qatarDayStart(day).getTime() + DAY);
    const ys = yearStartOf(day);
    const [all, before] = await Promise.all([lineSums(db, orgId, { to: end, branchId }), lineSums(db, orgId, { to: ys, branchId })]);
    let prior = 0;
    let current = 0;
    for (const a of accounts) {
      if (a.isGroup || !["INCOME", "EXPENSE"].includes(a.type)) continue;
      const t = all.get(a.id) || { dr: 0, cr: 0 };
      const b = before.get(a.id) || { dr: 0, cr: 0 };
      prior += b.cr - b.dr;
      current += t.cr - t.dr - (b.cr - b.dr);
    }
    cols.push({ day, all, prior, current });
  }
  const amount = (sgn) => (a) => cols.map((c) => {
    const s = c.all.get(a.id) || { dr: 0, cr: 0 };
    return sgn * (s.dr - s.cr);
  });
  const assets = sectionRows(accounts, amount(1), ["ASSET"]);
  const liabilities = sectionRows(accounts, amount(-1), ["LIABILITY"]);
  const equity = sectionRows(accounts, amount(-1), ["EQUITY"]);
  const prior = cols.map((c) => c.prior);
  const current = cols.map((c) => c.current);
  const n = cols.length;
  const z = (arr) => Array.from({ length: n }, (_, i) => arr[i] || 0);
  const equityTotal = z(equity.totals).map((v, i) => v + prior[i] + current[i]);
  const le = z(liabilities.totals).map((v, i) => v + equityTotal[i]);
  return {
    days,
    branchId,
    assets: { rows: assets.rows, total: z(assets.totals) },
    liabilities: { rows: liabilities.rows, total: z(liabilities.totals) },
    equity: { rows: equity.rows, priorYearsProfit: prior, currentYearProfit: current, total: equityTotal },
    liabilitiesAndEquity: le,
    balanced: z(assets.totals).map((v, i) => v === le[i]),
  };
}

const PNL_SECTIONS = [
  ["revenue", ["REVENUE"], 1],
  ["discounts", ["DISCOUNT"], -1],
  ["returns", ["RETURNS"], -1],
  ["costOfSales", ["COGS", "COMPLIMENTARY", "FREIGHT_SOLD"], -1],
  ["operatingExpenses", ["OPEX"], -1],
  ["otherIncome", ["OTHER:INCOME"], 1],
  ["otherExpenses", ["OTHER:EXPENSE"], -1],
];

function pnlGroup(a) {
  if (a.reportGroup && a.reportGroup !== "OTHER") return a.reportGroup;
  return a.type === "INCOME" ? "OTHER:INCOME" : "OTHER:EXPENSE";
}

/**
 * Income statement for [fromDay, toDay]; compare = previous period of the same length.
 * Amounts per section are positive for what they add to profit (revenue, other income) and for
 * what they take away (discounts, returns, costs, expenses), as printed.
 */
export async function incomeStatement(orgId, { fromDay, toDay, branchId = null, byChannel = false, compare = false, basis = "posting" }, db = prisma) {
  const accounts = (await chartOf(db, orgId)).filter((a) => !a.isGroup && ["INCOME", "EXPENSE"].includes(a.type));
  const ranges = [dayRange(fromDay, toDay)];
  if (compare) {
    const len = ranges[0].to.getTime() - ranges[0].from.getTime();
    ranges.push({ from: new Date(ranges[0].from.getTime() - len), to: ranges[0].from });
  }
  const sums = [];
  for (const r of ranges) sums.push(await lineSums(db, orgId, { ...r, branchId, excludeClosing: true, basis, byChannel }));
  const channels = byChannel ? [...CHANNELS, ""] : [null];
  const nat = (a, s) => (a.type === "INCOME" ? s.cr - s.dr : s.dr - s.cr);
  const sections = {};
  for (const [key, groups, sgn] of PNL_SECTIONS) {
    const rows = [];
    const total = { amounts: ranges.map(() => 0), channels: byChannel ? Object.fromEntries(channels.map((c) => [c || "NONE", 0])) : null };
    for (const a of accounts) {
      if (!groups.includes(pnlGroup(a))) continue;
      const amounts = sums.map((m) => {
        if (!byChannel) return nat(a, m.get(a.id) || { dr: 0, cr: 0 }) * (sgn === 1 ? 1 : 1);
        return channels.reduce((s, c) => s + nat(a, m.get(`${a.id}|${c || ""}`) || { dr: 0, cr: 0 }), 0);
      });
      // Income accounts in a deduction section (discounts / returns are debit-normal INCOME accounts).
      const shown = amounts.map((v) => (sgn === -1 && a.type === "INCOME" ? -v : v));
      let perChannel = null;
      if (byChannel) {
        perChannel = {};
        for (const c of channels) {
          const v = nat(a, sums[0].get(`${a.id}|${c || ""}`) || { dr: 0, cr: 0 });
          perChannel[c || "NONE"] = sgn === -1 && a.type === "INCOME" ? -v : v;
        }
      }
      if (shown.every((v) => v === 0)) continue;
      rows.push({ id: a.id, code: a.code, name: a.name, nameEn: a.nameEn || a.name, amounts: shown, channels: perChannel });
      shown.forEach((v, i) => (total.amounts[i] += v));
      if (perChannel) for (const [c, v] of Object.entries(perChannel)) total.channels[c] += v;
    }
    sections[key] = { rows, total };
  }
  const T = (k, i) => sections[k].total.amounts[i];
  const TC = (k, c) => sections[k].total.channels?.[c] || 0;
  const calc = (f) => ranges.map((_, i) => f((k) => T(k, i)));
  const netRevenue = calc((t) => t("revenue") - t("discounts") - t("returns"));
  const grossProfit = calc((t) => t("revenue") - t("discounts") - t("returns") - t("costOfSales"));
  const operatingProfit = calc((t) => t("revenue") - t("discounts") - t("returns") - t("costOfSales") - t("operatingExpenses"));
  const netProfit = calc((t) => t("revenue") - t("discounts") - t("returns") - t("costOfSales") - t("operatingExpenses") + t("otherIncome") - t("otherExpenses"));
  let channelTotals = null;
  if (byChannel) {
    channelTotals = {};
    for (const c of channels) {
      const k = c || "NONE";
      const nr = TC("revenue", k) - TC("discounts", k) - TC("returns", k);
      channelTotals[k] = { netRevenue: nr, grossProfit: nr - TC("costOfSales", k) };
    }
  }
  const periods = ranges.map((r) => ({ from: qatarDayKey(r.from), to: qatarDayKey(new Date(r.to.getTime() - 1)) }));
  return { from: fromDay, to: toDay, branchId, basis, byChannel, compare, periods, sections, netRevenue, grossProfit, operatingProfit, netProfit, channels: byChannel ? channels.map((c) => c || "NONE") : null, channelTotals };
}

/** One account's posted lines in [fromDay, toDay] with opening and running balance (natural sign). */
export async function accountStatement(orgId, { accountId, fromDay, toDay, branchId = null, customerId = null, supplierId = null, limit = 20000 }, db = prisma) {
  const account = await db.account.findFirst({ where: { id: accountId, organizationId: orgId } });
  if (!account) return null;
  const { from, to } = dayRange(fromDay, toDay);
  const dims = {};
  if (branchId) dims.branchId = branchId;
  if (customerId) dims.customerId = customerId;
  if (supplierId) dims.supplierId = supplierId;
  const s = sign(account);
  const before = await db.journalLine.aggregate({ where: { accountId, ...dims, journalEntry: { status: "POSTED", entryDate: { lt: from } } }, _sum: { debit: true, credit: true } });
  let running = s * (Number(before._sum.debit || 0) - Number(before._sum.credit || 0));
  const opening = running;
  const lines = await db.journalLine.findMany({
    where: { accountId, ...dims, journalEntry: { status: "POSTED", entryDate: { gte: from, lt: to } } },
    include: { journalEntry: { select: { id: true, number: true, entryDate: true, eventDate: true, description: true, descriptionEn: true, sourceType: true, kind: true } } },
    orderBy: [{ journalEntry: { entryDate: "asc" } }, { journalEntry: { createdAt: "asc" } }, { lineNo: "asc" }],
    take: limit,
  });
  let debit = 0;
  let credit = 0;
  const rows = lines.map((l) => {
    running += s * (l.debit - l.credit);
    debit += l.debit;
    credit += l.credit;
    return {
      id: l.id,
      journalId: l.journalEntryId,
      number: l.journalEntry.number,
      entryDate: l.journalEntry.entryDate,
      description: l.journalEntry.description,
      descriptionEn: l.journalEntry.descriptionEn || l.journalEntry.description,
      memo: l.memo,
      documentRef: l.documentRef,
      branchId: l.branchId,
      debit: l.debit,
      credit: l.credit,
      balance: running,
    };
  });
  return { account: { id: account.id, code: account.code, name: account.name, nameEn: account.nameEn || account.name, normalBalance: account.normalBalance }, from: fromDay, to: toDay, opening, debit, credit, closing: running, rows, truncated: lines.length >= limit };
}
