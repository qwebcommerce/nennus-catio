/**
 * fix-ops: stock quantities are never changed by hand (docs/testing/stock-report-toasts.md).
 *
 * They change only through purchases / goods received, transfers, damaged stock (van returns),
 * sales, refunds and returns, and the opening stock entered when a product is created. The old
 * manual paths answer 403 MANUAL_STOCK_DISABLED:
 *   - POST  /api/inventory/reconcile                (stock count "apply")
 *   - POST  /api/stock-adjustments                  (add / reduce with a reason)
 *   - PATCH /api/inventory/:productId/:branchId     with quantity / delta (the low-stock level still saves)
 *   - PATCH /api/inventory/variants/:id/:branchId   with quantity / delta
 * Past adjustments and counts stay in the tables, the movement history, the audit log and the GL.
 * fix-wo: the only manual reduce is a stock write-off with a reason (routes/stockWriteOffs.js).
 */
export const MANUAL_STOCK_DISABLED = Object.freeze({
  error: "لا يمكن تعديل المخزون يدوياً. تتغير الكميات فقط بالمشتريات والتحويلات والتالف والمبيعات والمرتجعات.",
  errorAr: "لا يمكن تعديل المخزون يدوياً. تتغير الكميات فقط بالمشتريات والتحويلات والتالف والمبيعات والمرتجعات.",
  errorEn: "Stock can't be changed by hand. Quantities change only through purchases, transfers, damaged stock, sales and returns.",
  code: "MANUAL_STOCK_DISABLED",
});

export function refuseManualStock(res) {
  return res.status(403).json({ ...MANUAL_STOCK_DISABLED });
}
