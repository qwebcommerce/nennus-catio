/**
 * fix-gl: "post after commit" hook. After a successful write request (POST / PUT / PATCH / DELETE
 * answered with JSON and a status below 400) the missing automatic journals of the organisation
 * are posted before the response is sent, so on Vercel the work finishes inside the request.
 * Posting never changes the answer: a failure is logged, recorded in LedgerPostError and retried
 * by the next request, the daily repair (cron) or the admin's "Post missing journals" action.
 * Runs are serialised per organisation within an instance (and across instances by the advisory
 * lock in the engine). Set LEDGER_HOOK=off to switch it off (the demo loader posts once at the end).
 */
import { organisationIds, postPending } from "./runner.js";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** Requests that never create anything to post. */
const SKIP = [
  /^\/api\/auth\b/,
  /^\/api\/health\b/,
  /^\/api\/notifications\b/,
  /^\/api\/held-carts\b/,
  /^\/api\/files\b/,
  /^\/api\/accounting\b/,
  /^\/api\/cron\b/,
  /^\/api\/permissions\b/,
  /^\/api\/role-menus\b/,
  /^\/api\/org-settings\b/,
  /^\/api\/users\b/,
  /^\/api\/product-images\b/,
  /^\/api\/catalog\b/,
  /^\/api\/pet-types\b/,
  /^\/api\/delivery-setup\b/,
  /^\/api\/promotions\b/,
  /^\/api\/coupons\b/,
  /^\/api\/export\b/,
  /^\/api\/exports\b/,
  /^\/api\/documents\b/,
  /^\/api\/shop\/(login|register|logout|cart|quote|verify|forgot|reset)/,
  // "Seen" markers and other read receipts never write money or stock.
  /\/seen\b/,
];

const queues = new Map();

/** Posts pending journals for one organisation (or all when unknown), one run at a time each. */
export function runLedgerFor(orgId, opts = {}) {
  const run = async () => {
    const ids = orgId ? [orgId] : await organisationIds();
    for (const id of ids) await postPending(id, { chunk: 300, maxChunks: 4, ...opts });
  };
  const key = orgId || "*";
  const next = (queues.get(key) || Promise.resolve()).then(run, run);
  const settled = next.catch((e) => console.error("[ledger] hook run failed:", e?.message || e));
  queues.set(key, settled);
  settled.finally(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return settled;
}

export function ledgerHook(req, res, next) {
  if (!MUTATING.has(req.method) || String(process.env.LEDGER_HOOK || "").toLowerCase() === "off") return next();
  const url = String(req.originalUrl || req.url || "");
  if (!url.startsWith("/api/") || SKIP.some((re) => re.test(url))) return next();
  const json = res.json.bind(res);
  let fired = false;
  res.json = (body) => {
    if (fired || res.statusCode >= 400) return json(body);
    fired = true;
    const orgId = req.user?.organizationId || null;
    runLedgerFor(orgId).finally(() => json(body));
    return res;
  };
  next();
}
