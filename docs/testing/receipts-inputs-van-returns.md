# Receipts in one column, number inputs that keep what you type, van returns edit / delete

Client items 8 + 10 (receipts not aligned), 5 (B2B unit cost input) and 9 (van returns edit / delete).

## 1. Receipts: one content column

**What was wrong** (photo of an 80 mm booking receipt):
- the company block and the title block were centred on different axes;
- the table and totals had a different left edge;
- there were big empty gaps between the blocks;
- the line showed "—" instead of the service.

Cause, in the shared document frame (`DocShared.jsx`, `DocHeader`): on thermal paper the header became a flex column. Its two parts kept their row flex-basis (220 px / 180 px), and in a column that acts as a minimum height, which made the gaps. The company part also stayed a flex row and shrank to its text.

**Now** (`components/docs/receiptColumn.css`, loaded with every company header):
- On 80 mm and 58 mm paper, every block uses the same printable column (72 / 48 mm): company block, receipt header lines, title, facts, table, totals and footer. They all have the same left and right edges, stack with small fixed gaps, and the column is centred on the paper. Titles are centred.
- On A4 / A5 / Letter the document is centred on the page, and the two-part header (company | title) stays inside the same outer edges.
- The print height fix from earlier still applies: page = content + 5 mm.

**Which paper each document uses**:
- The till receipts, refunds, account receipts, online orders, bookings, van return notes, transfer notes and the drawer slip already followed Settings → Print.
- The sales order payment / deposit receipt, the B2B cash receipt and the supplier payment voucher now follow **"Other documents"** in Settings → Print. They print as a receipt column on 80 / 58 mm.
- Sales order invoices and delivery notes, B2B delivery notes and invoices, and purchase orders and status sheets stay **A4**, because they have many columns and signature lines.

**Booking receipt lines** (`Appointments.jsx` `bookingReceiptLines`):
- Each line shows the service / package name in the screen language. If that language has no name, it uses the other one.
- A booking without a service shows "Grooming visit (no package chosen)".
- The home-visit fee is its own line.

**Receipt content settings** are respected: header lines, logo on / off, titles. With the logo off and extra header lines, the column stays aligned.

## 2. Number inputs (`components/NumberInput.jsx`)

**The bug.** In B2B → New delivery note, the unit price field showed `typed || list price`, so emptying it put the list price straight back. Also, `<input type="number">` drops partial values such as "12." or ".5".

**Rules for every converted field:**
- The raw text is kept while you type. Empty, "12.", ".5", "0,75" and Arabic digits (١٢٫٥) all work.
- Only digits and one decimal point can be typed: no "e", no spinner, no mouse-wheel changes.
- On blur the text is tidied: "12." becomes "12", ".5" becomes "0.5".
- The value is checked and converted only when you save. An empty required field or a wrong value shows its own error under the field, and the form message names the product.

Components:
- `NumberInput`: the parent keeps the text (forms).
- `DraftNumberInput`: the parent keeps a number (till quantity). Valid values apply at once; leaving the field empty puts the last value back.

**Places fixed:**

| Screen | Fields |
|---|---|
| B2B new delivery note | quantity, unit price (empty → "Enter the unit price: …", no revert), order discount |
| B2B invoice | payment amount |
| Sales orders | line quantity, unit price (same revert bug), discount, installment amounts, payment amount, delivery quantity |
| Purchase orders | line quantity, unit cost (an empty cost used to be sent as 0), receive quantity; prepayment and freight amounts |
| Supplier bills | payment amount |
| Transfers and van returns (shared line editor) | line quantity (pieces / cartons / kg) |
| Van returns | amount owed (new return and edit), damaged-goods sale amount |
| Products | purchase / selling / wholesale price, variant cost and price |
| Till cart | quantity (grams ↔ kg for weight goods) |

## 3. Van returns: edit and delete

**Where:** every return card (Van returns desk, vehicle dashboard, driver dashboard) gets **Edit** and **Delete** buttons. Each opens a form or dialog that needs a reason. A **Deleted** filter lists deleted returns (desk status filter, vehicle dashboard tab). The damaged stock list also gets a "Cancelled" filter. A deleted card shows a red **Deleted** badge with who deleted it, when and why, and has no actions. A card's change history (created / changed / paid / received / deleted, each with its reason) is shown under its lines.

**Who** (server `assertCanChange`; the client hides the buttons by the same rule):

| Return is | Needs | Van staff (location is a van) |
|---|---|---|
| Still in the van | returns → create | only their own returns (recorded or collected by them), only their van |
| Received at the warehouse | returns → **delete** (new action, "Change or delete a return after it was received"): owner, supervisor / manager, or anyone given it | never |
| Any change to the money paid back | also returns → refund | — |

The DRIVER role cannot record returns today, so it cannot edit or delete them.

**`PATCH /api/van-returns/:id`** `{ version, reason, customerName?, customerPhone?, note?, amountOwed?, lines?, payment? }`:
- `lines` is the full new list: `[{ id?, productId, variantId?, unit, quantity, condition, photo? }]`.
- `payment` is `{ method: NONE | CASH | BANK, reference?, proof? }`.
- Version checks follow NFR-13: 428 when missing, 409 when stale.
- The reason must be at least 3 characters; otherwise 400 `REASON_REQUIRED`. Saving with nothing changed gives 400 `NO_CHANGE`.

*Still in the van:* everything can change. Removed lines are deleted, because no stock or money is attached to them yet.

*After receipt:*
- Good-quantity changes move stock in or out of the receiving location through the stock ledger: `RETURN` in, `CANCEL` out, linked to the return.
- Damaged lines update their held damaged stock. A line that changes from damaged to good cancels its damaged stock.
- Line costs are taken from the receipt.
- A removed line is kept at quantity 0, because its movements and damaged stock point to it.
- Payment changes clear or set the paid fields. A cash payment links to the van's open till. A bank transfer needs a proof; it replaces the old file, and the old storage object is removed.

**`POST /api/van-returns/:id/void`** `{ version, reason }`: delete. The return is never hard-deleted.
- The status becomes `VOIDED`, with `voidedAt`, `voidedBy`, `voidReason` and `voidedFromStatus` recorded.
- Received good stock is taken back out of the receiving location through the ledger (`CANCEL`).
- Held damaged stock becomes `VOIDED` ("Cancelled").
- The money paid back is reversed: deleted returns are left out of the till cash-up, Finance, pending payments and the driver's unpaid list.
- A bank proof stays attached as evidence.

**Refused, with the reason:**

| Code | When |
|---|---|
| 409 `STOCK_GONE` | The goods to take back were sold or moved since; nothing changes |
| 409 `DAMAGED_RESOLVED` | The damaged goods were already written off or sold by the owner |
| 409 `CASH_SESSION_CLOSED` | Cash paid from a till session that is already cashed up: the payment, the amount and the return can't change or be deleted, but other fields still can |
| 409 `VAN_RETURN_VOIDED` | Edit, pay, receive or delete of a deleted return |
| 400 `NOTHING_OWED` | A paid return with nothing owed |
| 400 `PROOF_REQUIRED` | A bank transfer without a proof |

**Ledger** (`lib/ledger/sources.js` `VAN_RETURN`):
- An edit that changes posted figures increments `glRevision`.
- The next posting reverses every active journal of the return (`REV:n:R:<journal>`) and posts the return again as it is now (`REV:n`, plus `REV:n:PAY`).
- A deleted return has every active journal reversed (`VOID`).
- The first `RECEIVE` / `PAY` postings are for revision 0 only.
- The checks, the reconciliation and gl1 / gl2 stay green.

**Audit:**
- `VAN_RETURN_EDIT` stores the reason, the before and after values (lines, amount, payment, customer), the stock movements, the proof and the revision.
- `VAN_RETURN_VOID` stores the reason, the old status, the payment (method, reference, till session, proof name), the stock taken back and the damaged stock cancelled.
- `GET /api/van-returns/:id/history` lists the audit entries with their reasons.

**Migration** `20261222100000_van_return_edit_void`:
- adds `VOIDED` to `VanReturnStatus` and `DamagedStockStatus`;
- adds the void and edit columns on `VanReturn` (`voidedAt`, `voidedByUserId`, `voidReason`, `voidedFromStatus`, `glRevision`, `editedAt`, `editCount`).

## Tests

Suite `tests/fix-rx/rx`: `run.sh api` and `run.sh ui`, each on a fresh DB; `ui` also loads the demo data.

- **API** (`api-test.mjs`):
  - edits and deletes before receipt: versions, reasons and every permission case;
  - bank / cash payment edits and the proof;
  - received edits: ledger movements, damaged stock, costs, cash-up, journals reversed and re-posted, GL net equal to the return as it is now;
  - removing a line after receipt; deleting a received + paid return (stock, cash-up and GL all reversed);
  - the `STOCK_GONE`, `DAMAGED_RESOLVED` and `CASH_SESSION_CLOSED` refusals;
  - dashboard counts, the damaged filter, `post-missing`, all accounting checks, the reconciliation, debits = credits;
  - a B2B note with a typed unit price.
- **UI** (`ui-test.cjs`):
  - Every receipt type in EN and AR, on 80 mm, 58 mm and A4 paper. Each is laid out as it prints, and the test checks that the company block, header lines, title, facts, table and totals share their left and right x (±1 px), that the column is centred on the paper (±1 px), that the column is the printable width, that no gap between blocks is over 24 px, and that titles are centred.
  - Receipt types covered: till sale, van till sale, refund, customer account, online order, booking, van return note, transfer note, supplier voucher, SO payment receipt, B2B cash receipt and drawer slip. On A4 the SO invoice / delivery note, B2B note / invoice and PO are also checked.
  - The booking line shows the service name. Receipt content settings (header lines, logo off) are respected.
  - B2B unit price: empty stays empty and shows a field error; "12.", ".5" and Arabic digits work; the price is saved. PO empty unit cost. Till quantity.
  - Van return edit / delete in EN 1280, AR 390 and EN 1024 touch, with 44 px buttons, a required reason, a toast, the Deleted filter and the history; plus a received edit that moves stock.
  - Screenshots: `shots/rx-*.png`.
