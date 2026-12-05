/**
 * fix-inv demo: a "Sold by" unit added by the owner (Carton / كرتونة, counted in pieces). Everything
 * goes through the API and is removed with the rest of the demo. (fix-ops: the two manual stock
 * adjustments it used to make were dropped: stock changes only through purchases, transfers,
 * damaged stock, sales and returns.)
 */
export function planStockAdjustDemo(h) {
  const { at, api, owner } = h;
  at(-12, "08:35", "set sale unit Carton", async () => {
    await api("POST", "/api/sale-units", { name: "كرتونة", nameEn: "Carton", kind: "PIECE" }, owner, { raw: true });
  });
  // fix-ops: stock is no longer adjusted by hand (POST /api/stock-adjustments answers 403
  // MANUAL_STOCK_DISABLED), so the demo has no manual adjustments any more.
}
