/**
 * fix-pp: purchase prices (cost), average cost per location, margins and who may see them
 * (docs/testing/product-pricing.md).
 *
 * - Product.cost / ProductVariant.cost: the purchase price entered on the product form (per piece,
 *   or per kg for weight goods), whole dirhams. Purchase receiving also writes Product.cost (the
 *   last purchase cost).
 * - Inventory.unitCost / VariantStock.unitCost: the weighted average cost at a location, kept by
 *   receiving (lib/purchaseReceive.js → lib/stockLedger.js). That is the cost a sale uses.
 * - A sale from a location with no average yet uses the purchase price of the variant (variant
 *   lines) or of the product (others): saleUnitCost().
 * - Permission `costs` (lib/permissions.js): view = see costs and margins, edit = set purchase prices.
 *   Without view, the routers that use hideCostsUnlessAllowed leave every cost field out of their
 *   JSON answers.
 */
import { prisma } from "./prisma.js";
import { d, divRound, lineAmount } from "./money.js";
import { hasModule } from "../middleware/auth.js";
import { lockLedger, postJournals } from "./ledger/engine.js";
import { postPending } from "./ledger/runner.js";

/** Keys that carry a cost, a stock value or a margin in API answers. */
export const COST_KEYS = new Set([
  "cost",
  "unitCost",
  "costAmount",
  "complimentaryCost",
  "receiptUnitCost",
  "lineValue",
  "costMissing",
  "avgCost",
  "costs",
  "margin",
  "marginPct",
  "markupPct",
  "profit",
  "costSummary",
]);

export async function canSeeCosts(req) {
  return hasModule(req, "costs", "view");
}

export async function canEditCosts(req) {
  return (await hasModule(req, "costs", "view")) && (await hasModule(req, "costs", "edit"));
}

/** Deep copy of an API value without the cost keys (plain objects and arrays only). */
export function stripCosts(value) {
  if (Array.isArray(value)) return value.map(stripCosts);
  if (!value || typeof value !== "object" || value instanceof Date || Buffer.isBuffer(value)) return value;
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    if (COST_KEYS.has(key)) continue;
    out[key] = stripCosts(v);
  }
  return out;
}

/**
 * Router middleware (after authMiddleware): answers of staff without Costs → view lose every cost
 * field. Works on whatever the handlers send with res.json.
 */
export async function hideCostsUnlessAllowed(req, res, next) {
  try {
    if (!req.user || (await canSeeCosts(req))) return next();
    const json = res.json.bind(res);
    res.json = (body) => json(res.statusCode >= 400 ? body : stripCosts(body));
    return next();
  } catch (e) {
    return next(e);
  }
}

/**
 * Unit cost of a sale line (whole dirhams): the location's weighted average, else the purchase
 * price of the variant (variant lines) or of the product, else 0 (no cost known at all).
 */
export function saleUnitCost(stockRow, product, variant = null) {
  if (stockRow?.unitCost != null) return d(stockRow.unitCost);
  const own = variant ? variant.cost : product?.cost;
  return own != null ? d(own) : 0;
}

/**
 * Cost of a sale line as recorded at the sale (costAmount); for old lines without one, the purchase
 * price (variant, else product) × quantity — weight goods: grams × cost per kg / 1000.
 */
export function recordedLineCost(item) {
  if (item?.costAmount != null) return d(item.costAmount);
  const unit = item?.variant ? item.variant.cost : item?.product?.cost;
  return unit != null ? lineAmount(unit, item.quantity || 0, item.product?.sellBy) : 0;
}

/** Purchase price for stock coming in without a cost (opening stock, counts): variant, else product. */
export async function purchasePriceOf(db, { productId, variantId = null }) {
  if (variantId) {
    const v = await db.productVariant.findUnique({ where: { id: variantId }, select: { cost: true } });
    return v?.cost ?? null;
  }
  const p = await db.product.findUnique({ where: { id: productId }, select: { cost: true } });
  return p?.cost ?? null;
}

/** Profit figures for a selling price against a cost (both whole dirhams). null when unknown. */
export function marginOf(price, cost) {
  if (cost == null || price == null) return null;
  const p = d(price);
  const c = d(cost);
  const profit = p - c;
  return {
    profit,
    // Percentages with one decimal, rounded half away from zero.
    marginPct: p > 0 ? divRound(BigInt(profit) * 1000n, BigInt(p)) / 10 : null,
    markupPct: c > 0 ? divRound(BigInt(profit) * 1000n, BigInt(c)) / 10 : null,
  };
}

/**
 * Pricing summary of a product row (Prisma, dirhams) for the product list: purchase price, selling
 * prices, margins, and whether a purchase price is missing. A product with active variants is
 * summarised over them: the lowest margin, and "missing" when any active variant has no cost.
 */
export function pricingSummary(product) {
  const variants = (product.variants || []).filter((v) => v.isActive !== false);
  if (variants.length) {
    const rows = variants.map((v) => ({ id: v.id, price: d(v.price), cost: v.cost != null ? d(v.cost) : null }));
    const withCost = rows.filter((r) => r.cost != null);
    const margins = withCost.map((r) => marginOf(r.price, r.cost)).filter((m) => m && m.marginPct != null);
    const low = margins.length ? margins.reduce((a, b) => (b.marginPct < a.marginPct ? b : a)) : null;
    return {
      variants: true,
      missingCost: withCost.length < rows.length,
      belowCost: withCost.some((r) => r.price < r.cost),
      costMin: withCost.length ? Math.min(...withCost.map((r) => r.cost)) : null,
      costMax: withCost.length ? Math.max(...withCost.map((r) => r.cost)) : null,
      marginPct: low ? low.marginPct : null,
    };
  }
  const m = marginOf(product.price, product.cost);
  const w = product.wholesalePrice != null ? marginOf(product.wholesalePrice, product.cost) : null;
  return {
    variants: false,
    missingCost: product.cost == null,
    belowCost: product.cost != null && (d(product.price) < d(product.cost) || (product.wholesalePrice != null && d(product.wholesalePrice) < d(product.cost))),
    costMin: product.cost != null ? d(product.cost) : null,
    costMax: product.cost != null ? d(product.cost) : null,
    marginPct: m ? m.marginPct : null,
    wholesaleMarginPct: w ? w.marginPct : null,
  };
}

/**
 * Stock rows of a product (no variant) or of a variant that have no unit cost yet get `cost`
 * (whole dirhams). Rows that already have a weighted average are never touched.
 * Returns [{ branchId, value }] — the stock value each location gained (quantity × cost).
 */
export async function fillEmptyUnitCosts(tx, { productId, variantId = null, cost }) {
  if (cost == null) return [];
  const sellBy = (await tx.product.findUnique({ where: { id: productId }, select: { sellBy: true } }))?.sellBy;
  const rows = variantId
    ? await tx.$queryRaw`SELECT id, "branchId", quantity FROM "VariantStock" WHERE "variantId" = ${variantId} AND "unitCost" IS NULL ORDER BY id FOR UPDATE`
    : await tx.$queryRaw`SELECT id, "branchId", quantity FROM "Inventory" WHERE "productId" = ${productId} AND "unitCost" IS NULL ORDER BY id FOR UPDATE`;
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  if (variantId) await tx.variantStock.updateMany({ where: { id: { in: ids }, unitCost: null }, data: { unitCost: cost } });
  else await tx.inventory.updateMany({ where: { id: { in: ids }, unitCost: null }, data: { unitCost: cost } });
  return rows
    .map((r) => ({ branchId: r.branchId, quantity: Number(r.quantity) || 0, value: lineAmount(cost, Math.max(0, Number(r.quantity) || 0), sellBy) }))
    .filter((r) => r.quantity > 0);
}

/**
 * Before costs are filled: post the organisation's pending journals, so a stock movement still
 * waiting is not valued again at the new cost.
 */
export async function settleLedgerBeforeFill(orgId) {
  try {
    await postPending(orgId, { chunk: 300, maxChunks: 4 });
  } catch (e) {
    console.error("[costs] ledger catch-up failed:", e?.message || e);
  }
}

/**
 * The stock value gained by filling empty unit costs goes into the ledger at once: inventory up,
 * opening balance equity (stock that was there without a cost) up, per location, as a valuation
 * journal. A failure is logged; the daily stock valuation then brings the ledger in line.
 */
export async function postCostFill(orgId, { userId = null, refId, fills, label = "" }) {
  const byBranch = new Map();
  for (const f of fills || []) if (f.value) byBranch.set(f.branchId, (byBranch.get(f.branchId) || 0) + f.value);
  if (!byBranch.size) return { posted: 0 };
  try {
    return await prisma.$transaction(async (tx) => {
      await lockLedger(tx, orgId);
      const stamp = Date.now();
      const specs = [...byBranch.entries()].map(([branchId, value]) => ({
        sourceType: "INVENTORY_VALUATION",
        sourceId: `COST_FILL:${refId}:${branchId}`,
        event: `FILL:${stamp}`,
        kind: "VALUATION",
        eventDate: new Date(stamp),
        branchId,
        createdByUserId: userId,
        description: `تقييم مخزون بلا تكلفة بسعر الشراء ${label}`.trim(),
        descriptionEn: `Stock without a cost valued at the purchase price ${label}`.trim(),
        lines: [
          { key: "INVENTORY", debit: value, branchId },
          { key: "OPENING_EQUITY", credit: value, branchId },
        ],
      }));
      const res = await postJournals(tx, orgId, specs, { userId });
      return { posted: res.filter((r) => r.status === "POSTED").length };
    }, { maxWait: 10000, timeout: 30000 });
  } catch (e) {
    console.error("[costs] cost fill journal failed:", e?.message || e);
    return { posted: 0, error: e?.message || String(e) };
  }
}

/**
 * Current average cost per location of a product and its variants (for the product form), with the
 * quantity on hand. Money in whole dirhams.
 */
export async function averageCosts(orgId, productId) {
  const product = await prisma.product.findFirst({
    where: { id: productId, organizationId: orgId },
    select: {
      id: true, cost: true, sellBy: true,
      inventories: { select: { branchId: true, quantity: true, unitCost: true, branch: { select: { id: true, name: true, nameEn: true } } } },
      variants: {
        select: {
          id: true, label: true, labelEn: true, cost: true,
          stocks: { select: { branchId: true, quantity: true, unitCost: true, branch: { select: { id: true, name: true, nameEn: true } } } },
        },
      },
    },
  });
  if (!product) return null;
  const row = (r) => ({ branchId: r.branchId, location: r.branch?.name || "", locationEn: r.branch?.nameEn || r.branch?.name || "", quantity: r.quantity, unitCost: r.unitCost });
  return {
    productId: product.id,
    sellBy: product.sellBy,
    cost: product.cost,
    locations: product.inventories.map(row),
    variants: product.variants.map((v) => ({ id: v.id, label: v.label, labelEn: v.labelEn, cost: v.cost, locations: v.stocks.map(row) })),
  };
}
