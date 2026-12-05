/**
 * fix-ops: "Stock report" (read-only; it replaces "Stock count & adjustment").
 * docs/testing/stock-report-toasts.md
 *
 * One row per product without variants, or per variant, at one location or summed over every
 * active location. Quantities are stock units (pieces, or grams for weight goods); `shown` is what
 * people read (kg with 3 decimals for weight goods). Average cost and stock value are only built
 * when `withCosts` is true (Costs → view); the keys used are also in COST_KEYS, so the
 * hideCostsUnlessAllowed guard would strip them anyway.
 */
import { prisma } from "./prisma.js";
import { d, divRound, fmt, lineAmount, money } from "./money.js";

const norm = (v) => String(v ?? "").trim().toLowerCase();
/** Arabic-Indic / Persian digits → ASCII, so a scanner on an Arabic keyboard layout still matches. */
const asciiDigits = (s) => s.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0));

export function shownQty(qty, sellBy) {
  const n = Number(qty) || 0;
  return sellBy === "WEIGHT" ? (n / 1000).toFixed(3) : String(n);
}

/**
 * @param {string} orgId
 * @param {{ branchId?: string|null, q?: string, categoryId?: string, lowOnly?: boolean, includeInactive?: boolean, withCosts?: boolean }} opts
 */
export async function stockReport(orgId, opts = {}) {
  const branchId = opts.branchId ? String(opts.branchId) : null;
  const needle = asciiDigits(norm(opts.q));
  const categoryId = opts.categoryId ? String(opts.categoryId) : "";
  const withCosts = Boolean(opts.withCosts);

  const branches = await prisma.branch.findMany({
    where: { organizationId: orgId, ...(branchId ? { id: branchId } : { isActive: true }) },
    select: { id: true, name: true, nameEn: true },
  });
  const branchIds = branches.map((b) => b.id);
  const products = await prisma.product.findMany({
    where: {
      organizationId: orgId,
      takesStock: true,
      ...(categoryId ? { categoryId } : {}),
    },
    select: {
      id: true,
      name: true,
      nameEn: true,
      sku: true,
      barcode: true,
      sellBy: true,
      isActive: true,
      categoryId: true,
      productCategory: { select: { id: true, name: true, nameEn: true } },
      saleUnit: { select: { name: true, nameEn: true } },
      inventories: { where: { branchId: { in: branchIds } }, select: { branchId: true, quantity: true, minStockLevel: true, unitCost: true } },
      variants: {
        select: {
          id: true,
          label: true,
          labelEn: true,
          sku: true,
          barcode: true,
          isActive: true,
          stocks: { where: { branchId: { in: branchIds } }, select: { branchId: true, quantity: true, minStockLevel: true, unitCost: true } },
        },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: [{ nameEn: "asc" }, { name: "asc" }],
  });

  const rows = [];
  const add = (p, v, stocks) => {
    const sellBy = p.sellBy || "PIECE";
    let qty = 0;
    let value = 0;
    let costMissing = false;
    let lowAt = 0;
    for (const s of stocks) {
      const q = Number(s.quantity) || 0;
      qty += q;
      if (s.minStockLevel > 0 && q <= s.minStockLevel) lowAt += 1;
      if (q !== 0) {
        if (s.unitCost == null) costMissing = true;
        else value += lineAmount(s.unitCost, q, sellBy);
      }
    }
    // Same rule as the low-stock list (lib/lowStock.js): a balance at or below its level (level 0 =
    // no alert). An item never stocked at the location has no balance row and no level yet.
    const one = branchId ? stocks[0] || null : null;
    const minStockLevel = branchId && one ? one.minStockLevel : null;
    // Average cost per piece (per kg for weight goods), in whole dirhams.
    let avg = null;
    if (branchId && one?.unitCost != null) avg = d(one.unitCost);
    else if (qty > 0 && value > 0) avg = sellBy === "WEIGHT" ? divRound(BigInt(value) * 1000n, qty) : divRound(BigInt(value), qty);
    const row = {
      key: v ? `${p.id}::${v.id}` : p.id,
      productId: p.id,
      variantId: v?.id || null,
      name: p.name,
      nameEn: p.nameEn || p.name,
      variantLabel: v ? v.label : "",
      variantLabelEn: v ? v.labelEn || v.label : "",
      sku: (v ? v.sku : p.sku) || "",
      barcode: (v ? v.barcode : p.barcode) || "",
      categoryId: p.categoryId || null,
      categoryName: p.productCategory?.name || "",
      categoryNameEn: p.productCategory?.nameEn || p.productCategory?.name || "",
      sellBy,
      unit: sellBy === "WEIGHT" ? "kg" : "pc",
      unitName: p.saleUnit?.name || "",
      unitNameEn: p.saleUnit?.nameEn || "",
      isActive: p.isActive !== false && (!v || v.isActive !== false),
      onHand: qty,
      shown: shownQty(qty, sellBy),
      minStockLevel,
      // The level in what people read (kg for weight goods, like `shown`).
      minShown: minStockLevel == null ? null : shownQty(minStockLevel, sellBy),
      low: lowAt > 0,
      lowAt,
    };
    if (withCosts) {
      row.avgCost = avg == null ? null : fmt(avg);
      row.lineValue = fmt(value);
      row.costMissing = costMissing;
      row.valueDirhams = value;
      row.avgDirhams = avg;
    }
    rows.push(row);
  };
  const holds = (list) => list.some((s) => Number(s.quantity) !== 0);
  for (const p of products) {
    // Switched-off products (and drafts) are listed only while they still hold stock, so the
    // report and its stock value cover everything on the shelves.
    if (p.isActive === false && !opts.includeInactive && !holds(p.variants.length ? p.variants.flatMap((v) => v.stocks) : p.inventories)) continue;
    if (p.variants.length) {
      for (const v of p.variants) {
        // Switched-off variants are listed only while they still hold stock.
        if (v.isActive === false && !holds(v.stocks)) continue;
        add(p, v, v.stocks);
      }
    } else {
      add(p, null, p.inventories);
    }
  }

  const filtered = rows.filter((r) => {
    if (opts.lowOnly && !r.low) return false;
    if (!needle) return true;
    const hay = [r.name, r.nameEn, r.variantLabel, r.variantLabelEn, r.sku, r.barcode].map(norm).join(" ");
    return hay.includes(needle);
  });
  const totals = {
    rows: filtered.length,
    lowCount: filtered.filter((r) => r.low).length,
  };
  if (withCosts) {
    const total = filtered.reduce((s, r) => s + r.valueDirhams, 0);
    totals.stockValue = fmt(total);
    totals.valueDirhams = total;
    if (!opts.raw) {
      delete totals.valueDirhams;
      for (const r of filtered) {
        delete r.valueDirhams;
        delete r.avgDirhams;
      }
    }
  }
  const categories = await prisma.category.findMany({
    where: { organizationId: orgId, products: { some: { takesStock: true } } },
    select: { id: true, name: true, nameEn: true },
    orderBy: { name: "asc" },
  });
  return {
    branchId,
    branches: branches.map((b) => ({ id: b.id, name: b.name, nameEn: b.nameEn })),
    withCosts,
    rows: filtered,
    totals,
    categories,
  };
}

/** Recent ledger movements of one product / variant (read-only), newest first. */
export async function stockMovements(orgId, { productId, variantId = null, branchId = null, limit = 20 }) {
  const rows = await prisma.stockMovement.findMany({
    where: {
      organizationId: orgId,
      productId: String(productId),
      ...(variantId ? { variantId: String(variantId) } : {}),
      ...(branchId ? { branchId: String(branchId) } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: Math.min(100, Math.max(1, Number(limit) || 20)),
    select: {
      id: true,
      createdAt: true,
      quantityDelta: true,
      reason: true,
      note: true,
      branch: { select: { name: true, nameEn: true } },
      user: { select: { name: true, nameEn: true, email: true } },
      product: { select: { sellBy: true } },
      transfer: { select: { reference: true } },
      vanReturn: { select: { reference: true } },
      salesOrder: { select: { reference: true } },
      // fix-wo: a stock write-off shows its reason
      stockAdjustment: { select: { source: true, reasonCode: true, note: true } },
    },
  });
  return rows.map((m) => ({
    id: m.id,
    createdAt: m.createdAt,
    reason: m.reason,
    quantityDelta: m.quantityDelta,
    shown: `${m.quantityDelta > 0 ? "+" : ""}${shownQty(m.quantityDelta, m.product?.sellBy)}`,
    note: m.note || "",
    branchName: m.branch?.name || "",
    branchNameEn: m.branch?.nameEn || m.branch?.name || "",
    userName: m.user?.name || m.user?.email || "",
    userNameEn: m.user?.nameEn || m.user?.name || m.user?.email || "",
    reference: m.transfer?.reference || m.vanReturn?.reference || m.salesOrder?.reference || "",
    // fix-wo: WRITE_OFF for a stock write-off (reason code and note), else the movement reason.
    kind: m.stockAdjustment?.source === "WRITE_OFF" ? "WRITE_OFF" : m.reason,
    writeOff: m.stockAdjustment?.source === "WRITE_OFF" ? { reasonCode: m.stockAdjustment.reasonCode, note: m.stockAdjustment.note || "" } : null,
  }));
}

/** Export rows for routes/exports.js ("stockreport"): same filters as the screen. */
export async function stockReportExport(orgId, q, { lang, withCosts, pick }) {
  const data = await stockReport(orgId, {
    branchId: q.branchId || null,
    q: q.q || "",
    categoryId: q.categoryId || "",
    lowOnly: q.lowOnly === "1" || q.lowOnly === "true",
    withCosts,
    raw: true,
  });
  const loc = data.branchId ? pick(lang, data.branches[0]?.name, data.branches[0]?.nameEn) : lang === "ar" ? "كل المواقع" : "All locations";
  const yes = lang === "ar" ? "نعم" : "Yes";
  const columns = ["location", "product", "variant", "sku", "barcode", "category", "quantity", "unit", "lowLevel", "lowStock", ...(withCosts ? ["unitCost", "value"] : [])];
  const rows = data.rows.map((r) => ({
    location: loc,
    product: pick(lang, r.name, r.nameEn),
    variant: pick(lang, r.variantLabel, r.variantLabelEn),
    sku: r.sku,
    barcode: r.barcode,
    category: pick(lang, r.categoryName, r.categoryNameEn),
    quantity: r.sellBy === "WEIGHT" ? Number(r.shown) : r.onHand,
    unit: r.unit,
    lowLevel: r.minShown ?? "",
    lowStock: r.low ? yes : "",
    ...(withCosts ? { unitCost: r.avgDirhams == null ? "" : money(r.avgDirhams), value: money(r.valueDirhams) } : {}),
  }));
  if (withCosts) {
    const totalLabel = lang === "ar" ? "الإجمالي" : "Total";
    rows.push({ location: totalLabel, product: "", variant: "", sku: "", barcode: "", category: "", quantity: "", unit: "", lowLevel: "", lowStock: "", unitCost: "", value: money(data.totals.valueDirhams) });
  }
  return { subtitle: loc, columns, rows };
}

export const STOCK_REPORT_HEAD = {
  variant: ["Variant", "الحجم"],
  barcode: ["Barcode", "الباركود"],
  lowLevel: ["Low-stock level", "حد المخزون المنخفض"],
  lowStock: ["Low stock", "مخزون منخفض"],
};
