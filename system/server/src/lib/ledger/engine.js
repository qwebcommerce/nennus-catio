/**
 * fix-gl: the posting engine. Every journal goes through postJournals():
 *  - amounts are whole dirhams, one side per line, never negative (a negative amount flips side);
 *  - debits must equal credits (refused otherwise; the database checks it again at commit);
 *  - one journal per (sourceType, sourceId, event): posting the same key twice does nothing;
 *  - the posting date is the event date, or the start of the first open period when the event's
 *    month is closed (eventDate keeps the original date);
 *  - every posted journal writes an immutable PostingAudit row.
 * An event with nothing to post (all amounts 0) is stored as a NIL entry (no lines, not in any
 * report) so it is not picked up again.
 */
import crypto from "crypto";
import { periodResolver } from "./periods.js";
import { systemAccounts } from "./chart.js";

export class LedgerError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

export function newId(prefix = "c") {
  return `${prefix}${crypto.randomBytes(12).toString("hex")}`;
}

/** Serialises posting per organisation (inside a transaction). */
export async function lockLedger(tx, orgId) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`nc-ledger:${orgId}`}))`;
}

/** Normalised lines: integer amounts, one side each, zero lines dropped. */
export function normaliseLines(lines) {
  const out = [];
  for (const raw of lines || []) {
    let debit = Number(raw.debit || 0);
    let credit = Number(raw.credit || 0);
    if (!Number.isInteger(debit) || !Number.isInteger(credit)) {
      throw new LedgerError("LEDGER_AMOUNT", `Amounts must be whole dirhams (${raw.key || raw.accountId}: ${raw.debit}/${raw.credit})`);
    }
    if (debit < 0) {
      credit += -debit;
      debit = 0;
    }
    if (credit < 0) {
      debit += -credit;
      credit = 0;
    }
    const net = debit - credit;
    if (net === 0) continue;
    out.push({ ...raw, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 });
  }
  return out;
}

export function totals(lines) {
  let debit = 0;
  let credit = 0;
  for (const l of lines) {
    debit += l.debit;
    credit += l.credit;
  }
  return { debit, credit };
}

/**
 * Posts journal specs inside `tx` (call lockLedger first when posting automatic journals).
 * spec: { sourceType?, sourceId?, event?, kind?, eventDate, branchId?, description, descriptionEn?,
 *   reversalOfId?, createdByUserId?, approvedByUserId?, approvedAt?, submittedByUserId?, submittedAt?,
 *   strictPeriod?, lines: [{ key | accountId, debit, credit, branchId?, customerId?, supplierId?, channel?, documentRef?, memo? }] }
 * Returns [{ spec, id, number, status }] (status POSTED or NIL; SKIPPED when the key already exists).
 */
export async function postJournals(tx, orgId, specs, { userId = null, accounts = null, periods = null } = {}) {
  if (!specs.length) return [];
  const acc = accounts || (await systemAccounts(tx, orgId));
  const per = periods || periodResolver(tx, orgId);
  const keyed = specs.filter((s) => s.sourceType && s.sourceId && s.event);
  const existing = new Set();
  if (keyed.length) {
    const rows = await tx.journalEntry.findMany({
      where: { organizationId: orgId, OR: keyed.map((s) => ({ sourceType: s.sourceType, sourceId: s.sourceId, event: s.event })) },
      select: { sourceType: true, sourceId: true, event: true },
    });
    for (const r of rows) existing.add(`${r.sourceType}|${r.sourceId}|${r.event}`);
  }
  const accountIds = new Set();
  const entries = [];
  const lines = [];
  const audits = [];
  const out = [];
  const seen = new Set();
  for (const spec of specs) {
    const key = spec.sourceType && spec.sourceId && spec.event ? `${spec.sourceType}|${spec.sourceId}|${spec.event}` : null;
    if (key && (existing.has(key) || seen.has(key))) {
      out.push({ spec, status: "SKIPPED" });
      continue;
    }
    if (key) seen.add(key);
    const resolved = normaliseLines(spec.lines).map((l) => {
      const account = l.accountId ? { id: l.accountId } : acc.get(l.key);
      if (!account) throw new LedgerError("LEDGER_ACCOUNT", `Unknown account ${l.key || l.accountId}`);
      if (account.isGroup) throw new LedgerError("LEDGER_GROUP_ACCOUNT", `Account ${account.code} is a heading`);
      accountIds.add(account.id);
      return { ...l, accountId: account.id };
    });
    const t = totals(resolved);
    if (t.debit !== t.credit) {
      throw new LedgerError("LEDGER_UNBALANCED", `Journal ${key || spec.description} does not balance: debits ${t.debit}, credits ${t.credit}`, { debit: t.debit, credit: t.credit });
    }
    const eventDate = new Date(spec.eventDate || Date.now());
    const id = newId("cje");
    const base = {
      id,
      organizationId: orgId,
      branchId: spec.branchId || null,
      eventDate,
      description: String(spec.description || "").slice(0, 500),
      descriptionEn: spec.descriptionEn ? String(spec.descriptionEn).slice(0, 500) : null,
      kind: spec.kind || "AUTO",
      sourceType: spec.sourceType || null,
      sourceId: spec.sourceId || null,
      event: spec.event || null,
      autoGenerated: (spec.kind || "AUTO") !== "MANUAL" && (spec.kind || "AUTO") !== "OPENING",
      reversalOfId: spec.reversalOfId || null,
      createdByUserId: spec.createdByUserId || userId || null,
      approvedByUserId: spec.approvedByUserId || null,
      approvedAt: spec.approvedAt || null,
      submittedByUserId: spec.submittedByUserId || null,
      submittedAt: spec.submittedAt || null,
    };
    if (!resolved.length) {
      if (!key) throw new LedgerError("LEDGER_EMPTY", "A journal needs at least one amount");
      entries.push({ ...base, entryDate: eventDate, status: "NIL", totalDebit: 0, totalCredit: 0 });
      out.push({ spec, id, status: "NIL" });
      continue;
    }
    if (resolved.length < 2) throw new LedgerError("LEDGER_UNBALANCED", "A journal needs a debit and a credit");
    let period;
    let entryDate;
    if (spec.strictPeriod) {
      period = await per.strict(eventDate);
      if (period.status !== "OPEN") {
        throw new LedgerError("LEDGER_PERIOD_CLOSED", `The period ${period.year}-${String(period.month).padStart(2, "0")} is ${period.status.toLowerCase()}`, { year: period.year, month: period.month, status: period.status });
      }
      entryDate = eventDate;
    } else {
      ({ period, entryDate } = await per.resolve(eventDate));
    }
    entries.push({ ...base, entryDate, periodId: period.id, status: "POSTED", totalDebit: t.debit, totalCredit: t.credit });
    resolved.forEach((l, i) => {
      lines.push({
        id: newId("cjl"),
        organizationId: orgId,
        journalEntryId: id,
        accountId: l.accountId,
        lineNo: i + 1,
        debit: l.debit,
        credit: l.credit,
        branchId: l.branchId || null,
        customerId: l.customerId || null,
        supplierId: l.supplierId || null,
        channel: l.channel || null,
        documentRef: l.documentRef || null,
        memo: l.memo ? String(l.memo).slice(0, 300) : null,
      });
    });
    audits.push({
      id: newId("cpa"),
      organizationId: orgId,
      journalEntryId: id,
      kind: base.kind,
      sourceType: base.sourceType,
      sourceId: base.sourceId,
      event: base.event,
      entryDate,
      eventDate,
      periodId: period.id,
      totalDebit: t.debit,
      totalCredit: t.credit,
      lineCount: resolved.length,
      userId: base.approvedByUserId || base.createdByUserId || null,
    });
    out.push({ spec, id, status: "POSTED", entryDate, periodId: period.id, totals: t, lines: resolved });
  }
  if (entries.length) {
    // createManyAndReturn (not createMany) so the demo loader's tracker records the rows.
    const created = await tx.journalEntry.createManyAndReturn({ data: entries, select: { id: true, number: true } });
    const numbers = new Map(created.map((r) => [r.id, r.number]));
    for (const o of out) if (o.id) o.number = numbers.get(o.id) || null;
    for (const a of audits) a.number = numbers.get(a.journalEntryId) || null;
  }
  if (lines.length) await tx.journalLine.createMany({ data: lines });
  if (audits.length) await tx.postingAudit.createMany({ data: audits });
  return out;
}

/**
 * Mirror lines of a posted journal (debits become credits), for reversals. The dimensions stay.
 */
export function mirrorLines(lines) {
  return lines.map((l) => ({
    accountId: l.accountId,
    debit: l.credit,
    credit: l.debit,
    branchId: l.branchId,
    customerId: l.customerId,
    supplierId: l.supplierId,
    channel: l.channel,
    documentRef: l.documentRef,
    memo: l.memo,
  }));
}

/**
 * Reverses a posted journal on `date` (default: its own event date, so a cancelled sale drops out
 * of the same day as in Finance). A journal can be reversed once (unique reversalOfId). The
 * reversal is keyed (sourceType, sourceId, event) when given, so an automatic reversal is idempotent.
 */
export async function reverseJournal(tx, orgId, journalId, { date = null, userId = null, event = null, sourceType, sourceId, description, descriptionEn, strictPeriod = false, periods = null, accounts = null } = {}) {
  const original = await tx.journalEntry.findFirst({
    where: { id: journalId, organizationId: orgId },
    include: { lines: { orderBy: { lineNo: "asc" } }, reversedBy: { select: { id: true } } },
  });
  if (!original) throw new LedgerError("JOURNAL_NOT_FOUND", "Journal not found");
  if (original.status !== "POSTED") throw new LedgerError("JOURNAL_NOT_POSTED", "Only a posted journal can be reversed");
  if (original.reversedBy) throw new LedgerError("JOURNAL_ALREADY_REVERSED", "This journal is already reversed");
  if (original.reversalOfId) throw new LedgerError("JOURNAL_IS_REVERSAL", "A reversal cannot be reversed; post a new journal instead");
  const [res] = await postJournals(
    tx,
    orgId,
    [
      {
        sourceType: sourceType !== undefined ? sourceType : original.sourceType,
        sourceId: sourceId !== undefined ? sourceId : original.sourceId,
        event: event || (original.sourceType ? `REV:${original.id}` : null),
        kind: "REVERSAL",
        eventDate: date || original.eventDate || original.entryDate,
        branchId: original.branchId,
        description: description || `عكس ${original.number || ""}: ${original.description}`.slice(0, 500),
        descriptionEn: descriptionEn || `Reversal of ${original.number || ""}: ${original.descriptionEn || original.description}`.slice(0, 500),
        reversalOfId: original.id,
        createdByUserId: userId,
        approvedByUserId: userId,
        approvedAt: userId ? new Date() : null,
        strictPeriod,
        lines: mirrorLines(original.lines),
      },
    ],
    { userId, periods, accounts },
  );
  return res;
}
