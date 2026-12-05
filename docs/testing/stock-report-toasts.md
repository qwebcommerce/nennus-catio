# Stock report, toasts on setup / stock screens, supplier form

Three changes from the December 2026 round:

1. Every action on the grooming packages / hours, transfer, pet types, delivery setup, damaged stock and
   purchases screens now shows the app's standard toast. Only the feedback changed, not the behaviour.
2. The quick **Add supplier** form on Purchases has labelled fields, required markers, inline errors and a primary button.
3. **Stock count & adjustment** becomes a read-only **Stock report** (AR «تقرير المخزون»). Stock can no longer be changed by hand.

## 1. Toasts

| Screen | Success toast | Failure |
|---|---|---|
| Grooming setup → packages | Package added, price saved, package activated / deactivated | Error toast plus the message at the top (`groom-msg`, `role="alert"`) |
| Grooming setup → grooming hours | Hours added / saved / closed / reopened / deleted | Same. Overlap and stale-edit messages still appear at the top |
| Transfer | "Saved as TR-…" | Error toast plus the inline error |
| Pet types, Delivery setup | Added, saved, activated / deactivated, deleted | Error toast plus the inline alert (`setup-msg`) |
| Damaged stock | Sold, written off | Error toast |
| Purchases (suppliers, receive) | Supplier added / saved / activated / deactivated / deleted; purchase received | Error toast plus the alert (`purchases-msg`) |
| Categories | Already used toasts. No change | |

**Check:** add a grooming package and change its price. Each action shows a green toast. Add overlapping grooming hours:
a red toast appears and the message stays at the top.

## 2. Add supplier form (Purchases)

- The fields are Name \*, Phone, and Payment terms (days). The note "Fields marked \* are required" sits above them.
- **Add supplier** is a primary (filled) button, the same style as Save on the other forms. It is at least 44 px high.
- With no name, the error "Enter the supplier's name" appears under the field, the field gets a red border and the cursor goes there.
  Nothing is sent to the server.
- Payment terms outside 0–365 show the error under the terms field. The server's `TERMS_INVALID` lands there too.
- On success a toast appears ("Supplier "…" added") and the form is cleared.
- The row editor in the list also has inline errors and a primary Save button.

## 3. Stock report

**Where:** Inventory → **Stock report** (route `/count`). The permission is unchanged: `stockCount` = Warehouses → edit.
It is now labelled "Stock report", and the Warehouses → edit action reads
"Transfers, stock report, low-stock levels (no manual stock changes)".

- **Location:** one location (the active one by default) or **All locations** (the sum of every active location, with a "Low at N locations" column).
- **Columns:** Product / variant, SKU / barcode, On hand, Unit, Low-stock level (with a "Low" badge).
  Weight goods are shown in kg with 3 decimals, and so is their level.
  Users with **Costs → view** also see the average cost and stock value, and the total value. The server removes these fields for everyone else.
- **Filters:** search (name, SKU, barcode; Arabic-Indic digits work; a barcode scan filters to the item and focuses its row),
  category, and **Low stock only**.
- **Rows:** one per product, or one per variant. Inactive products and variants appear only while they still hold stock.
  The low rule matches the low-stock list: on hand ≤ level, and level 0 means no alert.
- **Export:** CSV / Excel (needs Warehouses → export). The file is named `stockreport-<lang>.<csv|xlsx>` and adds a Total row when costs are shown.
  **Print:** prints the table with the location in the heading.
- **Movements:** the button on each row lists the latest movements for that item: purchase / receipt, transfer, sale, return,
  past adjustments, website orders and cancellations, with the user and the reference.

API: `GET /api/stock-report?branchId=&q=&categoryId=&lowOnly=1&includeInactive=1` and
`GET /api/stock-report/movements?productId=&variantId=&branchId=`. Export: `GET /api/exports/stockreport?format=csv|xlsx`.

### Manual stock changes removed

| Path | Now |
|---|---|
| `POST /api/stock-adjustments` (Adjustment tab) | 403 `MANUAL_STOCK_DISABLED` (bilingual). `GET` history still works |
| `POST /api/inventory/reconcile` (Count tab "Apply count") | 403 `MANUAL_STOCK_DISABLED` |
| `PATCH /api/inventory/:productId/:branchId` with `quantity` or a non-zero delta | 403. Sending only `minStockLevel` still saves the low-stock level |
| Product form, existing product (and saved variants) | Read-only "On hand at this location" plus a hint. The low-stock level stays editable. **Opening stock when creating a product stays** |
| Excel product import | The Stock column is the opening stock of **new** products only. Existing products keep their stock (the low-stock level is still updated) |

Stock changes only through purchases / goods received, transfers, van returns and damaged stock, sales and returns, website orders,
and opening stock on new products. Past `StockAdjustment` rows, `ADJUSTMENT` movements, their journals and the audit log are kept.
The demo data no longer makes manual adjustments (the "Carton" sale unit stays). Demo load → remove still leaves every table identical.

Open point (solved by `stock-write-off.md`): a shop had no way to write off damaged or lost stock except through van returns / damaged stock.

## Tests

Suite `tests/fix-ops/ops/` (`run.sh api|ui`, part of `run-full.sh`).

- **API:** the manual endpoints are refused and nothing changes (stock, movements, audit). The low-stock level still saves.
  Past adjustments stay readable. Purchase, transfer, sale and refund still move stock. Excel import gives opening stock to new products only.
  The report covers one location, the filters, inactive items, all locations, costs hidden without Costs → view,
  and CSV / Excel export (403 without Warehouses → export).
- **UI:** toasts on grooming packages / hours, transfer, pet types and delivery setup. The supplier form (required marker, inline errors, primary button, toast).
  The stock report as admin and as a user without costs. The read-only product form. Arabic 390 phone. 1024 touch (44 px targets, no sideways scroll).
  Screenshots are in `shots/ops/`.
