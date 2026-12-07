/**
 * fix-gl: checks of the ledger against the operational figures.
 *  - ledgerPnl / reconcileWithFinance: the P&L by channel of the automatic journals (event dates in
 *    the range) against Finance's summary (lib/financeData.js), line by line, to the dirham;
 *  - integrityChecks: debits = credits, inventory + damaged stock = Finance stock value, AR control =
 *    customer balances, AP − supplier prepayments = supplier balances, sales-order receivables and
 *    deposits = orders' delivered value − confirmed payments, nothing left unposted.
 * Phase 2 reports are plain sums over posted lines (see docs/testing/accounting-core.md).
 */
import { prisma } from "../prisma.js";
import { d } from "../money.js";
import { financeSummary } from "../financeData.js";
import { CHANNELS } from "../financeData.js";
import { pendingCounts, valuationDifferences, stockValueByBranch } from "./runner.js";

const toDirhams = (riyals) => Math.round(Number(riyals || 0) * 100);

/**
 * P&L of the automatic journals by channel for event dates in [from, to). Manual, opening,
 * valuation and closing journals are left out (Finance does not know them); see `other` for lines
 * Finance does not report (stock adjustments, valuation, cash over / short …).
 */
export async function ledgerPnl(orgId, { from, to }, { db = prisma } = {}) {
  const rows = await db.$queryRaw`
    SELECT l.channel AS channel, a."reportGroup" AS grp, COALESCE(SUM(l.debit), 0)::bigint AS dr, COALESCE(SUM(l.credit), 0)::bigint AS cr
    FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId" JOIN "Account" a ON a.id = l."accountId"
    WHERE j."organizationId" = ${orgId} AND j.status = 'POSTED' AND j."sourceType" IS NOT NULL
      AND j.kind IN ('AUTO', 'REVERSAL') AND j."sourceType" NOT IN ('INVENTORY_VALUATION', 'YEAR_CLOSE', 'MANUAL', 'OPENING')
      AND COALESCE(j."eventDate", j."entryDate") >= ${from} AND COALESCE(j."eventDate", j."entryDate") < ${to}
      AND a."reportGroup" IS NOT NULL
    GROUP BY l.channel, a."reportGroup"`;
  const channels = Object.fromEntries(CHANNELS.map((c) => [c, { revenue: 0, refunds: 0, cogs: 0, complimentary: 0 }]));
  const out = { channels, freightOnSold: 0, expenses: 0, other: 0, unassigned: 0 };
  for (const r of rows) {
    const dr = Number(r.dr);
    const cr = Number(r.cr);
    const ch = r.channel && channels[r.channel] ? channels[r.channel] : null;
    switch (r.grp) {
      case "REVENUE":
        if (ch) ch.revenue += cr - dr;
        else out.unassigned += cr - dr;
        break;
      case "DISCOUNT":
        if (ch) ch.revenue -= dr - cr;
        else out.unassigned -= dr - cr;
        break;
      case "RETURNS":
        if (ch) ch.refunds += dr - cr;
        else out.unassigned -= dr - cr;
        break;
      case "COGS":
        if (ch) ch.cogs += dr - cr;
        else out.unassigned -= dr - cr;
        break;
      case "COMPLIMENTARY":
        if (ch) ch.complimentary += dr - cr;
        else out.unassigned -= dr - cr;
        break;
      case "FREIGHT_SOLD":
        out.freightOnSold += dr - cr;
        break;
      case "OPEX":
        out.expenses += dr - cr;
        break;
      default:
        out.other += dr - cr;
    }
  }
  return out;
}

/** Ledger vs Finance for a range: every figure in dirhams, with the difference. */
export async function reconcileWithFinance(orgId, range) {
  const [ledger, finance] = await Promise.all([ledgerPnl(orgId, range), financeSummary(orgId, range, {})]);
  const lines = [];
  const add = (key, channel, l, f) => lines.push({ key, channel, ledger: l, finance: f, diff: l - f });
  for (const c of CHANNELS) {
    const fc = finance.channels[c] || {};
    const lc = ledger.channels[c];
    add("revenue", c, lc.revenue, toDirhams(fc.revenue));
    add("refunds", c, lc.refunds, toDirhams(fc.refunds));
    add("cogs", c, lc.cogs, toDirhams(fc.cogs));
    add("complimentary", c, lc.complimentary, toDirhams(fc.complimentary));
  }
  add("freightOnSold", null, ledger.freightOnSold, toDirhams(finance.freightOnSold));
  add("expenses", null, ledger.expenses, toDirhams(finance.expenses));
  const sumCh = (k) => CHANNELS.reduce((s, c) => s + ledger.channels[c][k], 0);
  const grossLedger = sumCh("revenue") - sumCh("refunds") - sumCh("cogs") - sumCh("complimentary") - ledger.freightOnSold;
  add("grossProfit", null, grossLedger, toDirhams(finance.grossProfit));
  add("netProfit", null, grossLedger - ledger.expenses, toDirhams(finance.netProfit));
  return {
    from: range.from,
    to: range.to,
    matches: lines.every((l) => l.diff === 0) && ledger.unassigned === 0,
    lines,
    notInFinance: ledger.other,
    unassigned: ledger.unassigned,
  };
}

async function balanceOf(db, orgId, key, { groupBy = null } = {}) {
  if (groupBy) {
    const col = groupBy === "customerId" ? 'l."customerId"' : groupBy === "supplierId" ? 'l."supplierId"' : 'l."documentRef"';
    const rows = await db.$queryRawUnsafe(
      `SELECT ${col} AS k, (COALESCE(SUM(l.debit), 0) - COALESCE(SUM(l.credit), 0))::bigint AS bal
       FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId" JOIN "Account" a ON a.id = l."accountId"
       WHERE l."organizationId" = $1 AND a."systemKey" = $2 AND j.status = 'POSTED' GROUP BY 1`,
      orgId,
      key,
    );
    return new Map(rows.map((r) => [r.k, Number(r.bal)]));
  }
  const rows = await db.$queryRaw`
    SELECT (COALESCE(SUM(l.debit), 0) - COALESCE(SUM(l.credit), 0))::bigint AS bal
    FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId" JOIN "Account" a ON a.id = l."accountId"
    WHERE l."organizationId" = ${orgId} AND a."systemKey" = ${key} AND j.status = 'POSTED'`;
  return Number(rows[0]?.bal || 0);
}

/** The integrity checks (each { key, ok, ledger, expected, diff, detail }). */
export async function integrityChecks(orgId, { db = prisma } = {}) {
  const checks = [];
  const add = (key, ledger, expected, detail) => checks.push({ key, ok: ledger === expected, ledger, expected, diff: ledger - expected, ...(detail ? { detail } : {}) });

  const tot = await db.$queryRaw`
    SELECT COALESCE(SUM(l.debit), 0)::bigint AS dr, COALESCE(SUM(l.credit), 0)::bigint AS cr, COUNT(DISTINCT j.id)::int AS n
    FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId" WHERE l."organizationId" = ${orgId} AND j.status = 'POSTED'`;
  add("debitsEqualCredits", Number(tot[0].dr), Number(tot[0].cr), { journals: tot[0].n });

  const unbalanced = await db.$queryRaw`
    SELECT j.id FROM "JournalEntry" j JOIN "JournalLine" l ON l."journalEntryId" = j.id
    WHERE j."organizationId" = ${orgId} AND j.status = 'POSTED' GROUP BY j.id HAVING SUM(l.debit) <> SUM(l.credit) LIMIT 5`;
  add("everyJournalBalances", unbalanced.length, 0);

  const stock = await stockValueByBranch(db, orgId);
  const sumMap = (m) => [...m.values()].reduce((a, b) => a + b, 0);
  add("inventoryEqualsStockValue", (await balanceOf(db, orgId, "INVENTORY")) + (await balanceOf(db, orgId, "DAMAGED_STOCK")), sumMap(stock.goods) + sumMap(stock.damaged));
  const vdiff = await valuationDifferences(db, orgId);
  add("inventoryByLocation", vdiff.length, 0, vdiff.length ? { differences: vdiff.slice(0, 20) } : null);

  // AR (customer accounts) = Customer.accountBalance, in total and per customer.
  const arBy = await balanceOf(db, orgId, "AR", { groupBy: "customerId" });
  const customers = await db.customer.findMany({ where: { organizationId: orgId, NOT: { accountBalance: 0 } }, select: { id: true, accountBalance: true } });
  const custExpected = customers.reduce((s, c) => s + d(c.accountBalance), 0);
  const arTotal = [...arBy.values()].reduce((a, b) => a + b, 0);
  const arMismatch = [];
  const ids = new Set([...arBy.keys(), ...customers.map((c) => c.id)]);
  for (const id of ids) {
    const l = arBy.get(id) || 0;
    const e = d(customers.find((c) => c.id === id)?.accountBalance || 0);
    if (l !== e) arMismatch.push({ customerId: id, ledger: l, expected: e });
  }
  add("arEqualsCustomerBalances", arTotal, custExpected, arMismatch.length ? { customers: arMismatch.slice(0, 20) } : null);

  // AR sales orders and customer deposits = delivered value − confirmed payments per order.
  const orders = await db.salesOrder.findMany({ where: { organizationId: orgId }, select: { id: true, deliveredRevenue: true, amountPaid: true } });
  const soAr = await balanceOf(db, orgId, "AR_SO", { groupBy: "documentRef" });
  const soDep = await balanceOf(db, orgId, "CUSTOMER_DEPOSITS", { groupBy: "documentRef" });
  let soExpected = 0;
  let soLedger = 0;
  const soMismatch = [];
  for (const o of orders) {
    const want = d(o.deliveredRevenue) - d(o.amountPaid);
    const got = (soAr.get(`SO:${o.id}`) || 0) + (soDep.get(`SO:${o.id}`) || 0);
    soExpected += want;
    soLedger += got;
    if (want !== got) soMismatch.push({ orderId: o.id, ledger: got, expected: want });
  }
  add("salesOrdersReceivableLessDeposits", soLedger, soExpected, soMismatch.length ? { orders: soMismatch.slice(0, 20) } : null);

  // AP − supplier prepayments = supplier balances (bills − payments − prepayments), per supplier.
  const apBy = await balanceOf(db, orgId, "AP", { groupBy: "supplierId" });
  const preBy = await balanceOf(db, orgId, "SUPPLIER_PREPAY", { groupBy: "supplierId" });
  const suppliers = await db.supplier.findMany({
    where: { organizationId: orgId },
    select: { id: true, supplierBills: { select: { amount: true, payments: { select: { amount: true } } } }, prepayments: { select: { amount: true } },
      // fix-ph: returns / deletions / edits that reduced what is owed (credits; refunds are cash, not payables).
      purchaseChanges: { select: { creditAmount: true } } },
  });
  let apExpected = 0;
  let apLedger = 0;
  const apMismatch = [];
  for (const s of suppliers) {
    const want = s.supplierBills.reduce((x, b) => x + d(b.amount) - b.payments.reduce((y, p) => y + d(p.amount), 0), 0) - s.prepayments.reduce((x, p) => x + d(p.amount), 0)
      - s.purchaseChanges.reduce((x, c) => x + d(c.creditAmount), 0);
    // AP is a credit balance; prepayments a debit balance.
    const got = -(apBy.get(s.id) || 0) - (preBy.get(s.id) || 0);
    apExpected += want;
    apLedger += got;
    if (want !== got) apMismatch.push({ supplierId: s.id, ledger: got, expected: want });
  }
  add("apEqualsSupplierBalances", apLedger, apExpected, apMismatch.length ? { suppliers: apMismatch.slice(0, 20) } : null);

  const pending = await pendingCounts(db, orgId);
  add("nothingUnposted", Object.values(pending).reduce((a, b) => a + b, 0), 0, Object.keys(pending).length ? { pending } : null);
  const errors = await db.ledgerPostError.count({ where: { organizationId: orgId, resolvedAt: null } });
  add("noFailedPosts", errors, 0);
  return { ok: checks.every((c) => c.ok), checks };
}
