/**
 * fix-inv demo: a "Sold by" unit added by the owner (Carton / كرتونة, counted in pieces) and two
 * stock adjustments at the warehouse with their reasons (Damaged, Found), so the Stock count &
 * adjustment history, the ledger and the audit log have examples. Everything goes through the API
 * and is removed with the rest of the demo.
 */
export function planStockAdjustDemo(h) {
  const { at, api, owner, S, L, addStock, onHand } = h;
  const where = L.warehouse || L.shop;
  const pickItem = () =>
    S.items.find((x) => x.takesStock && !x.isHouse && x.sellBy !== "WEIGHT" && !x.variantId && onHand(S, where, x) >= 6);
  at(-12, "08:35", "set sale unit Carton", async () => {
    await api("POST", "/api/sale-units", { name: "كرتونة", nameEn: "Carton", kind: "PIECE" }, owner, { raw: true });
  });
  at(-6, "18:10", "set stock adjustment (damaged)", async () => {
    const it = pickItem();
    if (!it) return;
    const r = await api("POST", "/api/stock-adjustments", {
      branchId: where, productId: it.productId, direction: "REDUCE", quantity: 1, reasonCode: "DAMAGED", note: "Torn bag found while unpacking",
    }, owner, { raw: true });
    if (r.status === 201) addStock(S, where, it, -1);
  });
  at(-2, "19:25", "set stock adjustment (found)", async () => {
    const it = pickItem();
    if (!it) return;
    const r = await api("POST", "/api/stock-adjustments", {
      branchId: where, productId: it.productId, direction: "ADD", quantity: 2, reasonCode: "FOUND", note: "Behind the pallet",
    }, owner, { raw: true });
    if (r.status === 201) addStock(S, where, it, 2);
  });
}
