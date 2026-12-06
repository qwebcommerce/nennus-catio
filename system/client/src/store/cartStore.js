import { create } from "zustand";
import { lineDirhams, riyals } from "../utils/money.js";

/**
 * حالة سلة POS — كميات وأسعار لكل فرع
 */
function pickUnitPrice(product) {
  return Math.round(Number(product.price) * 100) / 100;
}

/**
 * fix-pp: the cost a sale of this line will record: the location's average cost, else the variant's
 * (variant lines) or the product's purchase price. Only present for staff allowed to see costs
 * (the server leaves cost fields out for the others), so the below-cost hint never shows for them.
 */
function pickCost(product, variant = null) {
  const stock = variant ? variant.stocks?.[0] : product.inventories?.[0];
  const raw = stock?.unitCost != null && stock.unitCost !== "" ? stock.unitCost : variant ? variant.cost : product.cost;
  if (raw == null || raw === "") return null;
  const c = Number(raw);
  return Number.isNaN(c) ? null : c;
}

export function cartLineKey(productId, variantId) {
  return variantId ? `${productId}:${variantId}` : String(productId);
}

/** Line amount in riyals, worked out in whole dirhams (weight lines round like the server). */
export function lineAmount(line) {
  return riyals(lineDirhams(line.unitPrice, line.quantity, line.sellBy));
}

function mapCartLine(i) {
  const productId = i.productId;
  return {
    lineKey: i.lineKey || cartLineKey(productId, i.variantId),
    productId,
    variantId: i.variantId || null,
    variantLabel: i.variantLabel || null,
    sellBy: i.sellBy === "WEIGHT" ? "WEIGHT" : "PIECE",
    name: i.name,
    nameEn: i.nameEn ?? null,
    imageUrl: i.imageUrl,
    petType: i.petType,
    unitName: i.unitName || null,
    unitNameEn: i.unitNameEn || null,
    unitPrice: Number(i.unitPrice),
    cost: i.cost != null ? Number(i.cost) : null,
    quantity: Math.max(1, Math.floor(Number(i.quantity) || 1)),
    maxStock: Math.max(0, Math.floor(Number(i.maxStock) || 0)),
  };
}

export const useCartStore = create((set, get) => ({
  branchId: null,
  items: [],
  setBranchId: (branchId) => set({ branchId }),

  /** يحدّث أسطر السلة من أسعار الكتالوج الحالية (بعد جلب المنتجات) */
  syncLinePricesFromProducts: (products) =>
    set((state) => {
      const map = new Map(products.map((p) => [p.id, p]));
      return {
        items: state.items.map((i) => {
          const p = map.get(i.productId);
          if (!p) return i;
          const v = i.variantId ? (p.variants || []).find((x) => x.id === i.variantId) : null;
          if (i.variantId && !v) return i;
          return {
            ...i,
            unitPrice: v ? Number(v.price) : pickUnitPrice(p),
            cost: pickCost(p, v),
            name: v ? `${p.name} · ${v.label}` : p.name,
            nameEn: v ? `${p.nameEn || p.name} · ${v.labelEn || v.label}` : p.nameEn || null,
          };
        }),
      };
    }),

  /**
   * @param {object} product
   * @param {number} qty
   * @param {{ variant?: object }} [opts]
   */
  addProduct: (product, qty = 1, opts = {}) => {
    const variant = opts.variant || null;
    const sellBy = product.sellBy === "WEIGHT" ? "WEIGHT" : "PIECE";
    const stock = variant
      ? variant.stocks?.[0]?.quantity ?? 0
      : product.inventories?.[0]?.quantity ?? 0;
    const lineKey = cartLineKey(product.id, variant?.id);
    const unitPrice = variant ? Number(variant.price) : pickUnitPrice(product);
    const cost = pickCost(product, variant);
    set((state) => {
      const existing = state.items.find((i) => i.lineKey === lineKey);
      const nextQty = (existing?.quantity ?? 0) + qty;
      if (nextQty > stock) return state;
      if (existing) {
        return {
          items: state.items.map((i) =>
            i.lineKey === lineKey
              ? {
                  ...i,
                  quantity: nextQty,
                  name: variant ? `${product.name} · ${variant.label}` : product.name,
                  nameEn: variant
                    ? `${product.nameEn || product.name} · ${variant.labelEn || variant.label}`
                    : product.nameEn || null,
                  unitPrice,
                  cost,
                }
              : i
          ),
        };
      }
      return {
        items: [
          ...state.items,
          {
            lineKey,
            productId: product.id,
            variantId: variant?.id || null,
            variantLabel: variant?.label || null,
            sellBy,
            name: variant ? `${product.name} · ${variant.label}` : product.name,
            nameEn: variant
              ? `${product.nameEn || product.name} · ${variant.labelEn || variant.label}`
              : product.nameEn || null,
            imageUrl: product.imageUrl,
            petType: product.petType,
            // fix-pui: the "Sold by" unit shown in the till's cart table.
            unitName: product.saleUnit?.name || null,
            unitNameEn: product.saleUnit?.nameEn || null,
            unitPrice,
            cost,
            quantity: qty,
            maxStock: stock,
          },
        ],
      };
    });
  },

  setQuantity: (lineKey, quantity) => {
    const q = Math.max(1, Math.floor(quantity));
    set((state) => ({
      items: state.items.map((i) => {
        if (i.lineKey !== lineKey) return i;
        const max = i.maxStock ?? q;
        return { ...i, quantity: Math.min(q, max) };
      }),
    }));
  },

  removeLine: (lineKey) =>
    set((state) => ({
      items: state.items.filter((i) => i.lineKey !== lineKey),
    })),

  clear: () => set({ items: [] }),

  /** استرجاع سلة معلّقة — يجب أن تكون الأصناف بنفس شكل عناصر السلة */
  replaceAll: (items) =>
    set({
      items: Array.isArray(items) ? items.map(mapCartLine) : [],
    }),

  total: () => {
    const items = get().items;
    // Summed in dirhams so the total is exact (0.10 + 0.20 = 0.30).
    return riyals(items.reduce((s, i) => s + lineDirhams(i.unitPrice, i.quantity, i.sellBy), 0));
  },
}));
