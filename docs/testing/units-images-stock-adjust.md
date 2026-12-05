# "Sold by" units, uploaded extra images, stock count & adjustment

> **Superseded (December 2026):** the count and adjustment parts were replaced by the read-only Stock report; manual stock changes are refused. See `stock-report-toasts.md`.

Branch `fix-inv`. Three changes to the stock screens:

1. **"Sold by" units** are a list the organisation manages, not two fixed options.
2. **Extra product images** are uploaded as files, not typed as URLs.
3. **Stock count** becomes **Stock count & adjustment** (AR «جرد وتعديل المخزون»): you can now add or reduce one product's stock with a reason.

## What changed

| Area | Change |
|---|---|
| Units table | New `SaleUnit` table per organisation (Arabic and English name, kind `PIECE` / `WEIGHT`, active, order, version). It is seeded with **Piece** («بالقطعة») and **Weight (kg)** («بالوزن (كغ)»). The default ids are deterministic (`su` + md5(org:kind)), so seeding is safe to run twice. Migration `20261217100000_sale_units_stock_adjust` creates the defaults for every organisation and points existing products at the unit of their kind. The `Product` version trigger is off during the backfill, so product versions do not change. |
| Unit kind | `Product.sellBy` still drives stock behaviour (WEIGHT = stock in grams and price per kg; nothing else changed). It is now always copied from the chosen unit's kind. A request that sends only `sellBy` still works: it keeps the current unit if the kind matches, otherwise it takes the first active unit of that kind. |
| API | `/api/sale-units` (Products permissions: view / create / edit / delete). The list includes `productCount`. Names are required (max 40 characters); duplicates give 409 `DUPLICATE_NAME`. A PATCH needs `version` (428 / 409). You cannot change a unit's kind while products use it (409 `UNIT_KIND_IN_USE`). You cannot delete a unit that products use (409 `IN_USE` with the count); the client offers **Deactivate instead**. A turned-off unit stays on the products that already use it but is no longer offered for new choices. Audit actions `PRODUCT_UNIT_CREATE/UPDATE/DELETE` are in the Stock group of the audit filters. |
| Product form | The "Sold by" list shows the organisation's units; weight units are labelled "(per kg)". The **Manage units** link opens a `UxDialog` above the product form. In the dialog you can add a unit, edit a row in place (the kind is locked while the unit is used), turn a unit off or on, and delete it (confirmed in place; if the unit is used, you get the refusal with the count and **Deactivate instead**). The product form's list refreshes when you close the dialog. |
| Excel | A new **Sold by** column. Export writes the unit name. Import matches the name in English or Arabic against active units; an unknown name gives the row error «وحدة غير معروفة: …». |
| Extra images | "More images" replaces the URL text box. You can pick several files at once. Rules: JPEG / PNG / WebP only, 2 MB each, at most 8 images; a wrong file gets a message in the form. Each image shows a preview with **×** to remove it and ‹ › to reorder it; new images are tagged "New". The files are uploaded when you press Save, in order, through the same endpoint as the cover image (`lib/storage.js`), and are linked to the product. Images that already have a URL are still shown and can be removed. The existing cleanup deletes bucket objects that no product shows any more. The shop's product page shows the cover and then the extra images. |
| Stock count & adjustment | New name in the menu, the page title and the permission labels (the permission is unchanged: `stockCount` = Warehouses → edit). The page has two tabs: **Count**, as before plus an optional count note, and **Adjustment (add / reduce)**. |
| Adjustment tab | The form has: product or variant (search by name or barcode, the scanner works, and inactive and draft products are included); the location from the top of the page; Add / Reduce; quantity (whole pieces, or kg with up to 3 decimals); reason (Damaged, Expired, Lost / theft, Found, Gift / sample, Correction, Other); and a note, which is required for Other. It shows the quantity on hand now and after the adjustment. Reducing below zero is blocked on the screen and by the server (400 with `onHand`). Below the form is the history of adjustments at the location. |
| Adjustment server | `POST /api/stock-adjustments` (Warehouses → edit; non-admin staff tied to another location get 403). It locks the stock row and moves stock only through `stockLedger.moveStock` (reason `ADJUSTMENT`). An Add uses the current average cost. It also writes a `StockAdjustment` row (before / after / reason / note / cost / value) and the `STOCK_ADJUST` audit entry: user, location, a summary such as "Add 5 Food box at Main branch: 8 -> 13. Reason: Found (note)", and metadata without cost. The GL posts through the existing stock-movement hook: INVENTORY against Stock adjustments (5500), the same as count differences. `GET /api/stock-adjustments?branchId=&productId=&limit=` lists the history. Cost fields are removed for users without the Costs permission (the value is exposed as `lineValue`). |
| Count note | The count's reason or note now appears in the audit summary of the `INVENTORY_RECONCILE` entry ("… Reason: month-end count"). |
| Errors | New messages are in both languages in `errorMessages.js`; `npm run check:errors` passes. |
| Translations | `client/src/i18n/translationsInv.js` (merged last in `translations.js`). |
| Demo data | Adds a "Carton" unit, plus two adjustments at the warehouse: Reduce 1 (Damaged) and Add 2 (Found). Demo load followed by remove leaves the tables identical. |

### Decisions

- `sellBy` is kept as the product's kind rather than replaced. About 70 files rely on it (POS weighing, grams in stock, per-kg prices, the website). A unit is a label plus a kind, so custom units such as "Carton" or "Loose (kg)" behave exactly like Piece or Weight.
- Units are org-wide and use the Products permissions; there is no separate setup screen. They are managed only from the product form.
- An adjustment is a ledger `ADJUSTMENT` movement, not a new movement reason. This way the stock valuation, the movement history and the GL treat it exactly like a count difference.
- GIF is not offered for extra images because the upload endpoint rejects it.

## Tests

The suite is `SCRATCH/tests/fix-inv/inv/` (`run.sh api|ui`, each on a fresh seeded database).

**`api-test.cjs` (125 checks)**
- Default units and the migration, tested on a separate database: product versions are unchanged and every product has a unit.
- Create, edit, `version` (428 / 409), duplicates.
- The kind follows the unit; the kind is locked while a unit is used.
- Delete is refused with the count; deactivate works instead.
- Permissions, and the audit group and filters.
- Excel export and import with "Sold by" (unknown unit → row error).
- The POS sells a custom weight unit by grams.
- Images:
  - Several images are uploaded and the gallery is saved in order.
  - The shop API returns the images.
  - Removed images are deleted from storage.
- Adjustments:
  - Add and Reduce go through the ledger.
  - Validation and both-language errors (direction, reason, note required for Other, quantity, variant required, below zero).
  - Weight goods: kg with 3 decimals, stored as grams.
  - Variants.
  - A product with no average cost yet.
  - GL lines: Inventory against Stock adjustments (5500).
  - `STOCK_ADJUST` audit entry and filter.
  - History list; cost fields are hidden without the Costs permission.
  - Location and permission checks.
- The count reason appears in the audit summary.

**`ui-test.cjs` (80 checks, Playwright Chromium)**
- EN 1280:
  - Units dialog from the product form: add, edit in place, refused delete with **Deactivate instead**, delete of an unused unit. The dialog stays above the form and the form's list refreshes.
  - Extra images: pick several, previews, remove, reorder, save; the shop product page shows them.
  - Stock count & adjustment: menu name, tabs, add, reduce, below-zero refusal, weight in kg, history.
  - Count note, and the audit screen filtered to "Stock adjusted".
- AR 390 phone: adjustment, units dialog and images in Arabic, RTL, no sideways scroll.
- 1024 touch: an adjustment and the units dialog by tapping; buttons are at least 44 px.
- Sales role: no stock count or adjustment in the menu, and no unit management.

Screenshots (`SCRATCH/tests/fix-inv/shots/inv/`):
- `01-en_units_dialog`, `02-en_units_inline_edit`, `03-en_units_delete_ask`, `04-en_units_delete_refused`
- `05-en_gallery_picked`, `06-en_gallery_saved`, `07-en_shop_product_images`
- `08-en_adjust_empty`, `09-en_adjust_added`, `10-en_adjust_below_zero`, `11-en_audit_stock_adjust`
- `12-ar390_adjust`, `13-ar390_units_dialog`, `14-ar390_gallery`
- `15-t1024_adjust`, `16-t1024_units_dialog`, `17-sales_no_count`

### Existing tests adapted (the UI changed legitimately)

- `bday/business-day.cjs`, `createProduct`:
  - "Sold by" is now picked by its label ("Piece" / "Weight (kg) (per kg)"), because the option values are unit ids.
  - The cover image input is now selected as `input[type=file]:not([data-testid=gallery-input])`, because the form has a second file input for extra images.

No other test changed.

### Full regression

`run-full.sh`: each suite runs on a fresh database.

| Suite | Result |
|---|---|
| fix-inv | API 125/125, UI 80/80 |
| co | API 89/89, UI 286/286 |
| Business day | 323/323 (after the two adaptations above) |
| rd | API 164/164, UI 103/104 in the full run; the rerun gave 104/104 (a timing-sensitive driver-returns check) |
| ra | 202 + 131 |
| so | 150 + 116 |
| vr | 125 + 76 |
| rb | 155 + 106 |
| rc | 213 + 129 |
| re | 165 + 109 |
| rg | 105 + 255 |
| menu | 64 + 186 |
| pp | 156 + 214 |
| gl2 | 195 + 179; demo load → remove identical (119 tables, 41/41) |
| gl1 | 169 + 102, backfill 43 |
| hw | 150/150 |
| ux | 129 + 99 |
| dlg | guard 4/4; UI 254/256 (see below) |

Two dlg UI checks fail: "Appointments: move booking". The test moves the next demo booking to the next day at 16:30. On 4 December 2026 that day is a Sunday, when the demo grooming hours are 10:00–18:00. The server answers 400 "That time is outside grooming hours". This depends on the date, and the grooming and appointment code is not changed on this branch.

`npm run check:errors` passes and the client build succeeds. `prisma migrate diff` (migrations → schema) shows only the drift that already existed before this branch; nothing from fix-inv.
