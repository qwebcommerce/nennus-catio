/**
 * fix-gl phase 2 demo (run by scripts/demo/accounting.mjs before the oldest demo month is closed):
 *  - two fixed assets: the delivery van the business already had (from opening balance equity, with
 *    depreciation charged before the system) and grooming equipment bought from the bank during the
 *    demo; acquisitions prepared by the demo accountant and approved by the demo supervisor;
 *    depreciation run for every demo month;
 *  - one finished bank reconciliation: statement lines copied from the bank account's own lines
 *    (as the bank would print them) plus a monthly account fee that is not in the books yet; the
 *    fee's journal is prepared from the reconciliation screen and approved by the supervisor; the
 *    owner's capital entry and its reversal cancel out; one supplier payment stays outstanding;
 *  - two cash counts (one exact, one 5.00 short with its journal approved).
 * Everything goes through the app as the demo accountant / supervisor, so removal finds it.
 */
export async function loadAccountingReportsDemo({ api, T, orgId, log, qDay, openingDay, monthsToRun }) {
  const accountant = T.accountant;
  const approver = T.supervisor || T.owner;
  if (!accountant) {
    log("accounting reports demo skipped (no demo accountant)");
    return;
  }
  const approve = async (journalId) => {
    const cur = await api("GET", `/api/accounting/journals/${journalId}`, null, approver);
    if (cur.status === "SUBMITTED") await api("POST", `/api/accounting/journals/${journalId}/approve`, { version: cur.version }, approver);
  };
  const accounts = (await api("GET", "/api/accounting/accounts", null, accountant)).accounts;
  const acc = Object.fromEntries(accounts.filter((a) => a.systemKey).map((a) => [a.systemKey, a.id]));
  const opts = await api("GET", "/api/accounting/options", null, accountant);
  const shop = opts.branches.find((b) => b.kind === "SHOP" && b.isActive) || opts.branches[0];

  // Fixed assets.
  const van = await api("POST", "/api/accounting/fixed-assets", {
    name: "سيارة توصيل (تويوتا هايس)", nameEn: "Delivery van (Toyota Hiace)", category: "VEHICLE", branchId: shop?.id,
    cost: "95000.00", salvage: "15000.00", acquisitionDate: `${Number(openingDay.slice(0, 4)) - 1}${openingDay.slice(4)}`, postingDate: openingDay,
    usefulLifeMonths: 60, openingAccumulated: "16000.00", startMonth: openingDay.slice(0, 7), fundingAccountId: acc.OPENING_EQUITY, note: "Bought before the system; 12 months already depreciated",
  }, accountant);
  await approve(van.acquisition.id);
  const equipment = await api("POST", "/api/accounting/fixed-assets", {
    name: "طاولة تجميل ومجففات", nameEn: "Grooming table and dryers", category: "EQUIPMENT", branchId: shop?.id,
    cost: "12600.00", salvage: "0", acquisitionDate: qDay(-12), usefulLifeMonths: 36, fundingAccountId: acc.BANK,
  }, accountant);
  await approve(equipment.acquisition.id);
  let depMonths = 0;
  for (const m of monthsToRun) {
    const out = await api("POST", "/api/accounting/fixed-assets/depreciation/run", { month: m }, approver);
    depMonths += out.posted.length;
  }

  // Bank reconciliation: the statement up to two days ago.
  const start = qDay(-30);
  const end = qDay(-2);
  const lines = (await api("GET", `/api/accounting/reports/account-statement?accountId=${acc.BANK}&from=${start}&to=${end}`, null, accountant)).rows;
  // The last payment out has not cleared the bank yet (an outstanding item on the reconciliation).
  const outflows = lines.filter((l) => Number(l.credit) > 0);
  const uncleared = outflows.length > 1 ? outflows[outflows.length - 1] : null;
  const stmt = lines.filter((l) => l !== uncleared).map((l) => ({
    date: new Date(new Date(l.entryDate).getTime() + 3 * 3600000).toISOString().slice(0, 10),
    description: (l.descriptionEn || l.description).slice(0, 120),
    reference: l.number,
    amount: (Number(l.debit) - Number(l.credit)).toFixed(2),
  }));
  stmt.push({ date: end, description: "Monthly account maintenance fee", reference: "FEE-NOV", amount: "-25.00" });
  const ledgerBefore = await api("GET", `/api/accounting/reports/account-statement?accountId=${acc.BANK}&from=1970-01-01&to=${qDay(-31)}`, null, accountant);
  const opening = Number(ledgerBefore.closing);
  const closing = stmt.reduce((s, l) => s + Math.round(Number(l.amount) * 100), Math.round(opening * 100)) / 100;
  await api("POST", "/api/accounting/bank-rec-lines", { accountId: acc.BANK, lines: stmt }, accountant);
  const rec = await api("POST", "/api/accounting/bank-rec", { accountId: acc.BANK, statementDate: end, startDate: start, openingBalance: opening.toFixed(2), closingBalance: closing.toFixed(2), note: "Bank statement (demo)" }, accountant);
  await api("POST", `/api/accounting/bank-rec/${rec.id}/auto-match`, {}, accountant);
  let ws = await api("GET", `/api/accounting/bank-rec/${rec.id}`, null, accountant);
  // Anything the suggestions left (same amounts on the same day): match by reference.
  for (const s of ws.statementLines.filter((x) => !x.matchId && x.reference && x.reference.startsWith("JE-"))) {
    const l = ws.ledgerLines.find((x) => !x.matchId && x.number === s.reference && Number(x.amount) === Number(s.amount));
    if (l) await api("POST", "/api/accounting/bank-rec/matches", { accountId: acc.BANK, statementLineIds: [s.id], journalLineIds: [l.id] }, accountant);
  }
  ws = await api("GET", `/api/accounting/bank-rec/${rec.id}`, null, accountant);
  const fee = ws.statementLines.find((x) => x.reference === "FEE-NOV");
  const feeJ = await api("POST", `/api/accounting/bank-rec-lines/${fee.id}/journal`, { type: "CHARGE" }, accountant);
  await approve(feeJ.id);
  ws = await api("GET", `/api/accounting/bank-rec/${rec.id}`, null, accountant);
  let finalised = false;
  if (ws.summary.canFinalise) {
    await api("POST", `/api/accounting/bank-rec/${rec.id}/finalise`, { version: ws.version }, approver);
    finalised = true;
  } else {
    log(`accounting reports demo: reconciliation left as a draft (difference ${ws.summary.difference}, ${ws.summary.statementNotInLedgerCount} statement line(s) unmatched)`);
  }

  // Cash counts at the location holding the most cash: one exact, one 5.00 short.
  const cashRows = (await api("GET", "/api/accounting/bank-rec/accounts", null, accountant)).rows.filter((r) => r.systemKey === "CASH" && r.branchId);
  const till = cashRows.sort((a, b) => Number(b.balance) - Number(a.balance))[0];
  let counts = 0;
  if (till) {
    const cash = await api("GET", `/api/accounting/reports/account-statement?accountId=${acc.CASH}&branchId=${till.branchId}&from=1970-01-01&to=${qDay(-1)}`, null, accountant);
    if (Number(cash.closing) >= 0) {
      await api("POST", "/api/accounting/cash-counts", { branchId: till.branchId, date: qDay(-1), counted: Number(cash.closing).toFixed(2), note: "Evening count" }, accountant);
      counts += 1;
    }
    const cash2 = await api("GET", `/api/accounting/reports/account-statement?accountId=${acc.CASH}&branchId=${till.branchId}&from=1970-01-01&to=${qDay(0)}`, null, accountant);
    if (Number(cash2.closing) >= 5) {
      const short = await api("POST", "/api/accounting/cash-counts", { branchId: till.branchId, date: qDay(0), counted: (Number(cash2.closing) - 5).toFixed(2), note: "Morning count before opening" }, accountant);
      if (short.journalEntryId) await approve(short.journalEntryId);
      counts += 1;
    }
    await api("GET", "/api/accounting/cash-counts", null, accountant);
  }
  log(`accounting reports: 2 fixed assets, ${depMonths} depreciation month(s), bank reconciliation ${rec.number}${finalised ? " finalised" : " (draft)"} with ${stmt.length} statement line(s), ${counts} cash count(s)`);
  void orgId;
}
