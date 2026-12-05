/**
 * fix-inv demo: a "Sold by" unit added by the owner (Carton / كرتونة, counted in pieces), and
 * (fix-wo) two stock write-offs with their reasons. Everything goes through the API and is removed
 * with the rest of the demo. (fix-ops: the two manual stock
 * adjustments it used to make were dropped: stock changes only through purchases, transfers,
 * damaged stock, sales and returns.)
 */
export function planStockAdjustDemo(h) {
  const { at, api, owner, S, L, addStock, onHand } = h;
  at(-12, "08:35", "set sale unit Carton", async () => {
    await api("POST", "/api/sale-units", { name: "كرتونة", nameEn: "Carton", kind: "PIECE" }, owner, { raw: true });
  });
  // fix-ops: stock is no longer adjusted by hand (POST /api/stock-adjustments answers 403
  // MANUAL_STOCK_DISABLED), so the demo has no manual adjustments any more.

  // fix-wo: two stock write-offs (the only manual way to reduce stock), so the Write-offs list, the
  // stock report movements, the GL (5500) and the audit log have examples.
  // At the shop and only from well-stocked items, so the warehouse stock the sales orders, B2B notes
  // and transfers plan with is never touched.
  const pick = (where) =>
    S.items.find((x) => x.takesStock && !x.isHouse && x.sellBy !== "WEIGHT" && !x.variantId && onHand(S, where, x) >= 12);
  const writeOff = (day, time, label, where, quantity, reasonCode, note) =>
    at(day, time, `write off (${label})`, async () => {
      const it = where && pick(where);
      if (!it) return;
      const r = await api("POST", "/api/stock-writeoffs", {
        clientMutationId: `demo-wo-${label}`, branchId: where, productId: it.productId, quantity, reasonCode, note,
      }, owner, { raw: true });
      if (r.status === 201) addStock(S, where, it, -quantity);
    });
  writeOff(-6, "18:10", "damaged", L.shop || L.warehouse, 1, "DAMAGED", "Torn bag found while unpacking");
  writeOff(-2, "19:25", "expired", L.shop || L.warehouse, 2, "EXPIRED", "Past the best-before date");
}
