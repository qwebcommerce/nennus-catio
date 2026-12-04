# Product pricing: purchase price, selling prices, margins, profitability

Branch `fix-pp`. A product (and each variant) has three prices, all whole dirhams in the database
and riyals in the API and on screen:

| Field | Meaning | Where it is used |
|---|---|---|
| `cost` — **Purchase price** | What the business pays the supplier, per piece (per kg for weight goods). | Margins on the form and the list; opening stock and stock counts without a cost; the sale cost where a location has no average yet. |
| `price` — **Selling price (retail)** | Till and website price. | POS, website, sales orders. |
| `wholesalePrice` — **Wholesale price (B2B)** | Optional. | List price of B2B delivery notes (products without variants; variants keep their own price). |

`ProductVariant.cost` is new (migration `20261210100000_variant_cost`, additive, registered in
`moneyFields`).

## Product form

- Purchase price, selling price and wholesale price fields, each with a short hint; for products sold
  by the carton (pieces per carton ≥ 2) the carton amount is shown under the purchase and selling prices.
- **Live calculation** (dirham math): profit per piece / kg, **margin %** = profit ÷ selling price,
  **markup %** = profit ÷ purchase price, for retail and for wholesale. Below the purchase price: red
  warning ("you would sell at a loss"); equal: "no profit". Without a purchase price: a note says profit
  can't be calculated yet.
- **Average cost per location** (read-only, `GET /api/products/:id/costs`): locations whose average
  differs from the purchase price entered, and locations holding stock without any cost ("filled with the
  purchase price when you save"). The explanation: sales use the location's weighted average;
  purchases update it; the purchase price here never overwrites an existing average.
- Variants: purchase price and selling price per variant with a margin badge; a new variant starts with
  the product's purchase price.

## Costs permission (`costs`: view, edit)

Default on (view + edit) for admin, supervisor / manager and accountant; off for every other role.
Shown on the Permissions screen ("Purchase prices and margins") and in **Who sees what** (section
`guide-costs`: sets / sees / hidden per role).

- **Without Costs → view** the server removes every cost field (`cost`, `unitCost`, `costAmount`,
  `complimentaryCost`, `receiptUnitCost`, `lineValue`, margins, `costSummary`…) from the answers of
  products, sales, sales orders, B2B, online orders, refunds, customers, inventory, transfers, held carts,
  dashboard, pending and driver routes (`hideCostsUnlessAllowed`). The products list ignores the cost
  filter and margin sort; the Excel export has no Purchase price / Margin columns; the dashboard's
  estimated profit is empty; the POS never shows a below-cost hint; profitability report and its exports
  answer 403.
- **Without Costs → edit** a purchase price sent on create / edit / Excel import is ignored (the rest of
  the product saves).
- Purchasing (purchase orders, supplier bills), Finance and Accounting keep their own module rights:
  their users need costs to do the work.

## Stock cost rules

- **Opening stock** (product create, variant opening stock, Excel import) is valued at the purchase
  price (variant: the variant's).
- **Stock count up** (`setStockCount`) on a row without a cost uses the purchase price (variant first).
- **Setting / changing a purchase price later** (form, variant, Excel import) fills only stock rows whose
  unit cost is empty — never an existing average — and only when the price actually changed. The value
  gained is posted at once as a valuation journal per location (source `INVENTORY_VALUATION`, id
  `COST_FILL:<product or IMPORT>:<location>`, Dr Inventory / Cr Opening balance equity) after pending
  entries are posted, so the ledger keeps matching stock value. The audit row lists the filled locations.
- **Sale cost** fallback when the location has no average: variant line → variant purchase price, else
  product purchase price, else 0 (same for SO deliveries, website orders, van returns and the ledger's
  stock-movement source).

## Products list and Excel

- Columns purchase price (a range for variant products), selling price (wholesale under it) and margin %
  (lowest variant margin); badge **No purchase price** (also when any active variant lacks one).
- Filter `?cost=missing|below`, sort `?sort=margin|-margin` (no margin last).
- Excel export / sample / import columns **Purchase price**, **Selling price**, **Wholesale price**
  (export adds Margin % for cost users). Old headers `Price` / `Cost` (and Arabic سعر البيع / سعر الشراء /
  سعر الجملة) are still read. An empty purchase price cell keeps the stored purchase price. Invalid
  purchase / wholesale price → row error (bilingual).

## Product profitability (Analytics → Product profitability; `GET /api/analytics/profitability`)

Needs Costs → view. Range and location like the other analytics tabs. Per product and per category:
sold and returned quantity (kg for weight goods), revenue, cost, gross profit, margin %; lines with no
recorded cost are flagged. Revenue: sale totals less delivery fee spread over the paid lines by net line
amount (exact allocation), SO / B2B delivery lines, less refunds spread over their lines and van returns
received; cost: the cost recorded on each line. Free goods are left out (complimentary, as in Finance).

**Reconciliation**: products' gross profit + delivery fees / sale amounts on no line − refunds without
lines + sales-order amounts on no line − van returns without lines + grooming and relocation (net) −
complimentary − freight on sold goods = **Finance gross profit**; the difference is shown and is 0.00.
Exports `product-profit` and `category-profit` (CSV / Excel, English / Arabic) from `/api/exports`.

## Tests (`scratchpad/tests/fix-pp/pp`, fresh seeded DB)

- `api-test.cjs` — permission defaults; prices saved in dirhams / answered in riyals; list summary, filter,
  sort; cost hidden in every answer for sales / driver / B2B staff (deep scan) and ignored on create / edit /
  import without Costs → edit; variant cost for opening stock, sale and SO delivery; filling empty unit
  costs only (average untouched) with the valuation journal amount; stock count at the purchase price;
  Excel new and old headers; B2B wholesale list price; profitability = Finance gross profit (all
  locations and one location), totals vs SQL, exports and refusals; accounting integrity checks.
- `ui-test.cjs` — 1280 / 390 × English / Arabic: form prices, live margins, warnings, carton hint,
  average cost, save (purchase price, variant price, fill), list columns / filter / sort, cashier sees no
  cost on Products and POS and no cost in any API answer, profitability tab (reconciliation 0.00, category
  view, CSV), Permissions and Who sees what; no sideways scroll, RTL, no errors.

Demo data: every demo product and variant has a purchase price; load → remove leaves every table
identical.
