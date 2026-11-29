# Accounting core (phase 1): chart, general ledger, journals, periods, opening balances

Branch `fix-gl`. Money is whole dirhams in the database (1 QAR = 100), riyals in the API.
Phase 2 (reports, bank reconciliation, aging, inventory valuation report, fixed assets and
depreciation, exports) builds on this ledger: every report is a plain sum over **posted** journal lines.

## Data (migrations, additive)

| Migration | What |
|---|---|
| `20261205100000_accounting_core` | `Account` (the unused table) gets `nameEn`, `normalBalance`, `parentId`, `isGroup`, `isControl`, `systemKey` (unique per org), `reportGroup`, `expenseCategory`, `description`, `version`. `JournalEntry` gets `number` (`JE-000001`), `kind`, `status`, `event`, `eventDate`, `periodId`, `descriptionEn`, `totalDebit/Credit`, `reversalOfId` (unique), maker / submitter / approver / rejecter, `postedAt`, `postedTxid`, `version`; unique `(organizationId, sourceType, sourceId, event)`. `JournalLine` gets `lineNo`, `branchId`, `customerId`, `supplierId` (soft references, so deleting a customer never fails on the ledger), `channel`, `documentRef`, `memo`. New tables `AccountingPeriod`, `PostingAudit`, `LedgerPostError`. `BusinessFile.journalEntryId` (journal attachments). Sequence `nc_journal_ref_seq`. |
| `20261205100100_accounting_rules` | Triggers: a **POSTED journal and its lines can never be updated or deleted**; lines may be added to a posted journal only inside the transaction that posted it; **balanced at commit** (deferred constraint trigger: Σdebit = Σcredit = stored totals, ≥ 2 lines); a journal can be POSTED only into an **OPEN period** and with its date inside that period; one side per line (CHECK); **system accounts** cannot be deleted, re-keyed or retyped; **PostingAudit** is append-only; NFR-13 version bump on Account, JournalEntry, AccountingPeriod. The only bypass is `SET LOCAL nc.ledger_bypass = 'on'`, used by the demo removal (as the audit-log trigger is). |

`JournalEntry.status`: `DRAFT`, `SUBMITTED`, `POSTED`, `REJECTED`, and `NIL` (an automatic event with nothing to post, e.g. a 0.00 sale with no cost: stored without lines so it is not picked up again; never shown, never in a report). `kind`: `AUTO`, `MANUAL`, `OPENING`, `REVERSAL`, `CLOSING`, `VALUATION`.

## Chart of accounts (`lib/ledger/chart.js`)

Seeded per organisation on first use (idempotent: an account that exists by system key or code is left as the staff made it). Bilingual. Groups (headings, nothing posts to them) hold the accounts.

| Code | System key | Account | Notes |
|---|---|---|---|
| 1110 | CASH | Cash on hand | one account, **location dimension** on each line; control |
| 1120 | BANK | Bank | |
| 1130 | CARD_CLEARING | Card clearing (SkipCash / card) | control |
| 1140 | FAWRAN_CLEARING | Fawran / payment-link clearing | control |
| 1190 | SUSPENSE | Suspense | checked at month end |
| 1210 | AR | Accounts receivable – customer accounts | **customer dimension**; control |
| 1220 | AR_SO | Accounts receivable – sales orders / B2B | customer + `SO:<orderId>`; control |
| 1230 | COD_RECEIVABLE | Cash on delivery receivable | till sales "paid on delivery"; control |
| 1240 | SUPPLIER_PREPAY | Supplier prepayments | supplier dimension; control |
| 1310 | INVENTORY | Inventory | location dimension; control |
| 1320 | DAMAGED_STOCK | Damaged stock held | control |
| 1330 | FREIGHT_PENDING | Freight awaiting receipt (landed cost) | control |
| 1510 / 1520 / 1590 | FIXED_ASSETS / VEHICLES / ACCUM_DEPRECIATION | Fixed assets, vehicles, accumulated depreciation (contra, credit) | GL accounts only; phase 2 builds the register |
| 2100 | AP | Accounts payable (suppliers **and freight**) | supplier dimension; control |
| 2200 | CUSTOMER_DEPOSITS | Customer deposits (paid before delivery) | control |
| 2300 | REFUNDS_PAYABLE | Customer refunds payable (van returns) | control |
| 2900 | OTHER_PAYABLES | Other payables | |
| 3100 / 3200 / 3300 | CAPITAL / OPENING_EQUITY / RETAINED_EARNINGS | Equity | |
| 4110–4170 | REVENUE_IN_STORE, _VAN, _WEBSITE, _SALES_ORDER, _GROOMING, _RELOCATION, _DAMAGED | Revenue by channel | reportGroup REVENUE |
| 4200 | SALES_RETURNS | Sales returns and refunds (debit) | RETURNS |
| 4300 | SALES_DISCOUNTS | Coupon discounts (debit) | DISCOUNT |
| 4900 | OTHER_INCOME | Other income | OTHER |
| 5100 | COGS | Cost of goods sold | COGS |
| 5200 | FREIGHT_ON_SOLD | Freight on goods already sold | FREIGHT_SOLD |
| 5300 | COMPLIMENTARY | Complimentary goods (at cost) | COMPLIMENTARY |
| 5400 | DAMAGED_WRITE_OFF | Damaged stock written off | COGS (Finance counts it in van cost of goods) |
| 5500 | STOCK_ADJUSTMENTS | Stock count adjustments (shrinkage) | OTHER |
| 5600 | INVENTORY_VALUATION | Inventory valuation differences | OTHER |
| 6100–6900 | EXP_RENT, EXP_PAYROLL, EXP_ELECTRICITY, EXP_INTERNET, EXP_OTHER | Expense categories (`expenseCategory` maps the Expense category) | OPEX |
| 6950–6980 | DEPRECIATION, CASH_OVER_SHORT, ROUNDING, CUSTOMER_ADJUSTMENTS | | OTHER |

`reportGroup` is the P&L line: REVENUE, DISCOUNT, RETURNS, COGS, COMPLIMENTARY, FREIGHT_SOLD, OPEX (= Finance expenses), OTHER (lines Finance does not report). P&L lines carry `channel`, so P&L by channel = sum by (channel, reportGroup).

Rules: staff (accounting → edit) add, rename, move and deactivate accounts. A system account can be renamed (and moved) only: not deleted, retyped or deactivated. An account with lines cannot be deleted or retyped, only deactivated. An expense account added with an `expenseCategory` receives that category's expenses (first by code).

## Posting rules (`lib/ledger/sources.js`)

Same recognition rules and dates as Finance (`financeData.js`, `financeExtras.js`). Amounts below are the operational fields, in dirhams.

| Source (sourceType / event) | Date | Debit | Credit |
|---|---|---|---|
| Till / van / website sale (`TILL_SALE` / `SALE`): counted = not cancelled, not awaiting payment | sale `createdAt` | money by tender (cash → CASH @location, card / online → CARD_CLEARING, Fawran / link → FAWRAN_CLEARING, bank transfer → BANK; split rows each); unpaid rest → AR (customer) or COD_RECEIVABLE (paid on delivery); SALES_DISCOUNTS coupon; COGS cost of paid lines; COMPLIMENTARY cost of free lines | REVENUE_<channel> total + coupon; INVENTORY cost of all lines |
| Website order | posts when its payment is confirmed (status leaves PENDING_PAYMENT), dated when placed, money to CARD_CLEARING | | |
| Sale cancelled after posting (`TILL_SALE` / `CANCEL`) | same date as the sale | mirror of the sale journal (and of its refunds, `REFUND` / `CANCEL`) | |
| Refund (`REFUND`) | refund date | SALES_RETURNS (channel); INVENTORY cost back when restocked | money by the refund method (gateway refunds → CARD_CLEARING; old rows without a method: Finance's split over the sale tenders); COGS cost back |
| Grooming / relocation payment (`SERVICE_PAYMENT` / `PAY`): CAPTURED or REJECTED; refunds CAPTURED; REVIEW posts nothing | payment `createdAt` | money (ONLINE → CARD_CLEARING, CASH, BANK); SALES_DISCOUNTS coupon discount | REVENUE_GROOMING / _RELOCATION amount + coupon |
| Service refund | | SALES_RETURNS | money |
| Customer account collection (`CUSTOMER_LEDGER` / `POST`), **confirmed only** | entry date | money by method | AR (customer) |
| Customer balance adjustment / opening balance on the customer screen | | AR | CUSTOMER_ADJUSTMENTS / OPENING_EQUITY (note "Opening balance") |
| Driver puts a paid-on-delivery till sale on the account (SALE_CREDIT of an ON_DELIVERY sale) | | AR | COD_RECEIVABLE |
| Sales-order / B2B payment (`SO_PAYMENT`), **confirmed only** | `paidAt` | money by method | AR_SO up to what the order owes for delivered goods, the rest CUSTOMER_DEPOSITS (`SO:<order>`) |
| Sales-order delivery (`SO_DELIVERY`) — revenue at delivery | `deliveredAt` | CUSTOMER_DEPOSITS (up to the order's deposit), AR_SO rest; COGS; COMPLIMENTARY | REVENUE_SALES_ORDER; INVENTORY |
| Expense (`EXPENSE` / `V<version>`) | expense date | expense account of the category | CASH (paid from cash) / BANK |
| Expense edited / deleted | old date | reversal of the previous journal (then the new version posts) | |
| Goods bill at PO receipt (`SUPPLIER_BILL` / `BILL`) | bill date | INVENTORY @PO location | AP (supplier, `BILL:<id>`) |
| Freight bill (`FREIGHT_BILL` / `BILL`) | bill date | INVENTORY (share capitalised into goods on hand); FREIGHT_ON_SOLD (`freightExpensed`); FREIGHT_PENDING (rest) | AP (freight company) |
| Freight carried into a later receipt (`FREIGHT_BILL` / `CAP:<capitalised>`) | bill `updatedAt` | INVENTORY | FREIGHT_PENDING |
| Supplier bill payment (`SUPPLIER_PAYMENT`) | `paidAt` | AP | CASH / BANK |
| Supplier prepayment (`SUPPLIER_PREPAYMENT`) | `paidAt` | SUPPLIER_PREPAY | CASH / BANK |
| Prepayment applied to a bill (`PREPAY_APPLICATION`) | applied | AP | SUPPLIER_PREPAY |
| Van return received (`VAN_RETURN` / `RECEIVE`) | `receivedAt` | SALES_RETURNS (VAN) amount owed; INVENTORY good lines' cost; DAMAGED_STOCK damaged lines' cost | REFUNDS_PAYABLE (customer); COGS (VAN) all lines' cost |
| Van return paid (`VAN_RETURN` / `PAY`) | `paidAt` | REFUNDS_PAYABLE | CASH @van / BANK |
| Damaged stock written off (`DAMAGED_STOCK` / `RESOLVE`) | resolved | DAMAGED_WRITE_OFF (VAN) | DAMAGED_STOCK |
| Damaged stock sold | resolved | money by method; COGS (VAN) cost | REVENUE_DAMAGED (VAN); DAMAGED_STOCK |
| Cash-up over / short (`CASH_SESSION` / `CLOSE`) | closed | CASH (over) or CASH_OVER_SHORT (short) | the other |
| Transfer between locations (`STOCK_TRANSFER`) | transfer | INVENTORY @destination (line values) | INVENTORY @source |
| Stock count / adjustment (`STOCK_MOVEMENT` / `ADJUST`) | movement | INVENTORY (gain) / STOCK_ADJUSTMENTS (loss), at the location unit cost | the other |
| Opening stock of a new product (movement note "Opening stock") | | INVENTORY | OPENING_EQUITY |
| Stock valuation (`INVENTORY_VALUATION` / `TU:<time>`, kind VALUATION) | when run | INVENTORY / DAMAGED_STOCK per location up to Finance's stock value | first time for a location: OPENING_EQUITY (stock that was there before the system); later: INVENTORY_VALUATION |

Coupons are posted gross (revenue + coupon, coupon discounts debit), so revenue − discounts = Finance revenue. Weight goods use the stored costs (grams × cost per kg / 1000, rounded per line, as Finance). Purchases are posted at receipt (no GRNI): Inventory Dr / AP Cr.

**Inventory = Finance stock value.** The events post the costs Finance uses; the differences left by weighted-average rounding, count adjustments valued at today's cost and stock that never had a movement (seed or pre-system stock) are posted by the stock valuation, per location (on the demo: 0.07 and 1.08 QAR). It runs after the backfill, in the daily repair and from "Post missing journals". Between two runs the inventory account can differ from stock value by those rounding amounts; the Checks screen shows it.

## Hook design (no journal is lost)

- **The operational tables are the outbox.** Each source has a SQL test "record whose journal for this event is missing"; one `UNION ALL` query finds everything pending, oldest event first.
- **After every successful write request** (`POST/PUT/PATCH/DELETE`, JSON answer < 400; `lib/ledger/hook.js`, one middleware in `app.js`) the organisation's pending journals are posted **before the response is sent** (so on Vercel the work completes inside the request). Runs are serialised per organisation in an instance and across instances by a Postgres advisory lock; the unique key `(organizationId, sourceType, sourceId, event)` makes a double post impossible.
- A post that fails never changes the operation's answer: it is logged in `LedgerPostError` (attempts, last error) and skipped by request runs; the **daily cron** (`/api/cron/email`, which already runs once a day) runs the repair (retries failures, posts what is missing, stock valuation); Accounting → Periods → **Post missing journals** does the same on demand. The month-end checklist refuses to close while anything is unposted or failed.
- Operations are never blocked by accounting; `LEDGER_HOOK=off` switches the request hook off (the demo loader does, and posts once at the end).

## Backfill (all history)

`scripts/ledger-backfill.mjs` (all organisations, or one id) posts every record without its journal in event-date order, in chunks (one transaction each), then the stock valuation. Idempotent: a second run posts nothing. It runs in `migrate-on-deploy.mjs` after the migrations (10-minute limit; `LEDGER_BACKFILL=off` skips it; a run cut short is finished by the next deploy / cron / admin action). It respects closed periods (redirect rule below).

Timing on the demo (≈250 journals): 0.5 s locally; **16.5 s through the lag proxy** (`DELAY=50`, i.e. ~100 ms per round trip), second run 2.4 s (nothing to post). Cost is a few round trips per chunk and source type plus one query per sales order / edited expense / freight capitalisation; large histories take minutes and may need the cron or the admin action to finish.

## Periods

- Calendar financial year, one period per Qatar month (`AccountingPeriod`), created when first used (the periods screen shows months without a row by key `YYYY-MM`; closing creates it). OPEN → CLOSED → LOCKED (year closed).
- **Closed or locked: nothing posts into it** (database trigger).
- **Late events (decision):** an automatic journal whose event falls in a closed month is posted on the first day of the **first open period after it**; `eventDate` keeps the original date (shown as "↪" on the journal list). Operations are never refused or failed because of a period. Manual journals and reversals dated in a closed month are refused (409 `PERIOD_CLOSED`); the user picks another date.
- **Month close** (accounting → refund; top admin by default): first posts anything missing, then the checklist must be clear: unposted records dated in the month = 0, failed posts = 0, no draft / submitted journal dated in the month; a non-zero **suspense** balance must be acknowledged; stock valuation difference is shown for information. Audited (`PERIOD_CLOSE`).
- **Reopen a month:** top admin only, with a reason, audited (`PERIOD_REOPEN`). A locked month reopens only with its year.
- **Year close** (accounting → refund): January–November closed, December open and clear, year ended. Posts the closing entry on 31 December 23:59 (every INCOME / EXPENSE account of the year to RETAINED_EARNINGS; `YEAR_CLOSE` / `CLOSE:n`, kind CLOSING) and locks the 12 months. **Reopen a year** (top admin, reason): December reopens, the closing entry is reversed on 31 December, the other months go back to CLOSED.
- Reconciliation with Finance uses event dates, so a redirected late event still matches Finance on its own day; postings by period use `entryDate`.

## Awaiting-confirmation money (decision)

Payments awaiting the accountant's confirmation **post nothing** (no suspense/undeposited account). They post when confirmed, dated when the money was received, exactly as Finance counts them (`docs/testing/payment-confirmation.md`). Rejected payments never post. The amount awaiting is visible in Finance and pending payments as before; a month can still be closed while payments await confirmation — when one is confirmed later, its journal follows the late-event rule. Same for grooming / relocation payments under REVIEW and website orders awaiting payment.

## Manual journals, reversal, audit

- DRAFT → SUBMITTED → POSTED (approved) or REJECTED (reason; the maker edits it back to a draft and submits again). Lines: account, debit or credit (riyals, ≤ 2 decimals), optional location / customer / supplier, memo. Balanced, ≥ 2 lines, active non-group accounts.
- **Maker-checker:** the approver must hold accounting → edit and be a different person than the maker (403 `JOURNAL_SELF_APPROVE`), except the top admin. Approval posts in the journal's period (must be open).
- **Control accounts** (cash, clearing, AR, AP, inventory, deposits …) are refused in manual journals (403 `JOURNAL_CONTROL_ACCOUNT`) unless the maker holds accounting → refund. Opening balances may use them.
- **Reversal** (accounting → delete): any posted journal, manual or automatic (not a closing entry, not a reversal), on a date in an open period, with a reason; a mirror entry linked by `reversalOfId` (unique: once only).
- **Attachments:** `POST /api/accounting/journals/:id/attachments` (JPEG/PNG/WebP/PDF by bytes, 10 MB, private storage via `lib/businessFiles.js`, purpose `JOURNAL_ATTACHMENT`); download through `/api/files/:id/link` with accounting → view.
- **Audit:** `JOURNAL_CREATE / EDIT / SUBMIT / APPROVE / REJECT / REVERSE / DELETE / ATTACH`, `OPENING_BALANCES_CREATE`, `ACCOUNT_*`, `PERIOD_CLOSE / REOPEN`, `YEAR_CLOSE / REOPEN`, `LEDGER_REPAIR`, `LEDGER_VALUATION` in the audit log. **PostingAudit** (append-only) has one row per posted journal: number, kind, source, event, dates, period, totals, line count, user, time.

## Opening balances

`GET/POST /api/accounting/opening-balances`: bank, cash per location, customer debts (per customer), supplier debts (per supplier), stock per location, fixed assets, vehicles, accumulated depreciation; the offset goes to OPENING_EQUITY. One OPENING journal through the normal approval. The date must be before the first automatic journal (400 `OPENING_DATE_AFTER_ACTIVITY`). On approval the customer debts are also written to the customer accounts (ADJUSTMENT, note `GL:JE-… Opening balance`, balance raised) and supplier debts as supplier bills (reference `GL:JE-…`), so AR / AP agree with the subledgers; those rows are not posted again. **Stock:** stock the system records (product opening stock and the first valuation) is already in the books and shown on the screen ("do not enter it again"); a stock line there is only for stock the system never recorded.

## Permissions (`accounting`)

| Action | Means | Defaults |
|---|---|---|
| view | chart, journals, ledger, periods, checks | Accountant, Supervisor (and legacy Manager), Admin |
| create | prepare manual journals and opening balances, attach files | Accountant, Admin |
| edit | approve / reject journals, manage the chart, post missing journals | Accountant, Supervisor, Admin |
| delete | reverse a posted journal | Admin |
| export | exports (phase 2) | Accountant, Admin |
| refund | **repurposed:** close months / the year, and use control accounts in manual journals | Admin (grant to a senior accountant on the Permissions screen) |

Reopening a closed month or year: top admin only (not a permission). Others (Sales, B2B, Driver, Cashier): none. Menu: Money → Accounting (`/accounting`, `accounting.view`); the "Who sees what" guide texts mention it.

## API

`/api/accounting/…`: `GET accounts`, `POST accounts`, `PATCH/DELETE accounts/:id`; `GET journals` (filters `from,to,accountId,sourceType,sourceId,branchId,customerId,supplierId,status,kind,q,limit,offset`), `GET journals/:id` (lines, source link, reversal links, attachments, posting audit, audit trail), `POST journals`, `PATCH/DELETE journals/:id`, `POST journals/:id/submit|approve|reject|reverse|attachments`, `GET journals/:id/attachments/:fileId/link`; `GET ledger?accountId&from&to&branchId&customerId&supplierId`, `GET trial-balance?asOf` (minimal; phase 2 builds the report); `GET periods?year`, `GET periods/:id/checklist`, `POST periods/:id/close|reopen` (`:id` may be `YYYY-MM`), `GET years/:y/checklist`, `POST years/:y/close|reopen`; `GET/POST opening-balances`; `GET status`, `GET checks`, `GET reconcile?from&to`, `GET pnl?from&to`, `POST post-missing`, `POST valuation`, `GET options?q`. Edits use `version` (428 / 409).

## Screens (`/accounting`, `pages/Accounting.jsx`)

Tabs: Journals (filters, list, detail with source link), Approval queue, Chart of accounts (tree, add / edit / deactivate / delete), Account ledger (running balance), Periods & close (months, checklists, close / reopen, year-end close, "Post missing journals"), Opening balances, Checks (integrity + P&L reconciliation with Finance), New manual journal. Bilingual, RTL, 390 px without sideways scroll.

## Demo

The loader runs with the request hook off and posts everything once at the end (backfill), then: opening balances (bank 85,000 and Gulf Pet Supplies 4,250, the day before the first activity) prepared by the demo accountant and approved by the owner; one approved manual journal (bank charges), one waiting for approval (electricity accrual), one approved and reversed (capital entered twice); the oldest demo month is closed when the demo created its period. Removal finds journals by their source / dimension ids and lines, deletes them with the ledger bypass; load → remove restores every table exactly.

## Tests (scratchpad `tests/fix-gl/`)

- `gl/api-test.cjs` **169/169** (fresh DB): permissions defaults; chart (seed, idempotent, system account rename / retype / delete refused incl. DB trigger, add / stale / delete); PO prepayment, freight before receipt, goods bill, landed freight CAP, prepayment application, bill payment; till sales (cash, split, part paid on account with customer dimension, bank transfer with free line → complimentary, weight goods with landed cost per kg); refunds with / without restock; awaiting-confirmation collections post nothing, confirmed post; sales-order deposit → delivery (deposit applied, rest AR) → later payment settles AR; expense post / edit / delete; transfer (no P&L, location values); stock count; opening stock; van return receive / pay; damaged write-off; cash short; idempotency (post again, unique key) and immutability (update / delete / line change / late line insert / unbalanced commit / posting audit); manual journals (unbalanced, control account, 3 decimals, maker-checker, reject + edit + resubmit, supervisor approval, top admin self-approval, attachments and their access, reversal, double reversal, reversal of a reversal, reversal of an automatic journal, audit rows); list filters, account ledger, trial balance; opening balances (date rule, offset, subledgers, no double post); integrity checks; periods (rights, checklist, draft blocks close, late expense redirected with event date kept, manual journal into a closed month refused, DB trigger, reopen rights and audit); year-end close (checklist, closing entry, lock, posting refused, locked month cannot reopen alone, year reopen reverses the entry).
- `gl/backfill-test.cjs` **43/43** (DB filled by the demo loader): journals for every source in the demo, website orders to card clearing, pending web orders and awaiting payments post nothing, grooming coupons gross, complimentary, freight split, demo journals and closed period; all integrity checks (Σdebits = Σcredits, inventory = Finance stock value per location, AR = customer balances per customer, sales orders AR − deposits, AP − prepayments = supplier balances, nothing unposted, no failures); **ledger P&L by channel = Finance for 31 days and for each of 32 days, to the dirham**; all automatic journals deleted and rebuilt by the backfill script through the lag proxy with identical balances; second run posts nothing.
- `gl/ui-test.cjs` **102/102** (Playwright 1280 / 390, EN / AR): menu; chart add / rename / system account locked / deactivate; manual journal prepared at 390 AR (balance indicator, control accounts hidden), maker cannot approve, approved by another accountant at 1280 EN; reversal at 390 EN; period close (1280 EN) and reopen by the top admin (390 AR), accountant sees no reopen; opening balances prepared (390 AR) and approved (1280 EN); every tab at 4 sizes / languages without sideways scroll; checks all OK.

## Notes for phase 2

- Sum `JournalLine` joined to `JournalEntry` with `status = 'POSTED'`; ignore `NIL`, drafts, submitted, rejected.
- Use `entryDate` for period reports (it is always inside an open period); `eventDate` is the business date (Finance reconciliation uses it).
- **P&L reports must exclude `kind = 'CLOSING'`** (or show it separately), otherwise a closed year shows zero.
- P&L by channel: `channel` on REVENUE / DISCOUNT / RETURNS / COGS / COMPLIMENTARY lines; FREIGHT_SOLD and OPEX have no channel (business-wide, as in Finance). OTHER is everything Finance does not report.
- Subledgers: AR by `customerId`; AP and supplier prepayments by `supplierId`; sales-order AR / deposits by `documentRef = 'SO:<orderId>'`; bills by `'BILL:<billId>'`; prepayments by `'PO:<poId>'`; van returns owed by `'VR:<id>'`; till credit by `'SALE:<saleId>'`. Aging can use the line date and these refs.
- Bank reconciliation: money lands in CASH (per location), BANK, CARD_CLEARING (SkipCash / card) and FAWRAN_CLEARING; settlements from clearing to bank are not posted automatically yet (manual journals or phase 2).
- Fixed assets: FIXED_ASSETS, VEHICLES, ACCUM_DEPRECIATION, DEPRECIATION exist; depreciation journals can be posted as automatic journals with their own `sourceType` (add a handler in `lib/ledger/sources.js`, or post via `postJournals`).
- `GET /api/accounting/trial-balance` is a minimal per-account balance; `reconcileWithFinance` / `integrityChecks` (`lib/ledger/reconcile.js`) are reusable.
- New source types: add a handler (pending SQL, load, build) in `sources.js`; it is picked up by the hook, the repair, the backfill and the checklist.

## Open

- Clearing → bank settlements (SkipCash payouts, Fawran) and bank charges are not automatic.
- Stock count adjustments are valued at the location's unit cost when posted (not stored on the movement); the stock valuation trues up the rest. A valuation-at-movement column on `StockMovement` would make it exact per event.
- The first stock valuation of a location goes to opening balance equity; on a live database with old rounding differences that amount is small but is equity, not P&L.
- A freight bill whose journal is posted late (after later receipts) capitalises the receipts' share in its BILL journal (correct totals, one journal instead of two).
- `GET /accounts` and `GET /opening-balances` seed the chart if it is missing (a write on read, once).
- Website orders cancelled after payment reverse the whole sale on its date, as Finance drops it; the refund money is not booked separately (Finance does not count it either).
