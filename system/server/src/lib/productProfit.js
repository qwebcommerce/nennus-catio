/**
 * fix-pp: product profitability (docs/testing/product-pricing.md) — per product and per category for
 * a date range and (optionally) one location: quantity sold and returned, revenue, cost, gross
 * profit and margin, from the cost recorded on each line at the time (SaleItem.costAmount,
 * SalesOrderDeliveryLine.costAmount, RefundItem.costAmount, VanReturnLine.costAmount,
 * DamagedStock.costAmount). Free (complimentary) lines are left out, as Finance leaves them out of
 * cost of goods. The same records and dates as Finance (lib/financeData.js):
 *  - till / van / website sales (counted sales, sale date): each sale's total less its delivery fee
 *    is shared over its paid lines in proportion to line value after line discounts (exact, largest
 *    remainder), so order discounts and offers lower the product's revenue;
 *  - refunds (refund date): the refund total shared over its lines; cost back from the lines;
 *  - sales-order / B2B deliveries (delivery date): each delivered line's revenue and cost;
 *  - van returns received (received date): the amount owed shared over the lines by their cost;
 *  - damaged stock written off or sold (resolved date).
 * A reconciliation ties the products' gross profit to Finance's gross profit: amounts that belong to
 * no product (delivery fees, refunds without lines, grooming and relocation, complimentary goods,
 * freight on sold goods). `difference` must be 0.
 * All sums are whole dirhams inside; money() turns them into riyals for the answer.
 */
import { prisma } from "./prisma.js";
import { d, divRound, money, splitProportional, toDirhams } from "./money.js";
import { COUNTED_SALE, financeSummary, loadRefunds } from "./financeData.js";

const pct = (part, whole) => (whole > 0 ? divRound(BigInt(part) * 1000n, BigInt(whole)) / 10 : null);

export async function productProfitability(orgId, dates, { branchId = "" } = {}) {
  const range = { gte: dates.from, lt: dates.to };
  const [sales, refunds, deliveries, vanReturns, damaged, finance] = await Promise.all([
    prisma.sale.findMany({
      where: { branch: { organizationId: orgId }, createdAt: range, ...COUNTED_SALE, ...(branchId ? { branchId } : {}) },
      select: {
        id: true, total: true, deliveryFee: true,
        items: { select: { id: true, productId: true, quantity: true, subtotal: true, discountAmount: true, costAmount: true, isFree: true }, orderBy: { id: "asc" } },
      },
    }),
    loadRefunds(orgId, dates, { branchId }, { items: { select: { id: true, productId: true, quantity: true, subtotal: true, costAmount: true }, orderBy: { id: "asc" } } }),
    prisma.salesOrderDelivery.findMany({
      where: { deliveredAt: range, order: { organizationId: orgId }, ...(branchId ? { branchId } : {}) },
      select: {
        id: true, revenue: true, cost: true,
        lines: { select: { id: true, quantity: true, revenue: true, costAmount: true, isFree: true, line: { select: { productId: true } } }, orderBy: { id: "asc" } },
      },
    }),
    prisma.vanReturn.findMany({
      where: { organizationId: orgId, status: "RECEIVED", receivedAt: range, ...(branchId ? { vanBranchId: branchId } : {}) },
      select: { id: true, amountOwed: true, lines: { select: { id: true, productId: true, baseQty: true, costAmount: true }, orderBy: { id: "asc" } } },
    }),
    prisma.damagedStock.findMany({
      where: { organizationId: orgId, status: { in: ["WRITTEN_OFF", "SOLD"] }, resolvedAt: range, ...(branchId ? { vanReturn: { vanBranchId: branchId } } : {}) },
      select: { productId: true, status: true, costAmount: true, saleAmount: true },
    }),
    financeSummary(orgId, dates, { branchId }),
  ]);

  const byProduct = new Map();
  const row = (productId) => {
    if (!byProduct.has(productId)) byProduct.set(productId, { productId, soldQty: 0, returnedQty: 0, revenue: 0, cost: 0, linesWithoutCost: 0 });
    return byProduct.get(productId);
  };
  const other = { saleCharges: 0, refundsWithoutLines: 0, salesOrderRevenue: 0, salesOrderCost: 0, vanReturnsWithoutLines: 0 };

  for (const sale of sales) {
    const total = d(sale.total);
    const fee = Math.min(Math.max(0, d(sale.deliveryFee)), total);
    const paid = sale.items.filter((i) => !i.isFree);
    const weights = paid.map((i) => Math.max(0, d(i.subtotal) - d(i.discountAmount)));
    const shares = paid.length && weights.some((w) => w > 0) ? splitProportional(total - fee, weights) : null;
    if (!shares) {
      other.saleCharges += total;
    } else {
      other.saleCharges += fee;
      paid.forEach((item, k) => {
        const r = row(item.productId);
        r.soldQty += item.quantity;
        r.revenue += shares[k];
        r.cost += d(item.costAmount);
        if (item.costAmount == null || (d(item.costAmount) === 0 && d(item.subtotal) > 0)) r.linesWithoutCost += 1;
      });
    }
  }

  for (const refund of refunds) {
    const total = d(refund.total);
    const items = refund.items || [];
    const weights = items.map((i) => Math.max(0, d(i.subtotal)));
    const shares = items.length && weights.some((w) => w > 0) ? splitProportional(total, weights) : null;
    if (!shares) other.refundsWithoutLines += total;
    // Cost comes back only when the goods came back (costAmount set on the refund line), as in Finance.
    items.forEach((item, k) => {
      const r = row(item.productId);
      r.returnedQty += item.quantity;
      r.revenue -= shares ? shares[k] : 0;
      r.cost -= d(item.costAmount);
    });
  }

  for (const delivery of deliveries) {
    let lineRevenue = 0;
    let lineCost = 0;
    for (const dl of delivery.lines) {
      if (dl.isFree) continue;
      const r = row(dl.line.productId);
      r.soldQty += dl.quantity;
      r.revenue += d(dl.revenue);
      r.cost += d(dl.costAmount);
      if (d(dl.costAmount) === 0 && d(dl.revenue) > 0) r.linesWithoutCost += 1;
      lineRevenue += d(dl.revenue);
      lineCost += d(dl.costAmount);
    }
    other.salesOrderRevenue += d(delivery.revenue) - lineRevenue;
    other.salesOrderCost += d(delivery.cost) - lineCost;
  }

  for (const ret of vanReturns) {
    const owed = d(ret.amountOwed);
    const lines = ret.lines || [];
    const byCost = lines.map((l) => Math.max(0, d(l.costAmount)));
    const weights = byCost.some((w) => w > 0) ? byCost : lines.map((l) => Math.max(0, l.baseQty));
    const shares = lines.length && weights.some((w) => w > 0) ? splitProportional(owed, weights) : null;
    if (!shares) other.vanReturnsWithoutLines += owed;
    lines.forEach((l, k) => {
      const r = row(l.productId);
      r.returnedQty += l.baseQty;
      r.revenue -= shares ? shares[k] : 0;
      r.cost -= d(l.costAmount);
    });
  }

  for (const dmg of damaged) {
    const r = row(dmg.productId);
    r.cost += d(dmg.costAmount);
    if (dmg.status === "SOLD") r.revenue += d(dmg.saleAmount);
  }

  const ids = [...byProduct.keys()];
  const products = ids.length
    ? await prisma.product.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true, nameEn: true, sku: true, sellBy: true, categoryId: true, productCategory: { select: { id: true, name: true, nameEn: true } } },
      })
    : [];
  const info = new Map(products.map((p) => [p.id, p]));
  const rows = [...byProduct.values()].map((r) => {
    const p = info.get(r.productId) || {};
    const weight = p.sellBy === "WEIGHT";
    // Weight goods: grams in the database, kilograms here.
    const qty = (n) => (weight ? Math.round(n) / 1000 : n);
    const profit = r.revenue - r.cost;
    return {
      productId: r.productId,
      name: p.name || "",
      nameEn: p.nameEn || p.name || "",
      sku: p.sku || "",
      categoryId: p.categoryId || null,
      category: p.productCategory?.name || "",
      categoryEn: p.productCategory?.nameEn || p.productCategory?.name || "",
      unit: weight ? "kg" : "pc",
      soldQty: qty(r.soldQty),
      returnedQty: qty(r.returnedQty),
      netQty: qty(r.soldQty - r.returnedQty),
      _revenue: r.revenue,
      _cost: r.cost,
      _profit: profit,
      linesWithoutCost: r.linesWithoutCost,
    };
  });
  rows.sort((a, b) => b._profit - a._profit || b._revenue - a._revenue || a.nameEn.localeCompare(b.nameEn));

  const cats = new Map();
  for (const r of rows) {
    const key = r.categoryId || "";
    if (!cats.has(key)) cats.set(key, { categoryId: r.categoryId, category: r.category, categoryEn: r.categoryEn, products: 0, revenue: 0, cost: 0 });
    const c = cats.get(key);
    c.products += 1;
    c.revenue += r._revenue;
    c.cost += r._cost;
  }
  const out = (x) => ({ revenue: money(x.revenue), cost: money(x.cost), grossProfit: money(x.revenue - x.cost), marginPct: pct(x.revenue - x.cost, x.revenue) });
  const totals = rows.reduce((t, r) => ({ revenue: t.revenue + r._revenue, cost: t.cost + r._cost }), { revenue: 0, cost: 0 });
  const productGross = totals.revenue - totals.cost;

  // Reconciliation with Finance's gross profit (whole dirhams).
  const fin = (v) => toDirhams(v, { allowNegative: true }) ?? 0;
  const services = ["GROOMING", "RELOCATION"].reduce((s, ch) => s + fin(finance.channels[ch]?.revenue) - fin(finance.channels[ch]?.refunds), 0);
  const complimentary = fin(finance.complimentary);
  const freightOnSold = fin(finance.freightOnSold);
  const financeGross = fin(finance.grossProfit);
  const bridge =
    productGross +
    other.saleCharges -
    other.refundsWithoutLines +
    other.salesOrderRevenue -
    other.salesOrderCost -
    other.vanReturnsWithoutLines +
    services -
    complimentary -
    freightOnSold;

  return {
    from: dates.from,
    to: dates.to,
    branchId: branchId || null,
    products: rows.map(({ _revenue, _cost, _profit, ...r }) => ({ ...r, ...out({ revenue: _revenue, cost: _cost }) })),
    categories: [...cats.values()]
      .sort((a, b) => b.revenue - b.cost - (a.revenue - a.cost))
      .map((c) => ({ categoryId: c.categoryId, category: c.category, categoryEn: c.categoryEn, products: c.products, ...out(c) })),
    totals: { products: rows.length, ...out(totals) },
    reconciliation: {
      productGrossProfit: money(productGross),
      saleCharges: money(other.saleCharges),
      refundsWithoutLines: money(other.refundsWithoutLines),
      salesOrderOther: money(other.salesOrderRevenue - other.salesOrderCost),
      vanReturnsWithoutLines: money(other.vanReturnsWithoutLines),
      services: money(services),
      complimentary: money(complimentary),
      freightOnSold: money(freightOnSold),
      calculated: money(bridge),
      financeGrossProfit: money(financeGross),
      difference: money(financeGross - bridge),
    },
  };
}
