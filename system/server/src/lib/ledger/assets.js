/**
 * fix-gl phase 2: fixed asset register, straight-line depreciation, disposal.
 *  - Acquisition: the asset is saved with an acquisition journal (Dr asset account at cost,
 *    Cr accumulated depreciation for depreciation already charged before the system, Cr the funding
 *    account) that goes through the normal maker-checker approval. The asset depreciates once
 *    that journal is posted.
 *  - Depreciation: a run for a month (accounting → edit) posts one automatic journal per asset and
 *    month (Dr the asset's expense account, Cr its accumulated depreciation account), dated the last
 *    minute of the month, recorded in FixedAssetDepreciation (unique asset + month: a second run
 *    posts nothing). The month must be OPEN: a run for a closed or locked month is refused. Missing
 *    earlier months of an asset are posted by the same run when their period is open (else they
 *    are reported as blocked and the later months take up the remainder). Straight line: the
 *    depreciable amount (cost − salvage − depreciation before the system) spread over the remaining
 *    life, the remaining amount ÷ remaining months each month (the last month takes the rest), so
 *    the total is exact. The acquisition month is the first month depreciated (full-month
 *    convention); the disposal month is not depreciated.
 *  - Month close: an asset whose depreciation for the month is not posted blocks the checklist.
 *  - Disposal: journal through approval (Dr accumulated depreciation, Dr money received, Cr asset at
 *    cost, gain or loss to ASSET_DISPOSAL). Depreciation up to the month before must be posted.
 */
import { prisma } from "../prisma.js";
import { divRound } from "../money.js";
import { fail } from "../bizError.js";
import { lockLedger, postJournals } from "./engine.js";
import { ensurePeriod, monthBounds, periodKey, qatarMonthOf } from "./periods.js";
import { systemAccounts } from "./chart.js";

export const ASSET_CATEGORIES = ["FURNITURE", "EQUIPMENT", "VEHICLE", "IT", "FITOUT", "OTHER"];

export const ymIndex = (ym) => {
  const [y, m] = String(ym).split("-").map(Number);
  return y * 12 + (m - 1);
};
export const ymOf = (idx) => `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
export const ymOfDate = (date) => {
  const q = qatarMonthOf(date);
  return periodKey(q.year, q.month);
};

/** Months of depreciation left at the start month. */
export function remainingLife(asset) {
  return asset.usefulLifeMonths - (ymIndex(asset.startMonth) - ymIndex(ymOfDate(asset.acquisitionDate)));
}

export function depreciable(asset) {
  return Math.max(0, asset.cost - asset.salvage - asset.openingAccumulated);
}

/** Amount for month index `idx`, given the amounts already posted (Map idx -> amount). */
export function planAmount(asset, posted, idx) {
  const start = ymIndex(asset.startMonth);
  const life = remainingLife(asset);
  const k = idx - start;
  if (k < 0 || k >= life) return 0;
  if (asset.disposalMonth != null && idx >= asset.disposalMonth) return 0;
  let before = 0;
  for (const [i, v] of posted) if (i < idx) before += v;
  const left = depreciable(asset) - before;
  if (left <= 0) return 0;
  const monthsLeft = life - k;
  if (monthsLeft <= 1) return left;
  return Math.min(left, divRound(left, monthsLeft));
}

/** Whole schedule: posted months as posted, the rest as planned. */
export function schedule(asset, posted) {
  const start = ymIndex(asset.startMonth);
  const life = remainingLife(asset);
  const sim = new Map(posted);
  const out = [];
  let acc = asset.openingAccumulated;
  // A month left unposted before a posted one was skipped (its period was closed): the later months
  // took up its amount, so it is not shown.
  const lastPosted = posted.size ? Math.max(...posted.keys()) : -Infinity;
  for (let i = start; i < start + Math.max(life, 0); i += 1) {
    const done = posted.has(i);
    if (!done && i < lastPosted) continue;
    const amount = done ? posted.get(i) : planAmount(asset, sim, i);
    if (!done && amount) sim.set(i, amount);
    if (asset.disposalMonth != null && i >= asset.disposalMonth && !done) break;
    acc += amount;
    out.push({ month: ymOf(i), amount, posted: done, accumulated: acc, bookValue: asset.cost - acc });
  }
  return out;
}

/** Assets with their journals' state; `disposalMonth` set when a disposal is pending or posted. */
export async function loadAssets(db, orgId, where = {}) {
  const assets = await db.fixedAsset.findMany({ where: { organizationId: orgId, ...where }, include: { depreciation: { select: { year: true, month: true, amount: true, id: true } } }, orderBy: { number: "asc" } });
  const jIds = assets.flatMap((a) => [a.acquisitionJournalId, a.disposalJournalId]).filter(Boolean);
  const journals = jIds.length ? await db.journalEntry.findMany({ where: { id: { in: jIds } }, select: { id: true, number: true, status: true, version: true, rejectReason: true } }) : [];
  const jMap = new Map(journals.map((j) => [j.id, j]));
  return assets.map((a) => {
    const acq = a.acquisitionJournalId ? jMap.get(a.acquisitionJournalId) || null : null;
    const dis = a.disposalJournalId ? jMap.get(a.disposalJournalId) || null : null;
    const posted = new Map(a.depreciation.map((r) => [r.year * 12 + r.month - 1, r.amount]));
    const disposalMonth = dis && a.disposalDate ? ymIndex(ymOfDate(a.disposalDate)) : null;
    const status = dis?.status === "POSTED" ? "DISPOSED" : dis ? "DISPOSAL_PENDING" : acq?.status === "POSTED" ? "ACTIVE" : acq ? `ACQUISITION_${acq.status}` : "ACQUISITION_MISSING";
    const accumulated = a.openingAccumulated + a.depreciation.reduce((s, r) => s + r.amount, 0);
    return { ...a, acquisition: acq, disposal: dis, posted, disposalMonth, status, accumulated, bookValue: status === "DISPOSED" ? 0 : a.cost - accumulated };
  });
}

/** Months before `beforeIdx` whose depreciation is still to post (unposted months before the last posted one were skipped). */
export function missingMonths(asset, beforeIdx) {
  const lastPosted = asset.posted.size ? Math.max(...asset.posted.keys()) : -Infinity;
  const out = [];
  for (let i = Math.max(ymIndex(asset.startMonth), lastPosted + 1); i < beforeIdx; i += 1) {
    if (planAmount(asset, asset.posted, i) > 0) out.push(ymOf(i));
  }
  return out;
}

/** Assets whose depreciation for month (year, month) is due and not posted. */
export async function depreciationDue(db, orgId, year, month) {
  const idx = year * 12 + month - 1;
  const assets = (await loadAssets(db, orgId)).filter((a) => a.acquisition?.status === "POSTED");
  const out = [];
  for (const a of assets) {
    if (a.posted.has(idx)) continue;
    const amount = planAmount(a, a.posted, idx);
    if (amount > 0) out.push({ assetId: a.id, number: a.number, name: a.name, nameEn: a.nameEn, amount });
  }
  return out;
}

export function depreciationSpec(row, asset) {
  return {
    sourceType: "DEPRECIATION",
    sourceId: row.id,
    event: "POST",
    kind: "AUTO",
    eventDate: row.postingDate,
    branchId: asset.branchId || null,
    createdByUserId: row.runByUserId || null,
    description: `إهلاك ${asset.number || ""} ${asset.name} لشهر ${periodKey(row.year, row.month)}`,
    descriptionEn: `Depreciation ${asset.number || ""} ${asset.nameEn || asset.name} for ${periodKey(row.year, row.month)}`,
    lines: [
      { accountId: asset.expenseAccountId, debit: row.amount, branchId: asset.branchId || null, documentRef: `FA:${asset.id}`, memo: asset.number },
      { accountId: asset.accumAccountId, credit: row.amount, branchId: asset.branchId || null, documentRef: `FA:${asset.id}`, memo: asset.number },
    ],
  };
}

/**
 * Depreciation run for "YYYY-MM" (and the missing earlier months of each asset whose period is
 * open). Refused (DEPRECIATION_PERIOD_CLOSED) when that month is not open.
 * Returns { month, posted: [{ assetId, month, amount, number }], blocked: [{ assetId, month }], already }.
 */
export async function runDepreciation(orgId, user, ym) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(ym))) throw fail(400, "DEPRECIATION_MONTH_INVALID", "اختر الشهر (YYYY-MM)", "Choose the month (YYYY-MM)");
  const target = ymIndex(ym);
  const now = ymIndex(ymOfDate(new Date()));
  if (target > now) throw fail(400, "DEPRECIATION_FUTURE", "لا يمكن احتساب إهلاك شهر لم يبدأ بعد", "Depreciation cannot be run for a month that has not started");
  return prisma.$transaction(async (tx) => {
    await lockLedger(tx, orgId);
    const [y, m] = ym.split("-").map(Number);
    const period = await ensurePeriod(tx, orgId, y, m);
    if (period.status !== "OPEN") throw fail(409, "DEPRECIATION_PERIOD_CLOSED", "الفترة المحاسبية لهذا الشهر مقفلة؛ لا يُرحّل فيها إهلاك", "The accounting period of this month is closed; depreciation cannot be posted into it", { year: y, month: m, status: period.status });
    const accounts = await systemAccounts(tx, orgId);
    const assets = (await loadAssets(tx, orgId)).filter((a) => a.acquisition?.status === "POSTED");
    const periods = new Map();
    const statusOf = async (idx) => {
      if (!periods.has(idx)) {
        const p = await ensurePeriod(tx, orgId, Math.floor(idx / 12), (idx % 12) + 1);
        periods.set(idx, p.status);
      }
      return periods.get(idx);
    };
    const posted = [];
    const blocked = [];
    let already = 0;
    const specs = [];
    for (const a of assets) {
      const start = ymIndex(a.startMonth);
      for (let idx = start; idx <= target; idx += 1) {
        if (a.posted.has(idx)) {
          if (idx === target) already += 1;
          continue;
        }
        const amount = planAmount(a, a.posted, idx);
        if (!amount) continue;
        if (idx < target && (await statusOf(idx)) !== "OPEN") {
          blocked.push({ assetId: a.id, number: a.number, month: ymOf(idx) });
          continue;
        }
        const yy = Math.floor(idx / 12);
        const mm = (idx % 12) + 1;
        // Last minute of the month; the current month is posted now (so today's reports include it).
        const postingDate = new Date(Math.min(monthBounds(yy, mm).endsAt.getTime() - 60000, Math.max(Date.now(), monthBounds(yy, mm).startsAt.getTime())));
        const row = await tx.fixedAssetDepreciation.create({ data: { organizationId: orgId, assetId: a.id, year: yy, month: mm, amount, postingDate, runByUserId: user.sub } });
        a.posted.set(idx, amount);
        specs.push({ ...depreciationSpec(row, a), strictPeriod: true });
        posted.push({ assetId: a.id, number: a.number, month: ymOf(idx), amount });
      }
    }
    const res = specs.length ? await postJournals(tx, orgId, specs, { userId: user.sub, accounts }) : [];
    return { month: ym, posted, blocked, already, journals: res.filter((r) => r.status === "POSTED").map((r) => r.number) };
  }, { maxWait: 20000, timeout: 120000 });
}
