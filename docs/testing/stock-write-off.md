# Stock write-off

The owner removed all manual stock changes (see `stock-report-toasts.md`). That left no way to take damaged, expired,
lost or stolen goods out of stock in the shop. **Stock write-off** fills the gap. It can only **reduce** stock, and it always needs a reason.
Manual adjustments and counts stay refused (403 `MANUAL_STOCK_DISABLED`). There is still no way to add stock by hand.

## Where

- **Inventory → Stock report** (`/count`) stays read-only. It gets:
  - a **Write off** button on each row (only when one location is chosen, the item has stock and is active)
  - a **Write off stock** button and a **Write-off history** link at the top
- **Inventory → Stock write-offs** (`/stock-writeoffs`, AR «شطب المخزون») is the list. It has a **New write-off** button.
- Damaged stock (van returns) is unchanged. Those goods never re-enter sellable stock, so they are not written off here.

## The dialog

| Field | Rule |
|---|---|
| Location \* | Staff tied to a location can only use that location (the field is locked). Inactive locations are refused |
| Product / variant \* | Search by name, SKU or barcode, or scan the barcode while the dialog is open. Only active items with stock at the location are listed. A row action pre-fills it |
| Quantity \* | Whole pieces, or kg with up to 3 decimals for weight goods. Arabic-Indic digits work. It must be above 0 and can't exceed the quantity on hand |
| Reason \* | Damaged, Expired, Lost, Theft, Used in-store / sample, Other |
| Note | Optional, up to 300 characters. **Required for Other** |
| Photo | Optional. A JPEG, PNG or WebP image, at most 6 MB, with its metadata removed. Stored through `lib/storage.js` as a private `BusinessFile` (purpose `WRITE_OFF_PHOTO`) |

- The dialog shows **On hand now** and **After the write-off**. With Costs → view it also shows the value at the average cost.
- Errors appear under each field and the cursor moves to the first one. Server errors land on their field (`field` in the answer).
- On success a toast appears ("Wrote off 2 pc of …"), the dialog closes and the report reloads.
- Each opened dialog has one request id (`clientMutationId`). A double tap, or a retry after a lost answer, saves only once.

## Server

`routes/stockWriteOffs.js`:

| Endpoint | Right |
|---|---|
| `GET /api/stock-writeoffs/reasons` | `stockWriteOff.view` |
| `GET /api/stock-writeoffs/stock?branchId=&q=`: items with stock (for the dialog) | `stockWriteOff.create` |
| `POST /api/stock-writeoffs/photo` (multipart `file`) | `stockWriteOff.create` |
| `POST /api/stock-writeoffs` `{ clientMutationId, branchId, productId, variantId?, quantity, unit?, reasonCode, note?, photoFileId? }` | `stockWriteOff.create` |
| `GET /api/stock-writeoffs?branchId=&reason=&from=&to=&q=&limit=&format=csv&lang=` | `stockWriteOff.view` |
| `GET /api/stock-writeoffs/:id/photo`: a 5-minute link | `stockWriteOff.view` |

- **Permission:** a new module, **Stock write-off** (`stockWriteOff`: view, create). Admin, supervisor and legacy manager have it by default.
  Cashier, sales, accountant, B2B and driver don't. The owner can change this on the Permissions screen.
  It is a separate right, not Warehouses → edit, so staff can see the stock report without being able to write stock off.
- **Errors (bilingual, with `code`):** `REASON_REQUIRED`, `NOTE_REQUIRED`, `NOTE_TOO_LONG`, `QUANTITY_INVALID` (zero, negative, decimals),
  `NOT_ENOUGH_STOCK` (with `onHand`), `PRODUCT_INACTIVE`, `VARIANT_REQUIRED`, `LOCATION_NOT_ALLOWED` (403), `BRANCH_INACTIVE`,
  `BAD_BRANCH`, `REQUEST_ID_REQUIRED`, `PHOTO_TYPE_INVALID`, `PHOTO_NOT_FOUND`.
- **Idempotency:** the record is unique on `(organizationId, clientMutationId)`. A repeat is answered `200` with the first record and `replayed: true`.
  Parallel repeats wait on the stock row lock. The loser's transaction hits the unique index, rolls back (stock movement included) and returns the first record.
- **Stock:** only through `lib/stockLedger.js` `moveStock`, as an `ADJUSTMENT` movement with the note `Write-off (<reason>): <note>`.
  No existing reason fits better: van-return damaged goods never move stock. The movement is valued at the location's average cost
  (else the purchase price of the variant / product), and the average cost does not change.
- **Record:** the existing `StockAdjustment` table, with `direction = REDUCE` and a new column `source = 'WRITE_OFF'`
  (older rows are `ADJUSTMENT`), plus `clientMutationId` and `photoFileId`. Migration `20261221100000_stock_write_off` (additive).
  Reusing the table keeps one place for "stock taken off by hand". It already has quantity, before/after, reason, note, unit cost, value,
  user and the link to its movement, and the GL and history code already understand it. A second table would duplicate all of that.
- **GL:** `lib/ledger/sources.js` `STOCK_MOVEMENT`. A write-off posts the value saved with it: **Dr 5500 Stock adjustments / Cr Inventory**,
  at the location, described "Stock write-off <product>". Old adjustments keep their posting. The Inventory = stock value check stays green.
- **Audit:** `STOCK_WRITE_OFF` (group Stock & purchasing, filterable in the Audit log). The summary has the product, quantity, location,
  before → after, reason and note. The details add the unit cost and value. Staff without Costs → view get the audit row without those two fields.
- **Costs:** the list and the item picker go through `hideCostsUnlessAllowed`. Without Costs → view there is no unit cost, value or total,
  and the CSV has no cost columns.
- **History:** the Stock report movements show a write-off as "Write-off: <reason> · <note>". `GET /api/stock-adjustments` now also returns `source`.

## Write-offs list

The columns are date, location, product, quantity (kg with 3 decimals), reason (with the note), user, value (Costs users) and photo.
You can filter by location, reason, date range (Qatar days) and search (name, SKU, barcode, note). The CSV export (EN / AR) adds a Total line for Costs users.
On a phone the rows become cards.

## Demo data

`scripts/demo/stockAdjust.mjs` adds two write-offs through the API: Damaged (1 pc at the warehouse) and Expired (2 pcs at the shop).
Loading the demo and then removing it leaves every table identical (row count and checksum).

## Approval (not built)

The accounting phase has a maker-checker for journals (an accountant prepares, another person approves, and only the top admin may self-approve).
Write-offs are saved at once. If the owner wants write-offs above a value threshold to need approval, they could follow the same pattern:
a `PENDING` write-off that moves stock only when approved. This is an option for later.

## Tests

Suite `tests/fix-wo/wo/` (`run.sh api|ui`, part of `run-full.sh`).

- **API (117 checks):**
  - permissions per role (cashier, sales, accountant and driver refused; supervisor, manager and admin allowed; the right can be granted)
  - validation
  - idempotency (sequential and 5 parallel taps make one movement)
  - the movement at average cost
  - the GL journal and the inventory check
  - the audit row, its filters and facets, with the value hidden without Costs
  - list filters and CSV, Costs stripping
  - the photo
  - the manual endpoints still 403
- **UI (61 checks):**
  - the dialog from a report row and from the page button: required errors, Other note, over on hand, decimals, kg, before / after, value
  - a barcode scan in the dialog; a double tap makes one write-off
  - the toast; the report reloads; movements show the reason
  - the list (filters, CSV, new write-off)
  - no write-off for staff without the right
  - AR 390 (RTL, Arabic errors and toast, Arabic-Indic digits, no sideways scroll) and 1024 touch (targets ≥ 44 px)
