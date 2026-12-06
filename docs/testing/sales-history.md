# Sales history: full details, sale page, edit, delete, due payments

**Where:** Selling → Sales history (`/sales`), and the sale page (`/sales/:id`, also opened by
invoice number).

The client asked for sale history to hold every detail (customer name, contact, payment status,
sell due) and for the missing actions (Delete, Edit, Sale return). Sales can have hundreds of lines,
so each sale opens on its own page.

Code: `client/src/pages/SalesHistory.jsx`, `client/src/pages/SaleDetail.jsx`,
`client/src/components/salesHistory/` (`shared.jsx`, `SalesHistory.css`), strings in
`client/src/i18n/translationsSh.js`. Server: `server/src/routes/salesHistory.js`
(`/api/sales-history`), `server/src/lib/saleHistory.js` (list, figures, export),
`server/src/lib/saleChange.js` (edit, delete, due payment), migration
`20261223100000_sales_history` (Sale: `version`, `revision`, `editedAt`, `voidedAt`, `voidReason`,
`voidedByUserId`; Refund: `kind`).

## 1. List

| Column | Content |
|---|---|
| Invoice no | Opens the sale page. "Edited" tag after an edit. |
| Date / time | Qatar time. |
| Customer / Contact | Name and phone. A sale without a customer shows **Walk-in** and **—**. |
| Location, Items | Selling location, number of lines. |
| Total, Paid | Paid = paid at the till + due payments received later (not rejected ones). |
| Payment status | **Paid**, **Partial**, **Due**, or **Deleted**; a second badge **Returned** / **Partly returned**. The payment method is shown under it. |
| Sell due | What is still owed, **0.00** when nothing is. |
| Cashier, Actions | **Reprint** on the row; **More ▾**: View details, Sale return, Receive due payment, Edit, Delete (each only when the staff member has the right and the sale allows it). |

- Search (invoice number, customer name, phone; spaces in phone numbers ignored), payment status
  (including Deleted and "Returned (any)"), from / to dates, location. Staff tied to one location
  only see that location.
- Search, filters, totals and paging run on the server (25 per page), so the list stays fast with
  thousands of sales (3,000 sales: about 35 ms a page).
- **Export CSV / Export Excel**: the same columns for every matching sale (not just the page), in
  the chosen language.
- Phones (≤ 700 px): one card per sale, no sideways scroll.

## 2. Sale page

Header (customer, contact, location, cashier, date, payment method, note), Total / Paid / Due,
**Print / reprint**, and the actions. Lines: a table (phone: a list) that scrolls inside its box,
50 lines a page, with a line search from 10 lines up. Then **Payments** (at the till with method and
reference; due payments with method, reference, who and whether the accountant confirmed them),
**Returns**, **Money given back when deleted**, and **Change history** (sale, edits with their
reason, due payments, returns, delete).

## 3. Actions and who can use them

| Action | Right (Roles) | Default |
|---|---|---|
| Sale return | Till → refund | owner, supervisor / manager, sales staff |
| Receive due payment | Finance → create | owner, supervisor / manager, accountant |
| Edit | Till → edit | owner, supervisor / manager |
| Delete | Till → delete | owner, supervisor / manager |

**Sale return** opens the existing Returns screen with the sale and its lines filled in (one
return engine; existing refund rules and tests unchanged). A deleted sale cannot be returned.

**Edit** (reason required; NFR-13 version check — 428 without a version, 409 when someone changed
the sale first): quantities, prices, add / remove products, customer, note.
- Stock moves only by the difference (stock ledger: "SALE" for more sold, "CANCEL" for less, at the
  line's cost). Not enough stock is refused.
- Total is worked out again (an unchanged line keeps its offer discount; a changed line loses it;
  the sale's manual discount stays, capped at the goods). The due is total − paid; a due needs a
  customer, and on-account customers need credit approval and room in their limit.
- A new total **below what was paid**: refused unless the user confirms that the difference is
  given back (in-app dialog). This is only allowed while the sale's till session is still open
  (the drawer's expected cash drops by that amount); after the till is closed, use Sale return.
  If due payments were already received, the total cannot go below what was paid.
- The customer cannot be changed once due payments were received.
- Refused when the sale has returns (they were worked out from the current lines), is a website
  order, has an active delivery, or is deleted.
- The customer's account moves by the change of the due. Audit `SALE_EDIT` with before / after.
- GL: each edit raises the sale's revision; the posting engine reverses the sale's journals and
  posts them again with the new figures (event `EDIT:n`, dated on the sale date; a closed month goes
  to the first open period as for any posting).

**Delete** is a void, never a hard delete (reason required, version check). The sale stays in the
list as **Deleted** (filterable) and its page shows who deleted it, when and why.
- Goods go back into stock ("CANCEL" movements at the line cost).
- Money: one "given back" record per payment method. Cash comes out of the till session that is
  open at that location now; when no till is open it is recorded outside the drawer. A closed
  session's cash-up is never changed.
- The customer's on-account amount for the sale is cancelled; due payments already received stay on
  the customer's account as credit.
- GL: the sale's journals are reversed (the existing cancelled-sale reversal).
- Deleted sales are left out of reports, finance, analytics, the dashboard and the GL, like
  cancelled sales; the "given back" records are not shown as returns in Till refunds.
- Refused when the sale has returns (use Sale return), is a website order or has an active delivery.

**Receive due payment**: amount (up to what is due), Cash / Card / Bank transfer (proof file
needed for bank transfers), reference. It is recorded on the customer's account like a driver
collection: waiting for the accountant's confirmation; cash needs an open till at the location and
counts in that drawer. The due drops at once; the GL posts it when confirmed.

## 4. Tests

Suite `tests/fix-sh/sh/` (`run.sh api|ui`, fresh seeded DB):
- `api-test.cjs` (193 checks): columns, search / filters / paging, detail, edit guards (rights,
  428 / 409, reason, lines), edit with more sold, give back, add / remove products, customer change,
  due payments, returns block edit and delete, delete of an on-account and a cash sale, closed till
  (delete outside the drawer, edit give-back refused), all GL / reconciliation checks green,
  CSV / Excel export, 3,000 sales paging time.
- `ui-test.cjs` (108 checks): the list in English and Arabic at 1280, 1024 touch and 390, menu by
  right (admin vs cashier), export downloads, sale page with a 60-line sale (paging, search), edit,
  give back dialog, due payment, delete dialog with reason, Sale return opening Returns, no browser
  pop-ups, 44 px targets, no sideways scroll on phones. Screenshots `shots/sh-*.png`.
