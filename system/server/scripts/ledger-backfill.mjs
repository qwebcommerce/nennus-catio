#!/usr/bin/env node
/**
 * fix-gl: posts every operational record that has no journal yet (all history on the first run),
 * in date order and in chunks, then the stock valuation. Idempotent: run it as often as you like;
 * posted records are never picked up again. Respects closed periods (late events go to the first
 * open period). Runs from scripts/migrate-on-deploy.mjs after the migrations (LEDGER_BACKFILL=off
 * skips it); the admin can run the same from Accounting → Periods → "Post missing journals".
 *
 *   node scripts/ledger-backfill.mjs            all organisations
 *   node scripts/ledger-backfill.mjs <orgId>    one organisation
 */
import "../src/loadEnv.js";

const { prisma } = await import("../src/lib/prisma.js");
const { backfill, organisationIds } = await import("../src/lib/ledger/runner.js");
const only = process.argv[2];
const started = Date.now();
try {
  const ids = only ? [only] : await organisationIds();
  for (const id of ids) {
    const out = await backfill(id);
    console.log(`[ledger] ${id}: posted ${out.posted} journal(s), ${out.nil} with nothing to post, ${out.failed} failed, ${out.valuation} valuation adjustment(s) in ${(out.ms / 1000).toFixed(1)} s (${out.chunks} chunk(s))`);
  }
  console.log(`[ledger] backfill finished in ${((Date.now() - started) / 1000).toFixed(1)} s`);
} catch (e) {
  console.error(`[ledger] backfill failed: ${e?.stack || e}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
