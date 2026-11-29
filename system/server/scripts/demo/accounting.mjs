/**
 * fix-gl: accounting demo, run after the timeline (scripts/demo-data.mjs).
 *  - every demo operational record is posted by the backfill (the request hook is off while loading);
 *  - opening balances (bank and one supplier) the day before the first activity, prepared by the
 *    demo accountant and approved by the owner;
 *  - one approved manual journal, one waiting for approval, one approved and then reversed;
 *  - the oldest demo month is closed when the demo created that period (it never touches a period
 *    that existed before the load, so removal restores everything).
 * Every row goes through the app (journals, periods, bills, audit rows) and is recorded as demo data.
 */
export async function loadAccountingDemo({ api, T, owner, orgId, S, base, log, qDay }) {
  const before = new Set((await base.accountingPeriod.findMany({ where: { organizationId: orgId }, select: { id: true } })).map((p) => p.id));
  const { backfill } = await import("../../src/lib/ledger/runner.js");
  const t0 = Date.now();
  const bf = await backfill(orgId);
  log(`accounting: backfill posted ${bf.posted} journal(s) (${bf.nil} with nothing to post, ${bf.failed} failed, ${bf.valuation} valuation) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  const accountant = T.accountant || owner;
  const accounts = (await api("GET", "/api/accounting/accounts", null, owner)).accounts;
  const acc = Object.fromEntries(accounts.filter((a) => a.systemKey).map((a) => [a.systemKey, a.id]));

  // Opening balances: the day before the first activity.
  const ob = await api("GET", "/api/accounting/opening-balances", null, accountant);
  const supplierId = S.supplier.gulfPet || Object.values(S.supplier)[0];
  const opening = await api("POST", "/api/accounting/opening-balances", {
    date: ob.suggestedDate,
    bank: "85000.00",
    suppliers: supplierId ? [{ supplierId, amount: "4250.00" }] : [],
    submit: true,
  }, accountant);
  await api("POST", `/api/accounting/journals/${opening.id}/approve`, { version: (await api("GET", `/api/accounting/journals/${opening.id}`, null, owner)).version }, owner);

  const today = qDay(0);
  const journal = async (description, descriptionEn, lines, { approve = true } = {}) => {
    const j = await api("POST", "/api/accounting/journals", { date: today, description, descriptionEn, lines, submit: true }, accountant);
    if (!approve) return j;
    const cur = await api("GET", `/api/accounting/journals/${j.id}`, null, owner);
    await api("POST", `/api/accounting/journals/${j.id}/approve`, { version: cur.version }, owner);
    return j;
  };
  await journal("رسوم بنكية لشهر نوفمبر", "Bank charges for the month", [
    { accountId: acc.EXP_OTHER, debit: "45.00", memo: "Bank statement charges" },
    { accountId: acc.BANK, credit: "45.00" },
  ]);
  await journal("استحقاق فاتورة كهرباء لم تصل بعد", "Electricity accrued, bill not received yet", [
    { accountId: acc.EXP_ELECTRICITY, debit: "620.00" },
    { accountId: acc.OTHER_PAYABLES, credit: "620.00" },
  ], { approve: false });
  const wrong = await journal("إيداع رأس مال من المالك", "Owner capital paid into the bank", [
    { accountId: acc.BANK, debit: "10000.00" },
    { accountId: acc.CAPITAL, credit: "10000.00" },
  ]);
  await api("POST", `/api/accounting/journals/${wrong.id}/reverse`, { date: today, reason: "Entered twice: the transfer is already in the opening bank balance" }, owner);

  // fix-gl phase 2: fixed assets and depreciation, a finished bank reconciliation, cash counts.
  {
    const { loadAccountingReportsDemo } = await import("./accountingReports.mjs");
    const months = [];
    for (let y = Number(ob.suggestedDate.slice(0, 4)), m = Number(ob.suggestedDate.slice(5, 7)); `${y}-${String(m).padStart(2, "0")}` <= today.slice(0, 7); m === 12 ? ((y += 1), (m = 1)) : (m += 1)) {
      months.push(`${y}-${String(m).padStart(2, "0")}`);
    }
    await loadAccountingReportsDemo({ api, T, orgId, log, qDay, openingDay: ob.suggestedDate, monthsToRun: months });
  }

  // Close the oldest demo month when this load created its period.
  const periods = await base.accountingPeriod.findMany({ where: { organizationId: orgId }, orderBy: [{ year: "asc" }, { month: "asc" }] });
  const oldest = periods.find((p) => !before.has(p.id) && p.endsAt <= new Date());
  let closed = null;
  if (oldest) {
    const list = await api("GET", `/api/accounting/periods/${oldest.id}/checklist`, null, owner);
    if (list.ok) {
      await api("POST", `/api/accounting/periods/${oldest.id}/close`, { version: oldest.version, acknowledgeSuspense: true }, owner);
      closed = `${oldest.year}-${String(oldest.month).padStart(2, "0")}`;
    }
  }
  log(`accounting: opening balances, 3 manual journals (1 approved, 1 waiting, 1 reversed)${closed ? `, period ${closed} closed` : ""}`);
}
