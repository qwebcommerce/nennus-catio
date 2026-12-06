# Purchase history, purchase page, edit, delete and return to supplier

Every purchase is a **purchase order**. The quick receive on **Suppliers & purchases** also raises one (sent and received at once).
The history, the purchase page and the actions all work on that one record.

## Where

- **Purchasing → Purchase orders → All purchases** (`/purchase-orders?tab=history`) shows the full list.
- **Suppliers & purchases** (`/purchases`) shows the same list (20 per page). It replaces the old "Recent receipts" table.
- **The purchase page** is at `/purchases/:id`. You reach it from the purchase number, the **View** button or the **View** link on each order card.
  - `?action=edit|return|delete` opens that form on the page. The list's Edit / Return / Delete buttons use this.

## List

- **Columns:**
  - Purchase no (`PO` + last 6 characters)
  - Date
  - Supplier
  - Supplier contact (phone)
  - Location
  - Items
  - Total
  - Paid
  - Payment
  - Due (0.00 when none)
  - Received
  - Actions
- **Payment badge:**
  - Paid, Partly paid or Due.
  - **Deleted** replaces it for voided purchases.
  - **Returned** or **Partly returned** is added next to it.
- **Received:** Draft, Cancelled, Not received, Partly received or Received.
- **Search and filters run on the server:**
  - Search matches the number, the supplier name, or the supplier phone. Phone matching uses digits only, so spaces and `+974` don't matter.
  - Payment status filter: Paid / Partly paid / Due / Returned / Deleted.
  - Date filter: from / to (Qatar days).
  - 50 rows per page.
- **Export CSV** (`Purchasing → export`) exports the same filter and columns, plus a "Returned / deleted" column and a "Reason" column.
  - The file has a BOM and comes in EN or AR, following the UI language.
- **Actions** follow the user's rights:
  - Edit (`purchasing.edit`, not on cancelled or deleted purchases)
  - Return (`purchasing.edit`, only once something was received)
  - Delete (`purchasing.delete`)
  - An accountant has no Delete.
- **Under 900 px** each row turns into a labelled card, so there is no sideways scroll on a 390 px phone. All buttons are at least 44 px.

## Purchase page

- **Header:** number, badges and a "Deleted on … by … Reason: …" banner when voided.
- **Facts:** supplier with phone, email and address; location; date; recorded by; note.
- **Money:** total, paid, due now, returned value, credit kept with the supplier, refunded to us, and the payment / receipt status pair.
- **Lines:** product, SKU, ordered, received, returned, unit cost and total.
  - Search box plus pages of 50, so hundreds of lines stay usable.
  - Weight goods are shown in kg.
- **Bills and payments** for each bill:
  - amount, paid and amount left
  - the part settled by return credit and the part settled by prepayment
  - payments with method, reference, who recorded them and the proof file
- **Prepayments, freight bills and attachments.**
- **Returns, edits and deletion:** each has its number (`RN-` / `EN-` / `DN-`), reason, value, credit, refund and refund proof, plus **Print return note**.
- **Audit trail** for the order and its bills.
- **Print purchase order** and **Print goods received** reuse the existing printable documents.

## Return to supplier

- **Quantity:**
  - Allowed per line: 0 up to received − already returned. The form refuses more, and so does the server (`RETURN_TOO_MUCH`).
  - Weight goods are entered in grams.
- **Reason:** required, at least 3 characters.
- **Confirmation:** an in-app dialog ("Return 3 unit(s) worth 30.00 to the supplier?").
- **Stock** leaves through `lib/stockLedger.js` at the purchase cost. The location's average is recomputed on what stays.
  - The server refuses with 409 `STOCK_ALREADY_SOLD` and lists the shortfall ("X in stock, Y needed") when the goods were already sold.
- **Money:**
  1. The return value first comes off this purchase's open goods bills, oldest first. Each bill's amount paid includes the credit.
  2. Any remainder (money already paid) is handled one of three ways:
     - **kept as a credit with the supplier**: lowers the supplier balance
     - **refund in cash**
     - **refund by bank**: transfer proof required, plus an optional reference
- **Journal** (`PURCHASE_CHANGE`, posted by the ledger outbox):
  - Debits: Dr Payables for the bill credits and the kept credit, Dr Cash / Bank for the refund.
  - Credit: Cr Inventory at the actual stock value that left.
  - Any rounding difference against the purchase cost goes to inventory valuation, so "Inventory = stock value" stays exact.
- **After saving:**
  - The return note opens. It shows company header, supplier, purchase, reason, lines, value, credit, refund and signatures.
  - The purchase shows **Partly returned** or **Returned**.
  - Supplier balances get a **Returns** column. Overdue amounts and pending payments count the credits. Bills show the credited part.

## Edit

- **Nothing received yet** (draft or sent): free edit with no reason.
  - You can change supplier, lines (add / remove / quantity / cost), expected date, payment terms and note.
  - The supplier can only change while no money is on the order.
  - Prepayments can't exceed the new value.
- **After receipt:** the reason is required.
  - Only the received quantity and the unit cost can change. Adding or removing lines is refused (`PO_LINES_LOCKED`: use Return). Changing the supplier is refused.
  - The received quantity can't go below what was returned. The form and the server both refuse.
  - **Stock follows:** fewer units leave at the old cost, a cost change revalues the units still on hand, and more units come in at the new cost.
  - A reduction below the stock on hand is refused with 409 `STOCK_ALREADY_SOLD`, which says which item and how many are left.
  - **Bills follow:**
    - A lower value is credited like a return.
    - A higher value raises an extra goods bill. The change journal posts that bill; the plain supplier-bill journal skips it.
  - An `EN-` change record is written with the before / after state, plus an audit row.
- **Versions (NFR-13):** a missing version returns 428 and a stale one returns 409. The form shows the message and reloads.

## Delete

- **Plain draft or sent order** (nothing received, no bills, no prepayments): removed completely. Its attachments are removed from storage. Audit `PURCHASE_DELETE`.
- **Anything else:** voided with a reason. Audit `PURCHASE_VOID`.
  - Every unit still counted as received goes back to the supplier like a return, with the same credit / refund choice and journal. It is refused when stock was already sold.
  - Unused prepayments stay as a credit with the supplier.
  - Freight bills stay owed to the freight company.
  - The order keeps its status (the database only allows forward status moves) and gets `voidedAt` / `voidReason`. Drafts and sent orders become Cancelled.
  - The order stays visible everywhere as **Deleted**.
  - Receiving, prepayments, freight and terms are refused on it (`PO_DELETED`).

## Data

- **Migration** `20261222100000_purchase_changes` (additive):
  - `PurchaseOrder.voidedAt / voidReason / voidedByUserId`
  - `PurchaseOrderLine.quantityReturned`
  - `SupplierBill.purchaseChangeId`
  - new tables `PurchaseChange`, `PurchaseChangeLine` and `PurchaseChangeCredit`
- **Server:** `routes/purchaseHistory.js` (list, CSV, detail, change note, PUT / DELETE / returns) and `lib/purchaseChanges.js` (the transactions).

## Tests

The harness suite is `ph`: `run.sh api` and `run.sh ui`.

- **API (151 checks):**
  - history columns, states, search, filters, paging and CSV
  - the 300-line detail
  - returns: credit, cash, bank with proof, kept credit, too much, sold out
  - edits: open and received, below stock, lines locked
  - deletes: plain, paid void, partly received, prepaid sent
  - journals and the accounting integrity checks after each step
  - permissions and versions
- **UI (107 checks):**
  - EN 1280 list, filters and export
  - the 120-line purchase page and prints
  - return with validation, confirmation and note
  - bank refund needing proof
  - edits: received (1024 touch) and open
  - deletes: draft and void
  - accountant rights
  - AR 390 phone: RTL, no sideways scroll, 44 px targets
