/**
 * fix-gl: runs the automatic posting.
 *
 * Hook design (docs/testing/accounting-core.md): the operational tables are the outbox. After a
 * successful write request the app runs postPending() for that organisation before the response
 * is sent (lib/ledger/hook.js), the daily cron runs repair() and the deploy runs backfill(). Each
 * run finds every operational record whose journal is missing (one UNION ALL query), posts them in
 * event-date order in one transaction per chunk (serialised per organisation by an advisory lock,
 * idempotent by the unique source key), and records failures in LedgerPostError, so a failed post
 * is retried and is visible on the month-end checklist; it can never be lost silently.
 */
import { prisma } from "../prisma.js";
import { d, lineAmount } from "../money.js";
import { LedgerError, lockLedger, postJournals } from "./engine.js";
import { systemAccounts } from "./chart.js";
import { periodResolver } from "./periods.js";
import { SOURCES, SOURCE_TYPES } from "./sources.js";

const TX = { maxWait: 20000, timeout: 120000 };

function pendingSql(types, { includeFailed = false, limit = 500 } = {}) {
  const parts = [];
  for (const t of types) for (const p of SOURCES[t].pending()) parts.push(p);
  if (!parts.length) return null;
  const failed = includeFailed
    ? ""
    : `WHERE NOT EXISTS (SELECT 1 FROM "LedgerPostError" e WHERE e."organizationId" = $1 AND e."sourceType" = x.t AND e."sourceId" = x.id AND e.event = x.ev AND e."resolvedAt" IS NULL)`;
  return `SELECT x.t, x.id, x.ev, x.at FROM (\n${parts.join("\nUNION ALL\n")}\n) x ${failed} ORDER BY x.at NULLS FIRST, x.t, x.id LIMIT ${Number(limit) | 0}`;
}

/** Records whose journal is missing: [{ t, id, ev, at }] in event order. */
export async function findPending(db, orgId, { types = SOURCE_TYPES, includeFailed = false, limit = 500 } = {}) {
  const sql = pendingSql(types, { includeFailed, limit });
  if (!sql) return [];
  return db.$queryRawUnsafe(sql, orgId);
}

/** Count of records still to post, by source type (month-end checklist). */
export async function pendingCounts(db, orgId, { from = null, to = null } = {}) {
  const parts = [];
  for (const t of SOURCE_TYPES) for (const p of SOURCES[t].pending()) parts.push(p);
  const where = from && to ? `WHERE x.at >= $2 AND x.at < $3` : "";
  const rows = await db.$queryRawUnsafe(`SELECT x.t, COUNT(*)::int AS n FROM (\n${parts.join("\nUNION ALL\n")}\n) x ${where} GROUP BY x.t`, orgId, ...(where ? [from, to] : []));
  return Object.fromEntries(rows.map((r) => [r.t, r.n]));
}

/** Builder context: ledger balances by document (updated within the batch), accounts. */
async function makeContext(tx, orgId, accounts) {
  const docCache = new Map();
  const expenseAccounts = await tx.account.findMany({
    where: { organizationId: orgId, expenseCategory: { not: null }, active: true, isGroup: false },
    select: { id: true, systemKey: true, expenseCategory: true, code: true },
    orderBy: { code: "asc" },
  });
  const ctx = {
    tx,
    orgId,
    accounts,
    async docBalance(key, documentRef) {
      const k = `${key}|${documentRef}`;
      if (!docCache.has(k)) {
        const account = accounts.get(key);
        const rows = await tx.$queryRaw`
          SELECT COALESCE(SUM(l.debit), 0)::bigint AS dr, COALESCE(SUM(l.credit), 0)::bigint AS cr
          FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId"
          WHERE l."organizationId" = ${orgId} AND l."accountId" = ${account.id} AND l."documentRef" = ${documentRef} AND j.status = 'POSTED'`;
        docCache.set(k, Number(rows[0].dr) - Number(rows[0].cr));
      }
      return docCache.get(k);
    },
    async sourceAccountDebits(sourceType, sourceId, key) {
      const account = accounts.get(key);
      const rows = await tx.$queryRaw`
        SELECT COALESCE(SUM(l.debit), 0)::bigint AS dr FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId"
        WHERE j."organizationId" = ${orgId} AND j."sourceType" = ${sourceType} AND j."sourceId" = ${sourceId} AND j.status = 'POSTED' AND l."accountId" = ${account.id}`;
      return Number(rows[0].dr);
    },
    expenseAccount(category) {
      const hit = expenseAccounts.find((a) => a.expenseCategory === category);
      if (hit) return { accountId: hit.id };
      return { key: "EXP_OTHER" };
    },
    /** Keeps document balances right for the next items of the same batch. */
    async apply(specs) {
      for (const spec of specs) {
        for (const l of spec.lines || []) {
          if (!l.documentRef || !l.key) continue;
          const k = `${l.key}|${l.documentRef}`;
          if (docCache.has(k)) docCache.set(k, docCache.get(k) + Number(l.debit || 0) - Number(l.credit || 0));
        }
      }
    },
  };
  return ctx;
}

async function recordError(orgId, item, error) {
  const message = String(error?.message || error).slice(0, 2000);
  console.error(`[ledger] post failed ${item.t} ${item.id} ${item.ev}: ${message}`);
  try {
    await prisma.ledgerPostError.upsert({
      where: { organizationId_sourceType_sourceId_event: { organizationId: orgId, sourceType: item.t, sourceId: item.id, event: item.ev } },
      create: { organizationId: orgId, sourceType: item.t, sourceId: item.id, event: item.ev, error: message },
      update: { error: message, attempts: { increment: 1 }, lastAttemptAt: new Date(), resolvedAt: null },
    });
  } catch (e) {
    console.error("[ledger] could not record the failure:", e?.message || e);
  }
}

/** Posts one chunk of items in one transaction. Throws when the transaction fails. */
async function postChunk(orgId, items, { userId = null } = {}) {
  return prisma.$transaction(async (tx) => {
    await lockLedger(tx, orgId);
    const accounts = await systemAccounts(tx, orgId);
    const periods = periodResolver(tx, orgId);
    const ctx = await makeContext(tx, orgId, accounts);
    const byType = new Map();
    for (const it of items) {
      if (!byType.has(it.t)) byType.set(it.t, []);
      byType.get(it.t).push(it.id);
    }
    const rows = new Map();
    for (const [t, ids] of byType) {
      for (const row of await SOURCES[t].load(tx, [...new Set(ids)])) rows.set(`${t}|${row.id}`, row);
    }
    const specs = [];
    const failures = [];
    for (const it of items) {
      const row = rows.get(`${it.t}|${it.id}`) || null;
      if (!row && !SOURCES[it.t].allowMissing) continue;
      try {
        const built = await SOURCES[it.t].build(it, row, ctx);
        await ctx.apply(built);
        specs.push(...built);
      } catch (e) {
        failures.push({ item: it, error: e });
      }
    }
    const result = await postJournals(tx, orgId, specs, { userId, accounts, periods });
    return { result, failures };
  }, TX);
}

/**
 * Posts every missing automatic journal of an organisation (in chunks). Returns counts.
 * Never throws for a bad record: it is recorded in LedgerPostError and skipped.
 */
export async function postPending(orgId, { types = SOURCE_TYPES, chunk = 400, maxChunks = 1000, includeFailed = false, userId = null } = {}) {
  const stats = { posted: 0, nil: 0, skipped: 0, failed: 0, chunks: 0 };
  const failedNow = new Set();
  const tried = new Set();
  for (let n = 0; n < maxChunks; n += 1) {
    let items = await findPending(prisma, orgId, { types, includeFailed: includeFailed && n === 0, limit: chunk });
    items = items.filter((it) => !failedNow.has(`${it.t}|${it.id}|${it.ev}`));
    if (!items.length) break;
    // A record that is still pending after it was posted (it built nothing): stop, do not loop.
    if (items.every((it) => tried.has(`${it.t}|${it.id}|${it.ev}`))) break;
    for (const it of items) tried.add(`${it.t}|${it.id}|${it.ev}`);
    stats.chunks += 1;
    let out;
    try {
      out = await postChunk(orgId, items, { userId });
    } catch (e) {
      // Isolate the bad record: post one by one, record the ones that fail.
      for (const it of items) {
        try {
          const one = await postChunk(orgId, [it], { userId });
          for (const f of one.failures) {
            failedNow.add(`${f.item.t}|${f.item.id}|${f.item.ev}`);
            stats.failed += 1;
            await recordError(orgId, f.item, f.error);
          }
          tally(stats, one.result);
          await resolveErrors(orgId, [it]);
        } catch (e2) {
          failedNow.add(`${it.t}|${it.id}|${it.ev}`);
          stats.failed += 1;
          await recordError(orgId, it, e2);
        }
      }
      continue;
    }
    for (const f of out.failures) {
      failedNow.add(`${f.item.t}|${f.item.id}|${f.item.ev}`);
      stats.failed += 1;
      await recordError(orgId, f.item, f.error);
    }
    tally(stats, out.result);
    await resolveErrors(orgId, items.filter((it) => !failedNow.has(`${it.t}|${it.id}|${it.ev}`)));
    if (items.length < chunk && !includeFailed) break;
  }
  return stats;
}

function tally(stats, result) {
  for (const r of result) {
    if (r.status === "POSTED") stats.posted += 1;
    else if (r.status === "NIL") stats.nil += 1;
    else stats.skipped += 1;
  }
}

async function resolveErrors(orgId, items) {
  if (!items.length) return;
  const open = await prisma.ledgerPostError.count({ where: { organizationId: orgId, resolvedAt: null } });
  if (!open) return;
  await prisma.ledgerPostError.updateMany({
    where: { organizationId: orgId, resolvedAt: null, OR: items.map((it) => ({ sourceType: it.t, sourceId: it.id, event: it.ev })) },
    data: { resolvedAt: new Date() },
  });
}

// ---------------------------------------------------------------- stock valuation

/**
 * Stock value in whole dirhams per location, exactly as Finance's stock value (financeData.js
 * stockValueRows): quantity × location unit cost (grams × cost per kg / 1000 for weight goods),
 * plus damaged stock held. { goods: Map(branchId -> dirhams), damaged: Map(branchId -> dirhams) }
 */
export async function stockValueByBranch(db, orgId) {
  const where = { branch: { organizationId: orgId } };
  const [inventory, variants, damaged] = await Promise.all([
    db.inventory.findMany({ where, select: { branchId: true, quantity: true, unitCost: true, product: { select: { sellBy: true } } } }),
    db.variantStock.findMany({ where, select: { branchId: true, quantity: true, unitCost: true, variant: { select: { product: { select: { sellBy: true } } } } } }),
    db.damagedStock.findMany({ where: { organizationId: orgId, status: "HELD" }, select: { branchId: true, quantity: true, unitCost: true, product: { select: { sellBy: true } } } }),
  ]);
  const goods = new Map();
  const held = new Map();
  const add = (map, b, v) => map.set(b, (map.get(b) || 0) + v);
  for (const r of inventory) add(goods, r.branchId, lineAmount(d(r.unitCost), r.quantity, r.product?.sellBy));
  for (const r of variants) add(goods, r.branchId, lineAmount(d(r.unitCost), r.quantity, r.variant?.product?.sellBy));
  for (const r of damaged) add(held, r.branchId, lineAmount(d(r.unitCost), r.quantity, r.product?.sellBy));
  return { goods, damaged: held };
}

/** Ledger balance (debit − credit) of a system account per location. */
export async function accountBalanceByBranch(db, orgId, key) {
  const rows = await db.$queryRaw`
    SELECT l."branchId" AS b, (COALESCE(SUM(l.debit), 0) - COALESCE(SUM(l.credit), 0))::bigint AS bal
    FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId" JOIN "Account" a ON a.id = l."accountId"
    WHERE l."organizationId" = ${orgId} AND a."systemKey" = ${key} AND j.status = 'POSTED'
    GROUP BY l."branchId"`;
  return new Map(rows.map((r) => [r.b, Number(r.bal)]));
}

/** Differences between the ledger and the stock value, per location (positive: ledger below stock). */
export async function valuationDifferences(db, orgId) {
  const [stock, inv, dmg] = await Promise.all([
    stockValueByBranch(db, orgId),
    accountBalanceByBranch(db, orgId, "INVENTORY"),
    accountBalanceByBranch(db, orgId, "DAMAGED_STOCK"),
  ]);
  const out = [];
  for (const [key, target, ledger] of [["INVENTORY", stock.goods, inv], ["DAMAGED_STOCK", stock.damaged, dmg]]) {
    const branches = new Set([...target.keys(), ...ledger.keys()]);
    for (const b of branches) {
      const diff = (target.get(b) || 0) - (ledger.get(b) || 0);
      if (diff) out.push({ key, branchId: b, stock: target.get(b) || 0, ledger: ledger.get(b) || 0, diff });
    }
  }
  return out;
}

/**
 * Posts the stock valuation adjustment: brings the inventory and damaged-stock accounts of every
 * location to Finance's stock value. Differences come from weighted-average rounding, stock count
 * adjustments valued at today's cost, and stock that was never recorded through a movement (seed or
 * pre-system stock): the FIRST adjustment of a location goes to opening balance equity (stock that
 * was there before the system), later ones to "inventory valuation differences".
 */
export async function postValuation(orgId, { userId = null, date = new Date() } = {}) {
  return prisma.$transaction(async (tx) => {
    await lockLedger(tx, orgId);
    const diffs = await valuationDifferences(tx, orgId);
    if (!diffs.length) return { posted: 0, diffs: [] };
    const accounts = await systemAccounts(tx, orgId);
    const earlier = await tx.journalEntry.findMany({ where: { organizationId: orgId, sourceType: "INVENTORY_VALUATION", status: "POSTED" }, select: { sourceId: true } });
    const seen = new Set(earlier.map((e) => e.sourceId));
    const stamp = date.getTime();
    const specs = diffs.map((x) => {
      const sourceId = `${x.key}:${x.branchId || "-"}`;
      const first = !seen.has(sourceId);
      return {
        sourceType: "INVENTORY_VALUATION",
        sourceId,
        event: `TU:${stamp}`,
        kind: "VALUATION",
        eventDate: date,
        branchId: x.branchId,
        createdByUserId: userId,
        description: first ? "مخزون موجود قبل النظام / تقييم أول" : "تسوية تقييم المخزون",
        descriptionEn: first ? "Stock on hand before the system (first valuation)" : "Stock valuation adjustment",
        lines: [
          { key: x.key, debit: x.diff, branchId: x.branchId },
          { key: first ? "OPENING_EQUITY" : "INVENTORY_VALUATION", credit: x.diff, branchId: x.branchId },
        ],
      };
    });
    const res = await postJournals(tx, orgId, specs, { userId, accounts });
    return { posted: res.filter((r) => r.status === "POSTED").length, diffs };
  }, TX);
}

// ---------------------------------------------------------------- backfill / repair

/** Organisations to post for. */
export async function organisationIds(db = prisma) {
  return (await db.organization.findMany({ select: { id: true }, orderBy: { createdAt: "asc" } })).map((o) => o.id);
}

/**
 * Posts all history (idempotent, chunked, date order) and then the first stock valuation.
 * Safe to re-run: posted records are not picked up again.
 */
export async function backfill(orgId, { chunk = 800, log = () => {} } = {}) {
  const started = Date.now();
  const stats = await postPending(orgId, { chunk, includeFailed: true });
  const valuation = await postValuation(orgId);
  const out = { ...stats, valuation: valuation.posted, ms: Date.now() - started };
  log(out);
  return out;
}

/** Daily repair: re-posts what is missing (failed ones included) and the stock valuation. */
export async function repair(orgId, opts = {}) {
  const stats = await postPending(orgId, { includeFailed: true, ...opts });
  const valuation = await postValuation(orgId, opts);
  return { ...stats, valuation: valuation.posted };
}

export { LedgerError };
