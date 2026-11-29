/**
 * fix-gl phase 2: customer and supplier ledgers from the general ledger.
 *  - customers: AR (customer accounts), AR_SO (sales orders / B2B), COD_RECEIVABLE and
 *    CUSTOMER_DEPOSITS (credit), by the customer dimension; balance = debit − credit (owed to us);
 *  - suppliers: AP less SUPPLIER_PREPAY, by the supplier dimension; balance = credit − debit (we owe).
 * Statement: opening, every movement with its document reference, running balance.
 * Aging as of a date: open items per document (documentRef SO: / BILL: / SALE: / PO: …; a charge
 * without a reference is its own item); settlements without a document and over-paid documents are
 * applied to the oldest items first (FIFO). Age by the document's due date where payment terms
 * exist (supplier bill due date, sales-order installments / terms, supplier terms), else by its
 * date. Buckets: current (not due), 1–30, 31–60, 61–90, over 90 days. Totals tie to the control
 * accounts (tieOut).
 */
import { prisma } from "../prisma.js";
import { qatarDayKey, qatarDayStart } from "../qatarTime.js";
import { dayRange } from "./statements.js";

const DAY = 86400000;
export const PARTY_ACCOUNTS = {
  customer: ["AR", "AR_SO", "COD_RECEIVABLE", "CUSTOMER_DEPOSITS"],
  supplier: ["AP", "SUPPLIER_PREPAY"],
};
export const BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "d90plus"];

const col = (party) => (party === "supplier" ? "supplierId" : "customerId");
const sgn = (party) => (party === "supplier" ? -1 : 1);

async function accountsFor(db, orgId, party) {
  return db.account.findMany({ where: { organizationId: orgId, systemKey: { in: PARTY_ACCOUNTS[party] } }, select: { id: true, code: true, name: true, nameEn: true, systemKey: true } });
}

export async function partyNames(db, orgId, party, ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  if (party === "supplier") {
    const rows = await db.supplier.findMany({ where: { organizationId: orgId, id: { in: list } }, select: { id: true, name: true, paymentTermsDays: true } });
    return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, nameEn: r.name, paymentTermsDays: r.paymentTermsDays }]));
  }
  const rows = await db.customer.findMany({ where: { organizationId: orgId, id: { in: list } }, select: { id: true, name: true, companyName: true, phone: true } });
  return new Map(rows.map((r) => [r.id, { id: r.id, name: r.companyName ? `${r.companyName} (${r.name})` : r.name, nameEn: r.companyName ? `${r.companyName} (${r.name})` : r.name, phone: r.phone }]));
}

/** Statement of one customer / supplier for [fromDay, toDay]. Amounts in dirhams, natural sign. */
export async function partyStatement(orgId, party, partyId, { fromDay, toDay }, db = prisma) {
  const accounts = await accountsFor(db, orgId, party);
  const ids = accounts.map((a) => a.id);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const { from, to } = dayRange(fromDay, toDay);
  const s = sgn(party);
  const where = { organizationId: orgId, accountId: { in: ids }, [col(party)]: partyId };
  const before = await db.journalLine.aggregate({ where: { ...where, journalEntry: { status: "POSTED", entryDate: { lt: from } } }, _sum: { debit: true, credit: true } });
  let running = s * (Number(before._sum.debit || 0) - Number(before._sum.credit || 0));
  const opening = running;
  const lines = await db.journalLine.findMany({
    where: { ...where, journalEntry: { status: "POSTED", entryDate: { gte: from, lt: to } } },
    include: { journalEntry: { select: { id: true, number: true, entryDate: true, eventDate: true, description: true, descriptionEn: true } } },
    orderBy: [{ journalEntry: { entryDate: "asc" } }, { journalEntry: { createdAt: "asc" } }, { lineNo: "asc" }],
    take: 20000,
  });
  let charges = 0;
  let settlements = 0;
  const rows = lines.map((l) => {
    const v = s * (l.debit - l.credit);
    running += v;
    if (v > 0) charges += v;
    else settlements -= v;
    const a = byId.get(l.accountId);
    return {
      id: l.id,
      journalId: l.journalEntryId,
      number: l.journalEntry.number,
      entryDate: l.journalEntry.entryDate,
      eventDate: l.journalEntry.eventDate,
      description: l.journalEntry.description,
      descriptionEn: l.journalEntry.descriptionEn || l.journalEntry.description,
      account: { code: a.code, name: a.name, nameEn: a.nameEn || a.name, systemKey: a.systemKey },
      documentRef: l.documentRef,
      charge: v > 0 ? v : 0,
      settlement: v < 0 ? -v : 0,
      balance: running,
    };
  });
  const names = await partyNames(db, orgId, party, [partyId]);
  return { party, partyId, partyName: names.get(partyId) || null, from: fromDay, to: toDay, opening, charges, settlements, closing: running, rows };
}

function bucketOf(ageDays) {
  if (ageDays <= 0) return "current";
  if (ageDays <= 30) return "d1_30";
  if (ageDays <= 60) return "d31_60";
  if (ageDays <= 90) return "d61_90";
  return "d90plus";
}

const dayIndex = (date) => Math.floor((new Date(date).getTime() + 3 * 3600000) / DAY);

/** Due dates for documents: Map(documentRef -> Date). */
async function dueDates(db, orgId, party, refs) {
  const out = new Map();
  const ids = (prefix) => [...refs].filter((r) => r && r.startsWith(prefix)).map((r) => r.slice(prefix.length));
  if (party === "supplier") {
    const bills = ids("BILL:");
    if (bills.length) {
      for (const b of await db.supplierBill.findMany({ where: { organizationId: orgId, id: { in: bills } }, select: { id: true, dueDate: true } })) {
        if (b.dueDate) out.set(`BILL:${b.id}`, new Date(`${b.dueDate.toISOString().slice(0, 10)}T09:00:00Z`));
      }
    }
    return out;
  }
  const orders = ids("SO:");
  if (orders.length) {
    const rows = await db.salesOrder.findMany({ where: { organizationId: orgId, id: { in: orders } }, select: { id: true, paymentTermsDays: true, installments: { select: { dueDate: true, amount: true, amountPaid: true }, orderBy: { seq: "asc" } } } });
    for (const o of rows) {
      const open = o.installments.find((i) => i.amountPaid < i.amount) || o.installments[o.installments.length - 1];
      if (open) out.set(`SO:${o.id}`, new Date(`${open.dueDate.toISOString().slice(0, 10)}T09:00:00Z`));
      else if (o.paymentTermsDays != null) out.set(`SO:${o.id}`, { termsDays: o.paymentTermsDays });
    }
  }
  return out;
}

/**
 * Aging of every customer / supplier as of a Qatar day. basis "due" (default) or "document".
 * Returns { rows: [{ partyId, name, total, buckets, items }], totals, tieOut }.
 */
export async function aging(orgId, party, { asOfDay = qatarDayKey(), basis = "due", partyId = null, withItems = false } = {}, db = prisma) {
  const accounts = await accountsFor(db, orgId, party);
  const ids = accounts.map((a) => a.id);
  const end = new Date(qatarDayStart(asOfDay).getTime() + DAY);
  const asOfIdx = dayIndex(new Date(qatarDayStart(asOfDay).getTime() + 12 * 3600000));
  const c = col(party);
  const s = sgn(party);
  const lines = ids.length
    ? await db.$queryRawUnsafe(
        `SELECT l.id, l."${c}" AS p, l."documentRef" AS ref, l.debit, l.credit, l."accountId" AS a, COALESCE(j."eventDate", j."entryDate") AS at, j.number
         FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId"
         WHERE l."organizationId" = $1 AND l."accountId" = ANY($2::text[]) AND j.status = 'POSTED' AND j."entryDate" < $3 ${partyId ? `AND l."${c}" = $4` : ""}
         ORDER BY at, l.id`,
        orgId,
        ids,
        end,
        ...(partyId ? [partyId] : []),
      )
    : [];
  const refs = new Set(lines.map((l) => l.ref).filter(Boolean));
  const due = basis === "due" ? await dueDates(db, orgId, party, refs) : new Map();
  const names = await partyNames(db, orgId, party, lines.map((l) => l.p));
  const parties = new Map();
  for (const l of lines) {
    const k = l.p || "";
    if (!parties.has(k)) parties.set(k, { docs: new Map(), pool: 0 });
    const P = parties.get(k);
    const v = s * (Number(l.debit) - Number(l.credit));
    if (l.ref) {
      if (!P.docs.has(l.ref)) P.docs.set(l.ref, { ref: l.ref, amount: 0, date: null, first: l.at, number: l.number });
      const d = P.docs.get(l.ref);
      d.amount += v;
      if (v > 0 && !d.date) {
        d.date = l.at;
        d.number = l.number;
      }
    } else if (v > 0) {
      P.docs.set(`L:${l.id}`, { ref: null, amount: v, date: l.at, first: l.at, number: l.number });
    } else {
      P.pool += v;
    }
  }
  const rows = [];
  const totals = { total: 0, ...Object.fromEntries(BUCKETS.map((b) => [b, 0])) };
  for (const [k, P] of parties) {
    const info = names.get(k) || null;
    const docs = [...P.docs.values()];
    let credit = -P.pool;
    for (const d of docs) {
      d.date = d.date || d.first;
      const dd = due.get(d.ref);
      if (dd instanceof Date) d.due = dd;
      else if (dd?.termsDays != null) d.due = new Date(new Date(d.date).getTime() + dd.termsDays * DAY);
      else if (party === "supplier" && basis === "due" && info?.paymentTermsDays != null) d.due = new Date(new Date(d.date).getTime() + info.paymentTermsDays * DAY);
      else d.due = basis === "due" ? d.date : d.date;
      if (d.amount < 0) {
        credit += -d.amount;
        d.amount = 0;
      }
    }
    docs.sort((a, b) => new Date(a.due) - new Date(b.due) || new Date(a.date) - new Date(b.date));
    for (const d of docs) {
      if (!credit) break;
      const used = Math.min(credit, d.amount);
      d.amount -= used;
      credit -= used;
    }
    const buckets = Object.fromEntries(BUCKETS.map((b) => [b, 0]));
    const items = [];
    for (const d of docs) {
      if (!d.amount) continue;
      const age = asOfIdx - dayIndex(d.due);
      const b = bucketOf(age);
      buckets[b] += d.amount;
      items.push({ ref: d.ref, number: d.number, date: d.date, due: d.due, ageDays: age, bucket: b, amount: d.amount });
    }
    if (credit) {
      buckets.current -= credit;
      items.push({ ref: null, number: null, date: null, due: null, ageDays: 0, bucket: "current", amount: -credit, unapplied: true });
    }
    const total = BUCKETS.reduce((x, b) => x + buckets[b], 0);
    if (!total && !items.length) continue;
    rows.push({ partyId: k || null, name: info?.name || null, nameEn: info?.nameEn || null, total, buckets, ...(withItems ? { items } : {}) });
    totals.total += total;
    for (const b of BUCKETS) totals[b] += buckets[b];
  }
  rows.sort((a, b) => b.total - a.total || String(a.name).localeCompare(String(b.name)));
  // Tie-out: the control accounts' balances at the date (separate sum) = the aging total.
  const ctrl = ids.length && !partyId
    ? await db.$queryRawUnsafe(
        `SELECT l."accountId" AS a, (COALESCE(SUM(l.debit), 0) - COALESCE(SUM(l.credit), 0))::bigint AS bal
         FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId"
         WHERE l."organizationId" = $1 AND l."accountId" = ANY($2::text[]) AND j.status = 'POSTED' AND j."entryDate" < $3 GROUP BY 1`,
        orgId,
        ids,
        end,
      )
    : [];
  const control = accounts.map((a) => ({ code: a.code, name: a.name, nameEn: a.nameEn || a.name, systemKey: a.systemKey, balance: s * Number(ctrl.find((r) => r.a === a.id)?.bal || 0) }));
  const controlTotal = control.reduce((x, a) => x + a.balance, 0);
  const unassigned = rows.find((r) => !r.partyId)?.total || 0;
  return {
    party,
    asOf: asOfDay,
    basis,
    rows,
    totals,
    tieOut: partyId ? null : { control, controlTotal, subledgerTotal: totals.total, unassigned, ok: controlTotal === totals.total },
  };
}
