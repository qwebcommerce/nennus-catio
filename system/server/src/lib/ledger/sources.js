/**
 * fix-gl: automatic journals, one handler per operational source. Each handler has
 *  - pending(): SQL parts (UNION ALL) returning (t, id, ev, at) for records whose journal for that
 *    event is missing — the operational tables themselves are the outbox, so a failed or skipped
 *    post is always found again by the next run (request hook, daily repair, backfill);
 *  - load(tx, ids): the rows;
 *  - build(item, row, ctx): journal specs (lib/ledger/engine.js).
 *
 * The recognition rules are exactly Finance's (lib/financeData.js, lib/financeExtras.js); see the
 * posting rules table in docs/testing/accounting-core.md. Amounts are whole dirhams.
 */
import { d, lineAmount, shareOf } from "../money.js";
import { mirrorLines } from "./engine.js";
import { depreciationSpec } from "./assets.js";

// ---------------------------------------------------------------- helpers

/** Money account for a payment method (till, gateway, staff-recorded). */
export function tenderKey(method, fallback = null) {
  const m = String(method || "").toUpperCase();
  if (m === "CASH" || m === "ON_DELIVERY") return "CASH";
  if (m === "CARD" || m === "ONLINE") return "CARD_CLEARING";
  if (m === "FAWRAN" || m === "PAYMENT_LINK") return "FAWRAN_CLEARING";
  if (m === "BANK" || m === "BANK_TRANSFER") return "BANK";
  return fallback;
}

function parseSplits(splits) {
  if (typeof splits === "string") {
    try {
      return JSON.parse(splits);
    } catch {
      return [];
    }
  }
  return Array.isArray(splits) ? splits : [];
}

/** Money taken for a sale by account key (same amounts as Finance's takenByTender). */
export function saleTenders(sale) {
  const out = new Map();
  const add = (key, amount) => {
    if (!key || !amount) return;
    out.set(key, (out.get(key) || 0) + amount);
  };
  if (sale.paymentMethod === "SPLIT") {
    for (const row of parseSplits(sale.paymentSplits)) add(tenderKey(row?.method), d(row?.amount));
  } else {
    add(tenderKey(sale.paymentMethod), d(sale.amountPaid));
  }
  return out;
}

const CHANNEL_REVENUE = {
  IN_STORE: "REVENUE_IN_STORE",
  VAN: "REVENUE_VAN",
  WEBSITE: "REVENUE_WEBSITE",
  SALES_ORDER: "REVENUE_SALES_ORDER",
  GROOMING: "REVENUE_GROOMING",
  RELOCATION: "REVENUE_RELOCATION",
};

const COUNTED_SALE_SQL = `s."invoiceStatus" <> 'CANCELLED' AND (s."webStatus" IS NULL OR s."webStatus" NOT IN ('CANCELLED', 'PENDING_PAYMENT'))`;

function isCounted(sale) {
  if (!sale) return true;
  if (sale.invoiceStatus === "CANCELLED") return false;
  return !(sale.webStatus === "CANCELLED" || sale.webStatus === "PENDING_PAYMENT");
}

/** NOT EXISTS a journal for (type, id, event). `ev` is SQL (a literal like 'SALE' or an expression). */
const np = (type, idExpr, ev) =>
  `NOT EXISTS (SELECT 1 FROM "JournalEntry" j WHERE j."organizationId" = $1 AND j."sourceType" = '${type}' AND j."sourceId" = ${idExpr} AND j."event" = ${ev})`;
const posted = (type, idExpr, ev) =>
  `EXISTS (SELECT 1 FROM "JournalEntry" j WHERE j."organizationId" = $1 AND j."sourceType" = '${type}' AND j."sourceId" = ${idExpr} AND j."event" = ${ev} AND j.status = 'POSTED')`;

const ref = (row) => row?.reference || row?.invoiceNumber || (row?.id ? row.id.slice(-8).toUpperCase() : "");

/** Reversal specs for every active (posted, not reversed, not itself a reversal) journal of a source. */
async function activeJournals(ctx, sourceType, sourceId, { kind = "AUTO" } = {}) {
  return ctx.tx.journalEntry.findMany({
    where: { organizationId: ctx.orgId, sourceType, sourceId, status: "POSTED", reversalOfId: null, reversedBy: { is: null }, ...(kind ? { kind } : {}) },
    include: { lines: { orderBy: { lineNo: "asc" } } },
    orderBy: { createdAt: "asc" },
  });
}

function reversalSpec(j, { sourceType, sourceId, event, eventDate, ar, en }) {
  return {
    sourceType,
    sourceId,
    event,
    kind: "REVERSAL",
    eventDate: eventDate || j.eventDate || j.entryDate,
    branchId: j.branchId,
    reversalOfId: j.id,
    description: `${ar} — عكس ${j.number || ""}`.trim(),
    descriptionEn: `${en} — reversal of ${j.number || ""}`.trim(),
    lines: mirrorLines(j.lines),
  };
}

// ---------------------------------------------------------------- handlers

export const SOURCES = {};

// Till, van and website sales (Sale rows). Revenue = sale total (net of every discount; coupon
// discounts are posted gross: revenue + coupon, coupon discounts debit). Cost of the paid lines to
// cost of goods, free lines to complimentary. A sale counts once it is not cancelled and not
// waiting for payment (a website order posts when its payment is confirmed, dated when it was
// placed, as Finance dates it). A later cancellation reverses it on the same date.
SOURCES.TILL_SALE = {
  pending: () => [
    `SELECT 'TILL_SALE'::text AS t, s.id AS id, 'SALE'::text AS ev, s."createdAt" AS at FROM "Sale" s JOIN "Branch" b ON b.id = s."branchId"
      WHERE b."organizationId" = $1 AND ${COUNTED_SALE_SQL} AND ${np("TILL_SALE", "s.id", "'SALE'")}`,
    `SELECT 'TILL_SALE'::text, s.id, 'CANCEL'::text, s."createdAt" FROM "Sale" s JOIN "Branch" b ON b.id = s."branchId"
      WHERE b."organizationId" = $1 AND NOT (${COUNTED_SALE_SQL}) AND ${posted("TILL_SALE", "s.id", "'SALE'")} AND ${np("TILL_SALE", "s.id", "'CANCEL'")}`,
    // fix-sh: an edited sale (revision n) reverses its active journals and posts the new figures (EDIT:n).
    `SELECT 'TILL_SALE'::text, s.id, 'EDIT:' || s.revision::text, s."createdAt" FROM "Sale" s JOIN "Branch" b ON b.id = s."branchId"
      WHERE b."organizationId" = $1 AND s.revision > 0 AND ${COUNTED_SALE_SQL} AND ${posted("TILL_SALE", "s.id", "'SALE'")} AND ${np("TILL_SALE", "s.id", "'EDIT:' || s.revision::text")}`,
  ],
  load: (tx, ids) =>
    tx.sale.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, reference: true, invoiceNumber: true, createdAt: true, branchId: true, customerId: true, orderChannel: true,
        total: true, amountPaid: true, paymentMethod: true, paymentSplits: true, couponDiscountAmount: true,
        invoiceStatus: true, webStatus: true, revision: true,
        items: { select: { costAmount: true, isFree: true } },
      },
    }),
  async build(item, sale, ctx) {
    // fix-sh: edit of a posted sale — reverse what is active, then post the sale as it is now.
    let edit = null;
    if (String(item.ev).startsWith("EDIT:")) {
      const active = await activeJournals(ctx, "TILL_SALE", sale.id);
      edit = active.map((j) =>
        reversalSpec(j, { sourceType: "TILL_SALE", sourceId: sale.id, event: `${item.ev}:REV:${j.id}`, ar: `تعديل بيع ${ref(sale)}`, en: `Sale ${ref(sale)} edited` }),
      );
    }
    if (item.ev === "CANCEL") {
      const active = await activeJournals(ctx, "TILL_SALE", sale.id);
      const specs = active.map((j, i) =>
        reversalSpec(j, { sourceType: "TILL_SALE", sourceId: sale.id, event: i === 0 ? "CANCEL" : `CANCEL:${j.id}`, ar: `إلغاء بيع ${ref(sale)}`, en: `Sale ${ref(sale)} cancelled` }),
      );
      return specs.length ? specs : [{ sourceType: "TILL_SALE", sourceId: sale.id, event: "CANCEL", eventDate: sale.createdAt, description: "-", lines: [] }];
    }
    const channel = sale.orderChannel || "IN_STORE";
    const branchId = sale.branchId;
    const total = d(sale.total);
    const coupon = d(sale.couponDiscountAmount);
    const lines = [];
    let taken = 0;
    for (const [key, amount] of saleTenders(sale)) {
      lines.push({ key, debit: amount, branchId, customerId: sale.customerId, memo: sale.paymentMethod });
      taken += amount;
    }
    const due = total - taken;
    if (due > 0) {
      lines.push({
        key: sale.paymentMethod === "ON_DELIVERY" ? "COD_RECEIVABLE" : "AR",
        debit: due,
        branchId,
        customerId: sale.customerId,
        documentRef: `SALE:${sale.id}`,
      });
    } else if (due < 0) {
      // More money than the bill (never written by the till); keep the books balanced and visible.
      lines.push({ key: "SUSPENSE", credit: -due, branchId, memo: "Paid more than the sale total" });
    }
    lines.push({ key: CHANNEL_REVENUE[channel] || "REVENUE_IN_STORE", credit: total + coupon, branchId, channel, customerId: sale.customerId });
    if (coupon) lines.push({ key: "SALES_DISCOUNTS", debit: coupon, branchId, channel, memo: "Coupon" });
    let cogs = 0;
    let free = 0;
    for (const it of sale.items) {
      if (it.isFree) free += d(it.costAmount);
      else cogs += d(it.costAmount);
    }
    if (cogs) lines.push({ key: "COGS", debit: cogs, branchId, channel });
    if (free) lines.push({ key: "COMPLIMENTARY", debit: free, branchId, channel });
    if (cogs + free) lines.push({ key: "INVENTORY", credit: cogs + free, branchId });
    const site = channel === "WEBSITE";
    const spec = {
      sourceType: "TILL_SALE",
      sourceId: sale.id,
      event: edit ? item.ev : "SALE",
      eventDate: sale.createdAt,
      branchId,
      description: `${site ? "طلب موقع" : "بيع"} ${ref(sale)}${edit ? " (معدّل)" : ""}`,
      descriptionEn: `${site ? "Website order" : "Sale"} ${ref(sale)}${edit ? " (edited)" : ""}`,
      lines,
    };
    return edit ? [...edit, spec] : [spec];
  },
};

function refundChannel(refund) {
  if (refund.sale?.orderChannel) return refund.sale.orderChannel;
  return refund.branch?.kind === "VAN" ? "VAN" : "IN_STORE";
}

// Till and website refunds (Refund rows), dated when refunded. Money out by the refund's method
// (older rows: in proportion to the sale's tenders, as Finance splits them); restocked goods come
// back into stock at the cost on the refund line.
SOURCES.REFUND = {
  pending: () => [
    `SELECT 'REFUND'::text, r.id, 'REFUND'::text, r."createdAt" FROM "Refund" r JOIN "Branch" b ON b.id = r."branchId" LEFT JOIN "Sale" s ON s.id = r."saleId"
      WHERE b."organizationId" = $1 AND (s.id IS NULL OR (${COUNTED_SALE_SQL})) AND ${np("REFUND", "r.id", "'REFUND'")}`,
    `SELECT 'REFUND'::text, r.id, 'CANCEL'::text, r."createdAt" FROM "Refund" r JOIN "Branch" b ON b.id = r."branchId" JOIN "Sale" s ON s.id = r."saleId"
      WHERE b."organizationId" = $1 AND NOT (${COUNTED_SALE_SQL}) AND ${posted("REFUND", "r.id", "'REFUND'")} AND ${np("REFUND", "r.id", "'CANCEL'")}`,
  ],
  load: (tx, ids) =>
    tx.refund.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, createdAt: true, total: true, branchId: true, saleId: true, method: true, gatewayRefundId: true,
        branch: { select: { kind: true } },
        sale: { select: { id: true, reference: true, invoiceNumber: true, orderChannel: true, customerId: true, paymentMethod: true, paymentSplits: true, amountPaid: true, total: true, invoiceStatus: true, webStatus: true } },
        items: { select: { costAmount: true } },
      },
    }),
  async build(item, refund, ctx) {
    const label = ref(refund.sale) || refund.id.slice(-8).toUpperCase();
    if (item.ev === "CANCEL") {
      const active = await activeJournals(ctx, "REFUND", refund.id);
      const specs = active.map((j, i) => reversalSpec(j, { sourceType: "REFUND", sourceId: refund.id, event: i === 0 ? "CANCEL" : `CANCEL:${j.id}`, ar: `إلغاء بيع ${label}`, en: `Sale ${label} cancelled` }));
      return specs.length ? specs : [{ sourceType: "REFUND", sourceId: refund.id, event: "CANCEL", eventDate: refund.createdAt, description: "-", lines: [] }];
    }
    const channel = refundChannel(refund);
    const branchId = refund.branchId;
    const total = d(refund.total);
    const customerId = refund.sale?.customerId || null;
    const lines = [{ key: "SALES_RETURNS", debit: total, branchId, channel, customerId }];
    const methodKey = refund.gatewayRefundId ? "CARD_CLEARING" : tenderKey(refund.method);
    if (methodKey) {
      lines.push({ key: methodKey, credit: total, branchId, memo: refund.method || "gateway" });
    } else if (!refund.sale) {
      lines.push({ key: "CASH", credit: total, branchId });
    } else {
      // Finance's split (refundByTender): in proportion to what the sale took by tender.
      const taken = saleTenders(refund.sale);
      const takenTotal = [...taken.values()].reduce((a, b) => a + b, 0);
      if (takenTotal <= 0) lines.push({ key: "CARD_CLEARING", credit: total, branchId });
      else {
        let left = total;
        const keys = [...taken.keys()];
        keys.forEach((key, i) => {
          const part = i === keys.length - 1 ? left : shareOf(total, taken.get(key), takenTotal);
          left -= part;
          lines.push({ key, credit: part, branchId });
        });
      }
    }
    const back = refund.items.reduce((s, it) => s + d(it.costAmount), 0);
    if (back) {
      lines.push({ key: "INVENTORY", debit: back, branchId });
      lines.push({ key: "COGS", credit: back, branchId, channel });
    }
    return [{
      sourceType: "REFUND",
      sourceId: refund.id,
      event: "REFUND",
      eventDate: refund.createdAt,
      branchId,
      description: `استرداد ${label}`,
      descriptionEn: `Refund ${label}`,
      lines,
    }];
  },
};

// Grooming bookings and relocation quotes (Payment rows): income when captured (REJECTED counts:
// it came in and went back through its refund row), refunds once captured. A payment under REVIEW
// posts nothing until staff resolve it. Coupons are posted gross (Finance revenue is the net amount).
SOURCES.SERVICE_PAYMENT = {
  pending: () => [
    `SELECT 'SERVICE_PAYMENT'::text, p.id, 'PAY'::text, p."createdAt" FROM "Payment" p
      WHERE p."organizationId" = $1 AND (p."appointmentId" IS NOT NULL OR p."relocationRequestId" IS NOT NULL)
        AND ((p.kind = 'PAYMENT' AND p.status IN ('CAPTURED', 'REJECTED')) OR (p.kind = 'REFUND' AND p.status = 'CAPTURED'))
        AND ${np("SERVICE_PAYMENT", "p.id", "'PAY'")}`,
  ],
  load: (tx, ids) =>
    tx.payment.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, kind: true, method: true, status: true, amount: true, couponDiscount: true, createdAt: true, appointmentId: true, relocationRequestId: true,
        appointment: { select: { reference: true, branchId: true, customerId: true } },
        relocationRequest: { select: { reference: true, customerId: true } },
      },
    }),
  async build(item, p) {
    const channel = p.appointmentId ? "GROOMING" : "RELOCATION";
    const parent = p.appointment || p.relocationRequest;
    const branchId = p.appointment?.branchId || null;
    const customerId = parent?.customerId || null;
    const amount = d(p.amount);
    const money = tenderKey(p.method, "CARD_CLEARING");
    const label = parent?.reference || (p.appointmentId || p.relocationRequestId || "").slice(-8).toUpperCase();
    const lines = [];
    if (p.kind === "REFUND") {
      lines.push({ key: "SALES_RETURNS", debit: amount, branchId, channel, customerId });
      lines.push({ key: money, credit: amount, branchId, memo: p.method });
    } else {
      const coupon = d(p.couponDiscount);
      lines.push({ key: money, debit: amount, branchId, customerId, memo: p.method });
      lines.push({ key: CHANNEL_REVENUE[channel], credit: amount + coupon, branchId, channel, customerId });
      if (coupon) lines.push({ key: "SALES_DISCOUNTS", debit: coupon, branchId, channel, memo: "Coupon" });
    }
    const what = channel === "GROOMING" ? ["تجميل", "Grooming"] : ["نقل حيوانات", "Relocation"];
    return [{
      sourceType: "SERVICE_PAYMENT",
      sourceId: p.id,
      event: "PAY",
      eventDate: p.createdAt,
      branchId,
      description: `${p.kind === "REFUND" ? "استرداد" : "دفعة"} ${what[0]} ${label}`,
      descriptionEn: `${what[1]} ${p.kind === "REFUND" ? "refund" : "payment"} ${label}`,
      lines,
    }];
  },
};

// Customer account (credit) ledger: confirmed collections (awaiting / rejected post nothing),
// manual balance adjustments and customer opening balances, and the credit a driver puts on the
// account for a till sale paid on delivery. Ordinary sale credits are already in the sale journal.
SOURCES.CUSTOMER_LEDGER = {
  pending: () => [
    `SELECT 'CUSTOMER_LEDGER'::text, l.id, 'POST'::text, l."createdAt" FROM "CustomerAccountLedger" l LEFT JOIN "Sale" s ON s.id = l."saleId"
      WHERE l."organizationId" = $1 AND (
        (l."entryType" = 'PAYMENT' AND l."confirmStatus" = 'CONFIRMED')
        OR (l."entryType" = 'ADJUSTMENT' AND l.amount <> 0 AND (l.note IS NULL OR l.note NOT LIKE 'GL:%'))
        OR (l."entryType" = 'SALE_CREDIT' AND (s.id IS NULL OR s."paymentMethod" = 'ON_DELIVERY'))
      ) AND ${np("CUSTOMER_LEDGER", "l.id", "'POST'")}`,
  ],
  load: (tx, ids) =>
    tx.customerAccountLedger.findMany({
      where: { id: { in: ids } },
      select: { id: true, entryType: true, amount: true, paymentMethod: true, note: true, createdAt: true, branchId: true, customerId: true, saleId: true, sale: { select: { reference: true, invoiceNumber: true, paymentMethod: true } }, customer: { select: { name: true } } },
    }),
  async build(item, l) {
    const amount = d(l.amount);
    const branchId = l.branchId;
    const customerId = l.customerId;
    const who = l.customer?.name || "";
    let lines;
    let ar;
    let en;
    if (l.entryType === "PAYMENT") {
      const paid = Math.abs(amount);
      lines = [
        { key: tenderKey(l.paymentMethod, "CASH"), debit: paid, branchId, customerId, memo: l.paymentMethod },
        { key: "AR", credit: paid, branchId, customerId },
      ];
      ar = `تحصيل من حساب ${who}`;
      en = `Account collection ${who}`;
    } else if (l.entryType === "SALE_CREDIT") {
      lines = [
        { key: "AR", debit: amount, branchId, customerId, documentRef: l.saleId ? `SALE:${l.saleId}` : null },
        { key: l.saleId ? "COD_RECEIVABLE" : "CUSTOMER_ADJUSTMENTS", credit: amount, branchId, customerId },
      ];
      ar = `ذمة على الحساب ${ref(l.sale)} ${who}`.trim();
      en = `Put on account ${ref(l.sale)} ${who}`.trim();
    } else {
      const opening = String(l.note || "").trim().toLowerCase() === "opening balance";
      lines = [
        { key: "AR", debit: amount, branchId, customerId },
        { key: opening ? "OPENING_EQUITY" : "CUSTOMER_ADJUSTMENTS", credit: amount, branchId, customerId },
      ];
      ar = `${opening ? "رصيد افتتاحي" : "تسوية رصيد"} ${who}`;
      en = `${opening ? "Opening balance" : "Balance adjustment"} ${who}`;
    }
    return [{ sourceType: "CUSTOMER_LEDGER", sourceId: l.id, event: "POST", eventDate: l.createdAt, branchId, description: ar, descriptionEn: en, lines }];
  },
};

// Sales-order / B2B payments, confirmed only, dated when received: first against what the order
// already owes for delivered goods (AR), the rest is a customer deposit until delivery.
SOURCES.SO_PAYMENT = {
  pending: () => [
    `SELECT 'SO_PAYMENT'::text, p.id, 'POST'::text, p."paidAt" FROM "SalesOrderPayment" p JOIN "SalesOrder" o ON o.id = p."orderId"
      WHERE o."organizationId" = $1 AND p."confirmStatus" = 'CONFIRMED' AND ${np("SO_PAYMENT", "p.id", "'POST'")}`,
  ],
  load: (tx, ids) =>
    tx.salesOrderPayment.findMany({
      where: { id: { in: ids } },
      select: { id: true, amount: true, method: true, paidAt: true, branchId: true, orderId: true, order: { select: { reference: true, dnReference: true, customerId: true } } },
    }),
  async build(item, p, ctx) {
    const amount = d(p.amount);
    const doc = `SO:${p.orderId}`;
    const customerId = p.order.customerId;
    const owed = Math.max(0, await ctx.docBalance("AR_SO", doc));
    const toAr = Math.min(amount, owed);
    const lines = [
      { key: tenderKey(p.method, "BANK"), debit: amount, branchId: p.branchId, customerId, memo: p.method },
      { key: "AR_SO", credit: toAr, branchId: p.branchId, customerId, documentRef: doc },
      { key: "CUSTOMER_DEPOSITS", credit: amount - toAr, branchId: p.branchId, customerId, documentRef: doc },
    ];
    const label = p.order.dnReference || p.order.reference;
    return [{ sourceType: "SO_PAYMENT", sourceId: p.id, event: "POST", eventDate: p.paidAt, branchId: p.branchId, description: `دفعة طلب ${label}`, descriptionEn: `Sales-order payment ${label}`, lines }];
  },
};

// Sales-order / B2B deliveries: revenue and cost at delivery; the order's deposits are applied
// first, the rest is owed (AR).
SOURCES.SO_DELIVERY = {
  pending: () => [
    `SELECT 'SO_DELIVERY'::text, dl.id, 'POST'::text, dl."deliveredAt" FROM "SalesOrderDelivery" dl JOIN "SalesOrder" o ON o.id = dl."orderId"
      WHERE o."organizationId" = $1 AND ${np("SO_DELIVERY", "dl.id", "'POST'")}`,
  ],
  load: (tx, ids) =>
    tx.salesOrderDelivery.findMany({
      where: { id: { in: ids } },
      select: { id: true, revenue: true, cost: true, complimentaryCost: true, deliveredAt: true, branchId: true, orderId: true, order: { select: { reference: true, dnReference: true, customerId: true } } },
    }),
  async build(item, dl, ctx) {
    const revenue = d(dl.revenue);
    const doc = `SO:${dl.orderId}`;
    const customerId = dl.order.customerId;
    const branchId = dl.branchId;
    const deposit = Math.max(0, -(await ctx.docBalance("CUSTOMER_DEPOSITS", doc)));
    const fromDeposit = Math.min(revenue, deposit);
    const cost = d(dl.cost);
    const free = d(dl.complimentaryCost);
    const channel = "SALES_ORDER";
    const lines = [
      { key: "CUSTOMER_DEPOSITS", debit: fromDeposit, branchId, customerId, documentRef: doc },
      { key: "AR_SO", debit: revenue - fromDeposit, branchId, customerId, documentRef: doc },
      { key: "REVENUE_SALES_ORDER", credit: revenue, branchId, channel, customerId },
      { key: "COGS", debit: cost, branchId, channel },
      { key: "COMPLIMENTARY", debit: free, branchId, channel },
      { key: "INVENTORY", credit: cost + free, branchId },
    ];
    const label = dl.order.dnReference || dl.order.reference;
    return [{ sourceType: "SO_DELIVERY", sourceId: dl.id, event: "POST", eventDate: dl.deliveredAt, branchId, description: `تسليم طلب ${label}`, descriptionEn: `Sales-order delivery ${label}`, lines }];
  },
};

// Expenses, by category and paid-from (cash / bank), dated by the expense date. An edited expense
// reverses its journal on the old date and posts again; a deleted one is reversed.
SOURCES.EXPENSE = {
  pending: () => [
    `SELECT 'EXPENSE'::text, e.id, ('V' || e.version::text), e."expenseDate" FROM "Expense" e
      WHERE e."organizationId" = $1 AND ${np("EXPENSE", "e.id", "('V' || e.version::text)")}`,
    `SELECT DISTINCT ON (je."sourceId") 'EXPENSE'::text, je."sourceId", 'DEL'::text, je."eventDate" FROM "JournalEntry" je
      WHERE je."organizationId" = $1 AND je."sourceType" = 'EXPENSE' AND je.status = 'POSTED' AND je.kind = 'AUTO'
        AND NOT EXISTS (SELECT 1 FROM "JournalEntry" r WHERE r."reversalOfId" = je.id)
        AND NOT EXISTS (SELECT 1 FROM "Expense" e WHERE e.id = je."sourceId")
        AND ${np("EXPENSE", 'je."sourceId"', "'DEL'")}`,
  ],
  load: (tx, ids) => tx.expense.findMany({ where: { id: { in: ids } }, select: { id: true, version: true, category: true, amount: true, description: true, payee: true, reference: true, expenseDate: true, paidFrom: true } }),
  /** Deleted expenses have no row: build is called with row = null. */
  allowMissing: true,
  async build(item, e, ctx) {
    // A first version has nothing posted before it (saves a query per expense in the backfill).
    const active = item.ev === "V1" ? [] : await activeJournals(ctx, "EXPENSE", item.id);
    if (item.ev === "DEL") {
      const specs = active.map((j, i) => reversalSpec(j, { sourceType: "EXPENSE", sourceId: item.id, event: i === 0 ? "DEL" : `R:${j.id}`, ar: "حذف مصروف", en: "Expense deleted" }));
      return specs.length ? specs : [{ sourceType: "EXPENSE", sourceId: item.id, event: "DEL", eventDate: new Date(), description: "-", lines: [] }];
    }
    if (!e) return [];
    const specs = active.map((j) => reversalSpec(j, { sourceType: "EXPENSE", sourceId: e.id, event: `R:${j.id}`, ar: "تعديل مصروف", en: "Expense changed" }));
    const amount = d(e.amount);
    const label = [e.payee, e.reference, e.description].filter(Boolean).join(" · ").slice(0, 120);
    specs.push({
      sourceType: "EXPENSE",
      sourceId: e.id,
      event: `V${e.version}`,
      eventDate: e.expenseDate,
      description: `مصروف ${label}`.trim(),
      descriptionEn: `Expense ${label}`.trim(),
      lines: [
        { ...ctx.expenseAccount(e.category), debit: amount, memo: e.category },
        { key: e.paidFrom === "CASH" ? "CASH" : "BANK", credit: amount },
      ],
    });
    return specs;
  },
};

// Supplier goods bills (raised at each purchase-order receipt): stock in at the bill amount, owed to
// the supplier. Opening balances entered in Accounting (reference "GL:…") are posted there instead.
SOURCES.SUPPLIER_BILL = {
  pending: () => [
    `SELECT 'SUPPLIER_BILL'::text, b.id, 'BILL'::text, b."createdAt" FROM "SupplierBill" b
      WHERE b."organizationId" = $1 AND b.kind = 'GOODS' AND (b.reference IS NULL OR b.reference NOT LIKE 'GL:%') AND b."purchaseChangeId" IS NULL AND ${np("SUPPLIER_BILL", "b.id", "'BILL'")}`,
  ],
  load: (tx, ids) => tx.supplierBill.findMany({ where: { id: { in: ids } }, select: { id: true, amount: true, createdAt: true, supplierId: true, purchaseOrderId: true, supplier: { select: { name: true } }, purchaseOrder: { select: { branchId: true } } } }),
  async build(item, b) {
    const amount = d(b.amount);
    const branchId = b.purchaseOrder?.branchId || null;
    return [{
      sourceType: "SUPPLIER_BILL",
      sourceId: b.id,
      event: "BILL",
      eventDate: b.createdAt,
      branchId,
      description: `فاتورة مورد ${b.supplier?.name || ""}`,
      descriptionEn: `Supplier bill ${b.supplier?.name || ""}`,
      lines: [
        { key: "INVENTORY", debit: amount, branchId, documentRef: b.purchaseOrderId ? `PO:${b.purchaseOrderId}` : null },
        { key: "AP", credit: amount, supplierId: b.supplierId, documentRef: `BILL:${b.id}` },
      ],
    }];
  },
};

// Freight bills (landed cost): owed to the freight company; the share of goods already received
// and still on hand goes into stock, the share of goods already sold is "freight on goods already
// sold" (Finance's freightExpensed), the rest waits for the goods. Each later receipt that carries
// freight into the unit cost moves its share from "freight awaiting receipt" into stock (event CAP:n).
SOURCES.FREIGHT_BILL = {
  pending: () => [
    `SELECT 'FREIGHT_BILL'::text, b.id, 'BILL'::text, b."createdAt" FROM "SupplierBill" b
      WHERE b."organizationId" = $1 AND b.kind = 'FREIGHT' AND ${np("FREIGHT_BILL", "b.id", "'BILL'")}`,
    `SELECT 'FREIGHT_BILL'::text, b.id, ('CAP:' || b."freightCapitalised"::text), b."updatedAt" FROM "SupplierBill" b
      WHERE b."organizationId" = $1 AND b.kind = 'FREIGHT' AND ${posted("FREIGHT_BILL", "b.id", "'BILL'")}
        AND b."freightCapitalised" > (SELECT COALESCE(SUM(l.debit), 0) FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId" JOIN "Account" a ON a.id = l."accountId"
          WHERE j."organizationId" = $1 AND j."sourceType" = 'FREIGHT_BILL' AND j."sourceId" = b.id AND j.status = 'POSTED' AND a."systemKey" = 'INVENTORY')
        AND ${np("FREIGHT_BILL", "b.id", "('CAP:' || b.\"freightCapitalised\"::text)")}`,
  ],
  load: (tx, ids) => tx.supplierBill.findMany({ where: { id: { in: ids } }, select: { id: true, amount: true, createdAt: true, updatedAt: true, supplierId: true, purchaseOrderId: true, freightCapitalised: true, freightExpensed: true, supplier: { select: { name: true } }, purchaseOrder: { select: { branchId: true } } } }),
  async build(item, b, ctx) {
    const branchId = b.purchaseOrder?.branchId || null;
    const doc = b.purchaseOrderId ? `PO:${b.purchaseOrderId}` : null;
    const cap = d(b.freightCapitalised);
    if (item.ev === "BILL") {
      const amount = d(b.amount);
      const exp = d(b.freightExpensed);
      return [{
        sourceType: "FREIGHT_BILL",
        sourceId: b.id,
        event: "BILL",
        eventDate: b.createdAt,
        branchId,
        description: `فاتورة شحن ${b.supplier?.name || ""}`,
        descriptionEn: `Freight bill ${b.supplier?.name || ""}`,
        lines: [
          { key: "INVENTORY", debit: cap, branchId, documentRef: doc },
          { key: "FREIGHT_ON_SOLD", debit: exp, branchId },
          { key: "FREIGHT_PENDING", debit: amount - cap - exp, branchId, documentRef: doc },
          { key: "AP", credit: amount, supplierId: b.supplierId, documentRef: `BILL:${b.id}` },
        ],
      }];
    }
    const done = await ctx.sourceAccountDebits("FREIGHT_BILL", b.id, "INVENTORY");
    const delta = cap - done;
    return [{
      sourceType: "FREIGHT_BILL",
      sourceId: b.id,
      event: item.ev,
      eventDate: b.updatedAt,
      branchId,
      description: `شحن مضاف إلى تكلفة البضاعة المستلمة ${b.supplier?.name || ""}`,
      descriptionEn: `Freight into the cost of goods received ${b.supplier?.name || ""}`,
      lines: delta > 0 ? [
        { key: "INVENTORY", debit: delta, branchId, documentRef: doc },
        { key: "FREIGHT_PENDING", credit: delta, branchId, documentRef: doc },
      ] : [],
    }];
  },
};

SOURCES.SUPPLIER_PAYMENT = {
  pending: () => [
    `SELECT 'SUPPLIER_PAYMENT'::text, p.id, 'PAY'::text, p."paidAt" FROM "SupplierPayment" p JOIN "SupplierBill" b ON b.id = p."billId"
      WHERE b."organizationId" = $1 AND ${np("SUPPLIER_PAYMENT", "p.id", "'PAY'")}`,
  ],
  load: (tx, ids) => tx.supplierPayment.findMany({ where: { id: { in: ids } }, select: { id: true, amount: true, method: true, paidAt: true, billId: true, bill: { select: { supplierId: true, kind: true, supplier: { select: { name: true } } } } } }),
  async build(item, p) {
    const amount = d(p.amount);
    return [{
      sourceType: "SUPPLIER_PAYMENT",
      sourceId: p.id,
      event: "PAY",
      eventDate: p.paidAt,
      description: `دفعة للمورد ${p.bill.supplier?.name || ""}`,
      descriptionEn: `Supplier payment ${p.bill.supplier?.name || ""}`,
      lines: [
        { key: "AP", debit: amount, supplierId: p.bill.supplierId, documentRef: `BILL:${p.billId}` },
        { key: p.method === "CASH" ? "CASH" : "BANK", credit: amount, memo: p.method },
      ],
    }];
  },
};

SOURCES.SUPPLIER_PREPAYMENT = {
  pending: () => [
    `SELECT 'SUPPLIER_PREPAYMENT'::text, p.id, 'PAY'::text, p."paidAt" FROM "SupplierPrepayment" p
      WHERE p."organizationId" = $1 AND ${np("SUPPLIER_PREPAYMENT", "p.id", "'PAY'")}`,
  ],
  load: (tx, ids) => tx.supplierPrepayment.findMany({ where: { id: { in: ids } }, select: { id: true, amount: true, method: true, paidAt: true, supplierId: true, purchaseOrderId: true, supplier: { select: { name: true } } } }),
  async build(item, p) {
    const amount = d(p.amount);
    return [{
      sourceType: "SUPPLIER_PREPAYMENT",
      sourceId: p.id,
      event: "PAY",
      eventDate: p.paidAt,
      description: `دفعة مقدمة للمورد ${p.supplier?.name || ""}`,
      descriptionEn: `Supplier prepayment ${p.supplier?.name || ""}`,
      lines: [
        { key: "SUPPLIER_PREPAY", debit: amount, supplierId: p.supplierId, documentRef: `PO:${p.purchaseOrderId}` },
        { key: p.method === "CASH" ? "CASH" : "BANK", credit: amount, memo: p.method },
      ],
    }];
  },
};

SOURCES.PREPAY_APPLICATION = {
  pending: () => [
    `SELECT 'PREPAY_APPLICATION'::text, a.id, 'APPLY'::text, a."createdAt" FROM "SupplierPrepaymentApplication" a JOIN "SupplierPrepayment" p ON p.id = a."prepaymentId"
      WHERE p."organizationId" = $1 AND ${np("PREPAY_APPLICATION", "a.id", "'APPLY'")}`,
  ],
  load: (tx, ids) => tx.supplierPrepaymentApplication.findMany({ where: { id: { in: ids } }, select: { id: true, amount: true, createdAt: true, billId: true, prepayment: { select: { supplierId: true, purchaseOrderId: true, supplier: { select: { name: true } } } } } }),
  async build(item, a) {
    const amount = d(a.amount);
    return [{
      sourceType: "PREPAY_APPLICATION",
      sourceId: a.id,
      event: "APPLY",
      eventDate: a.createdAt,
      description: `تطبيق دفعة مقدمة على فاتورة ${a.prepayment.supplier?.name || ""}`,
      descriptionEn: `Prepayment applied to a bill ${a.prepayment.supplier?.name || ""}`,
      lines: [
        { key: "AP", debit: amount, supplierId: a.prepayment.supplierId, documentRef: `BILL:${a.billId}` },
        { key: "SUPPLIER_PREPAY", credit: amount, supplierId: a.prepayment.supplierId, documentRef: `PO:${a.prepayment.purchaseOrderId}` },
      ],
    }];
  },
};

// Van returns (VAN channel, van location): received → the amount owed is a refund (owed to the
// customer) and the cost of every returned line comes off cost of goods into stock (good lines) or
// held damaged stock; paid → money out by method.
// fix-rx: an edit that changes posted figures bumps glRevision: every active journal of the return
// is reversed on its own date and the return is posted again as it is now (event REV:n, dated
// like Finance: received at receivedAt, paid at paidAt). A deleted (VOIDED) return has every
// active journal reversed (event VOID), so Finance (which leaves deleted returns out) and the
// ledger agree in every period. The first posting per event (RECEIVE / PAY) is for revision 0 only.
function vanReturnReceiveSpec(v, event) {
  const owed = d(v.amountOwed);
  const van = v.vanBranchId;
  const doc = `VR:${v.id}`;
  const at = v.receivedBranchId || van;
  let good = 0;
  let damaged = 0;
  for (const l of v.lines) {
    if (l.condition === "DAMAGED") damaged += d(l.costAmount);
    else good += d(l.costAmount);
  }
  return {
    sourceType: "VAN_RETURN",
    sourceId: v.id,
    event,
    eventDate: v.receivedAt,
    branchId: van,
    description: `استلام مرتجع ${v.reference || ""} ${v.customerName || ""}`.trim(),
    descriptionEn: `Van return received ${v.reference || ""} ${v.customerName || ""}`.trim(),
    lines: [
      { key: "SALES_RETURNS", debit: owed, branchId: van, channel: "VAN", customerId: v.customerId },
      { key: "REFUNDS_PAYABLE", credit: owed, branchId: van, customerId: v.customerId, documentRef: doc },
      { key: "INVENTORY", debit: good, branchId: at },
      { key: "DAMAGED_STOCK", debit: damaged, branchId: at },
      { key: "COGS", credit: good + damaged, branchId: van, channel: "VAN" },
    ],
  };
}

function vanReturnPaySpec(v, event) {
  const owed = d(v.amountOwed);
  const van = v.vanBranchId;
  return {
    sourceType: "VAN_RETURN",
    sourceId: v.id,
    event,
    eventDate: v.paidAt,
    branchId: van,
    description: `دفع مرتجع ${v.reference || ""} ${v.customerName || ""}`.trim(),
    descriptionEn: `Van return paid ${v.reference || ""} ${v.customerName || ""}`.trim(),
    lines: [
      { key: "REFUNDS_PAYABLE", debit: owed, branchId: van, customerId: v.customerId, documentRef: `VR:${v.id}` },
      { key: v.paidMethod === "BANK" ? "BANK" : "CASH", credit: owed, branchId: van, memo: v.paidMethod },
    ],
  };
}

SOURCES.VAN_RETURN = {
  pending: () => [
    `SELECT 'VAN_RETURN'::text, v.id, 'RECEIVE'::text, v."receivedAt" FROM "VanReturn" v
      WHERE v."organizationId" = $1 AND v.status = 'RECEIVED' AND v."receivedAt" IS NOT NULL AND v."glRevision" = 0 AND ${np("VAN_RETURN", "v.id", "'RECEIVE'")}`,
    `SELECT 'VAN_RETURN'::text, v.id, 'PAY'::text, v."paidAt" FROM "VanReturn" v
      WHERE v."organizationId" = $1 AND v.status <> 'VOIDED' AND v."paymentStatus" = 'PAID' AND v."paidAt" IS NOT NULL AND v."glRevision" = 0 AND ${np("VAN_RETURN", "v.id", "'PAY'")}`,
    `SELECT 'VAN_RETURN'::text, v.id, ('REV:' || v."glRevision"::text), coalesce(v."editedAt", v."receivedAt", v."paidAt", v."createdAt") FROM "VanReturn" v
      WHERE v."organizationId" = $1 AND v.status <> 'VOIDED' AND v."glRevision" > 0 AND ${np("VAN_RETURN", "v.id", `('REV:' || v."glRevision"::text)`)}`,
    `SELECT 'VAN_RETURN'::text, v.id, 'VOID'::text, v."voidedAt" FROM "VanReturn" v
      WHERE v."organizationId" = $1 AND v.status = 'VOIDED'
        AND EXISTS (SELECT 1 FROM "JournalEntry" j WHERE j."organizationId" = $1 AND j."sourceType" = 'VAN_RETURN' AND j."sourceId" = v.id)
        AND ${np("VAN_RETURN", "v.id", "'VOID'")}`,
  ],
  load: (tx, ids) => tx.vanReturn.findMany({ where: { id: { in: ids } }, select: { id: true, reference: true, status: true, glRevision: true, voidedAt: true, editedAt: true, amountOwed: true, receivedAt: true, paidAt: true, paidMethod: true, paymentStatus: true, vanBranchId: true, receivedBranchId: true, customerId: true, customerName: true, lines: { select: { condition: true, costAmount: true } } } }),
  async build(item, v, ctx) {
    if (item.ev === "PAY") return [vanReturnPaySpec(v, "PAY")];
    if (item.ev === "RECEIVE") return [vanReturnReceiveSpec(v, "RECEIVE")];
    const label = v.reference || v.id.slice(-8).toUpperCase();
    const active = await activeJournals(ctx, "VAN_RETURN", v.id);
    if (item.ev === "VOID") {
      const specs = active.map((j, i) => reversalSpec(j, { sourceType: "VAN_RETURN", sourceId: v.id, event: i === 0 ? "VOID" : `VOID:${j.id}`, ar: `حذف مرتجع ${label}`, en: `Van return ${label} deleted` }));
      return specs.length ? specs : [{ sourceType: "VAN_RETURN", sourceId: v.id, event: "VOID", eventDate: v.voidedAt || new Date(), description: "-", lines: [] }];
    }
    // REV:n — reverse what is posted, post the return as it is now; the first new spec carries the event.
    const ev = item.ev;
    const specs = active.map((j) => reversalSpec(j, { sourceType: "VAN_RETURN", sourceId: v.id, event: `${ev}:R:${j.id}`, ar: `تعديل مرتجع ${label}`, en: `Van return ${label} changed` }));
    const fresh = [];
    if (v.status === "RECEIVED" && v.receivedAt) fresh.push(vanReturnReceiveSpec(v, ev));
    if (v.paymentStatus === "PAID" && v.paidAt) fresh.push(vanReturnPaySpec(v, fresh.length ? `${ev}:PAY` : ev));
    if (!fresh.length) fresh.push({ sourceType: "VAN_RETURN", sourceId: v.id, event: ev, eventDate: v.editedAt || new Date(), description: "-", lines: [] });
    return [...specs, ...fresh];
  },
};

// Damaged stock (held at cost since its van return was received): written off → a loss in cost of
// goods (VAN); sold cheaply → van revenue, money in by method, its cost into cost of goods.
SOURCES.DAMAGED_STOCK = {
  pending: () => [
    `SELECT 'DAMAGED_STOCK'::text, ds.id, 'RESOLVE'::text, ds."resolvedAt" FROM "DamagedStock" ds
      WHERE ds."organizationId" = $1 AND ds.status IN ('WRITTEN_OFF', 'SOLD') AND ds."resolvedAt" IS NOT NULL AND ${np("DAMAGED_STOCK", "ds.id", "'RESOLVE'")}`,
  ],
  load: (tx, ids) => tx.damagedStock.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, costAmount: true, saleAmount: true, saleMethod: true, resolvedAt: true, branchId: true, vanReturn: { select: { reference: true, vanBranchId: true } } } }),
  async build(item, ds) {
    const cost = d(ds.costAmount);
    const at = ds.branchId;
    const van = ds.vanReturn?.vanBranchId || at;
    const label = ds.vanReturn?.reference || "";
    const lines = [];
    if (ds.status === "WRITTEN_OFF") {
      lines.push({ key: "DAMAGED_WRITE_OFF", debit: cost, branchId: van, channel: "VAN" });
      lines.push({ key: "DAMAGED_STOCK", credit: cost, branchId: at });
    } else {
      const amount = d(ds.saleAmount);
      lines.push({ key: tenderKey(ds.saleMethod, "CASH"), debit: amount, branchId: at, memo: ds.saleMethod });
      lines.push({ key: "REVENUE_DAMAGED", credit: amount, branchId: van, channel: "VAN" });
      lines.push({ key: "COGS", debit: cost, branchId: van, channel: "VAN" });
      lines.push({ key: "DAMAGED_STOCK", credit: cost, branchId: at });
    }
    const sold = ds.status === "SOLD";
    return [{
      sourceType: "DAMAGED_STOCK",
      sourceId: ds.id,
      event: "RESOLVE",
      eventDate: ds.resolvedAt,
      branchId: at,
      description: `${sold ? "بيع" : "شطب"} بضاعة تالفة ${label}`,
      descriptionEn: `Damaged stock ${sold ? "sold" : "written off"} ${label}`,
      lines,
    }];
  },
};

// Cash-up over / short (counted − expected at close).
SOURCES.CASH_SESSION = {
  pending: () => [
    `SELECT 'CASH_SESSION'::text, c.id, 'CLOSE'::text, c."closedAt" FROM "CashSession" c JOIN "Branch" b ON b.id = c."branchId"
      WHERE b."organizationId" = $1 AND c."closedAt" IS NOT NULL AND c."cashVariance" IS NOT NULL AND c."cashVariance" <> 0 AND ${np("CASH_SESSION", "c.id", "'CLOSE'")}`,
  ],
  load: (tx, ids) => tx.cashSession.findMany({ where: { id: { in: ids } }, select: { id: true, closedAt: true, branchId: true, cashVariance: true } }),
  async build(item, c) {
    const v = d(c.cashVariance);
    return [{
      sourceType: "CASH_SESSION",
      sourceId: c.id,
      event: "CLOSE",
      eventDate: c.closedAt,
      branchId: c.branchId,
      description: v > 0 ? "زيادة في الصندوق" : "عجز في الصندوق",
      descriptionEn: v > 0 ? "Cash over at cash-up" : "Cash short at cash-up",
      lines: [
        { key: "CASH", debit: v, branchId: c.branchId },
        { key: "CASH_OVER_SHORT", credit: v, branchId: c.branchId },
      ],
    }];
  },
};

// Transfers between locations: stock value moves between location dimensions (no P&L).
SOURCES.STOCK_TRANSFER = {
  pending: () => [
    `SELECT 'STOCK_TRANSFER'::text, t.id, 'TRANSFER'::text, t."createdAt" FROM "StockTransfer" t
      WHERE t."organizationId" = $1 AND ${np("STOCK_TRANSFER", "t.id", "'TRANSFER'")}`,
  ],
  load: (tx, ids) => tx.stockTransfer.findMany({ where: { id: { in: ids } }, select: { id: true, reference: true, createdAt: true, fromBranchId: true, toBranchId: true, lines: { select: { lineValue: true } } } }),
  async build(item, t) {
    const value = t.lines.reduce((s, l) => s + d(l.lineValue), 0);
    return [{
      sourceType: "STOCK_TRANSFER",
      sourceId: t.id,
      event: "TRANSFER",
      eventDate: t.createdAt,
      branchId: t.fromBranchId,
      description: `تحويل مخزون ${t.reference || ""}`,
      descriptionEn: `Stock transfer ${t.reference || ""}`,
      lines: [
        { key: "INVENTORY", debit: value, branchId: t.toBranchId, documentRef: `TR:${t.id}` },
        { key: "INVENTORY", credit: value, branchId: t.fromBranchId, documentRef: `TR:${t.id}` },
      ],
    }];
  },
};

// Stock counts and adjustments (ADJUSTMENT movements) at the location's unit cost; opening stock
// entered with a new product is stock from before the system (opening balance equity).
SOURCES.STOCK_MOVEMENT = {
  pending: () => [
    `SELECT 'STOCK_MOVEMENT'::text, m.id, 'ADJUST'::text, m."createdAt" FROM "StockMovement" m
      WHERE m."organizationId" = $1 AND m.reason = 'ADJUSTMENT' AND ${np("STOCK_MOVEMENT", "m.id", "'ADJUST'")}`,
  ],
  async load(tx, ids) {
    const rows = await tx.stockMovement.findMany({ where: { id: { in: ids } }, select: { id: true, productId: true, variantId: true, branchId: true, quantityDelta: true, note: true, createdAt: true, product: { select: { name: true, nameEn: true, sellBy: true, cost: true } }, variant: { select: { cost: true } },
      // fix-wo: a stock write-off keeps the value it was written off at (average cost at that moment).
      stockAdjustment: { select: { source: true, value: true, reasonCode: true } } } });
    const inv = await tx.inventory.findMany({ where: { OR: rows.filter((r) => !r.variantId).map((r) => ({ productId: r.productId, branchId: r.branchId })) }, select: { productId: true, branchId: true, unitCost: true } });
    const vs = rows.some((r) => r.variantId)
      ? await tx.variantStock.findMany({ where: { OR: rows.filter((r) => r.variantId).map((r) => ({ variantId: r.variantId, branchId: r.branchId })) }, select: { variantId: true, branchId: true, unitCost: true } })
      : [];
    const cost = new Map([...inv.map((r) => [`p:${r.productId}:${r.branchId}`, r.unitCost]), ...vs.map((r) => [`v:${r.variantId}:${r.branchId}`, r.unitCost])]);
    return rows.map((r) => ({ ...r, unitCost: cost.get(r.variantId ? `v:${r.variantId}:${r.branchId}` : `p:${r.productId}:${r.branchId}`) ?? (r.variantId ? r.variant?.cost : r.product?.cost) ?? 0 }));
  },
  async build(item, m) {
    // fix-wo: a write-off posts the value saved with it (Dr Stock adjustments 5500 / Cr Inventory).
    const writeOff = m.stockAdjustment?.source === "WRITE_OFF" && m.stockAdjustment.value != null;
    const value = writeOff ? d(m.stockAdjustment.value) : lineAmount(d(m.unitCost), Math.abs(m.quantityDelta), m.product?.sellBy);
    const signed = m.quantityDelta > 0 ? value : -value;
    const opening = String(m.note || "").trim().toLowerCase() === "opening stock";
    const name = m.product?.name || "";
    if (writeOff) {
      return [{
        sourceType: "STOCK_MOVEMENT",
        sourceId: m.id,
        event: "ADJUST",
        eventDate: m.createdAt,
        branchId: m.branchId,
        description: `شطب مخزون ${name}`,
        descriptionEn: `Stock write-off ${m.product?.nameEn || name}`,
        lines: [
          { key: "INVENTORY", debit: signed, branchId: m.branchId },
          { key: "STOCK_ADJUSTMENTS", credit: signed, branchId: m.branchId },
        ],
      }];
    }
    return [{
      sourceType: "STOCK_MOVEMENT",
      sourceId: m.id,
      event: "ADJUST",
      eventDate: m.createdAt,
      branchId: m.branchId,
      description: `${opening ? "مخزون افتتاحي" : "تعديل جرد"} ${name}`,
      descriptionEn: `${opening ? "Opening stock" : "Stock adjustment"} ${m.product?.nameEn || name}`,
      lines: [
        { key: "INVENTORY", debit: signed, branchId: m.branchId },
        { key: opening ? "OPENING_EQUITY" : "STOCK_ADJUSTMENTS", credit: signed, branchId: m.branchId },
      ],
    }];
  },
};

// fix-gl phase 2: fixed asset depreciation. A month is recorded by the depreciation run (which
// posts it at once, only into an open period); this handler re-posts a recorded month whose
// journal is missing (backfill / repair), like every other source.
SOURCES.DEPRECIATION = {
  pending: () => [
    `SELECT 'DEPRECIATION'::text, r.id, 'POST'::text, r."postingDate" FROM "FixedAssetDepreciation" r
      WHERE r."organizationId" = $1 AND ${np("DEPRECIATION", "r.id", "'POST'")}`,
  ],
  load: (tx, ids) => tx.fixedAssetDepreciation.findMany({ where: { id: { in: ids } }, include: { asset: true } }),
  async build(item, row) {
    return [depreciationSpec(row, row.asset)];
  },
};

// fix-ph: a change to a received purchase (lib/purchaseChanges.js): a return to the supplier, a
// deletion (void) or an edit. Stock moves by the stock value change at the location; the supplier
// side is the change's value at the purchase cost: less owed is Dr payables (credit, per bill it
// reduced; the rest is a credit with the supplier) and Dr cash / bank (refund received); more owed is
// Cr payables on the bill the edit raised. What the stock value and the purchase cost do not match by
// (rounding, goods already sold) goes to inventory valuation differences.
SOURCES.PURCHASE_CHANGE = {
  pending: () => [
    `SELECT 'PURCHASE_CHANGE'::text, c.id, 'POST'::text, c."createdAt" FROM "PurchaseChange" c
      WHERE c."organizationId" = $1 AND ${np("PURCHASE_CHANGE", "c.id", "'POST'")}`,
  ],
  load: (tx, ids) =>
    tx.purchaseChange.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, kind: true, reason: true, value: true, stockValue: true, creditAmount: true, creditApplied: true, refundAmount: true, refundMethod: true,
        createdAt: true, branchId: true, supplierId: true, purchaseOrderId: true, supplier: { select: { name: true } },
        credits: { select: { billId: true, amount: true } }, bills: { select: { id: true, amount: true } },
      },
    }),
  async build(item, c) {
    const branchId = c.branchId;
    const po = `PO:${c.purchaseOrderId}`;
    const lines = [{ key: "INVENTORY", debit: d(c.stockValue), branchId, documentRef: po }];
    let other = d(c.stockValue);
    if (d(c.value) > 0) {
      for (const b of c.bills) {
        lines.push({ key: "AP", credit: d(b.amount), supplierId: c.supplierId, documentRef: `BILL:${b.id}` });
        other -= d(b.amount);
      }
    } else {
      for (const cr of c.credits) {
        lines.push({ key: "AP", debit: d(cr.amount), supplierId: c.supplierId, documentRef: `BILL:${cr.billId}` });
        other += d(cr.amount);
      }
      const kept = d(c.creditAmount) - d(c.creditApplied);
      if (kept) {
        lines.push({ key: "AP", debit: kept, supplierId: c.supplierId, documentRef: po, memo: "Supplier credit" });
        other += kept;
      }
      if (d(c.refundAmount)) {
        lines.push({ key: c.refundMethod === "CASH" ? "CASH" : "BANK", debit: d(c.refundAmount), memo: `Refund ${c.refundMethod}` });
        other += d(c.refundAmount);
      }
    }
    // Balance: what the stock value and the purchase cost differ by.
    if (other) lines.push({ key: "INVENTORY_VALUATION", credit: other, branchId });
    const ref = c.purchaseOrderId.slice(-6).toUpperCase();
    const ar = c.kind === "RETURN" ? "مرتجع للمورد" : c.kind === "VOID" ? "حذف مشتريات" : "تعديل مشتريات";
    const en = c.kind === "RETURN" ? "Return to supplier" : c.kind === "VOID" ? "Purchase deleted (reversal)" : "Purchase edited";
    return [{
      sourceType: "PURCHASE_CHANGE",
      sourceId: c.id,
      event: "POST",
      eventDate: c.createdAt,
      branchId,
      description: `${ar} PO ${ref} ${c.supplier?.name || ""}`.trim(),
      descriptionEn: `${en} PO ${ref} ${c.supplier?.name || ""}`.trim(),
      lines,
    }];
  },
};

export const SOURCE_TYPES = Object.keys(SOURCES);

/** Human labels of source types (screens show them; the client has its own translations). */
export const SOURCE_LABELS = {
  TILL_SALE: "Sale", REFUND: "Refund", SERVICE_PAYMENT: "Grooming / relocation payment", CUSTOMER_LEDGER: "Customer account",
  SO_PAYMENT: "Sales-order payment", SO_DELIVERY: "Sales-order delivery", EXPENSE: "Expense", SUPPLIER_BILL: "Supplier bill",
  FREIGHT_BILL: "Freight bill", SUPPLIER_PAYMENT: "Supplier payment", SUPPLIER_PREPAYMENT: "Supplier prepayment",
  PREPAY_APPLICATION: "Prepayment applied", VAN_RETURN: "Van return", DAMAGED_STOCK: "Damaged stock", CASH_SESSION: "Cash-up",
  STOCK_TRANSFER: "Stock transfer", STOCK_MOVEMENT: "Stock adjustment", INVENTORY_VALUATION: "Stock valuation", PURCHASE_CHANGE: "Purchase return / change",
  MANUAL: "Manual journal", OPENING: "Opening balances", YEAR_CLOSE: "Year-end close", DEPRECIATION: "Depreciation",
};

export { isCounted };
