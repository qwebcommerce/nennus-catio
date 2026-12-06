# Till: two-panel layout (cart table + product grid)

**Where:** Selling → Till (`/pos`).

The till was redesigned to follow the client's reference picture: a white **cart panel** on the left
(right in Arabic) and a **product browser** on the right (left in Arabic). On a desktop or touch
terminal (769 px and wider) the till fills the screen and the page itself never scrolls: the cart
table and the product grid scroll inside their panels. "Message to customer" and the "SL" box of the
reference were left out, as asked.

Code: `client/src/pages/POS.jsx`, `client/src/components/pos/` (`PosCartTable.jsx`,
`PosProductGrid.jsx`, `PosCustomerPicker.jsx`, `PosCameraScan.jsx`, `PosDialogs.jsx`,
`posTerminalSettings.js`, `PosLayout.css`), strings in `client/src/i18n/translationsPui.js`.
Server: the product list includes the product's sale unit (`saleUnit`), the open cash session
includes its number of sales (`_count.sales`).

## 1. Cart panel

| Reference | Till |
|---|---|
| Location select with building icon | **Selling location** select. The building button opens the location chooser. Changing the location while the cart has items asks first (in-app dialog). Until a location is chosen, the chooser covers the two panels only (the menu and top bar stay usable). |
| Number box ("87") | **Sales**: number of sales in the open till session (cash-up). Invoice numbers are random, so there is no "next number" to show. |
| Customer select, ×, add button | Customer box: type a name or phone (local list, then the server from 2 characters), **×** back to walk-in, purple **Add customer** button (name, phone, address; the new customer is selected). |
| Item box: barcode icon, "Item name/Barcode/Itemcode", camera, + | Same. Typing shows the search results (touch panel as before, `pos-search-held-carts.md`). **+** adds the highlighted result. The camera button scans a barcode with the device camera where the browser can (BarcodeDetector); otherwise it says so and points to the scanner / typing. The USB scanner works as before, without focus. |
| Previous Due: 0.00 | **Previous Due** of the chosen customer (their account balance), brown bold; 0.00 for walk-in. |
| Table ITEM NAME … SUBTOTAL × | Same 9 columns (grey upper-case header). UNIT = the product's sale unit (else kg / pc). STOCK = stock at the till location. QUANTITY = − / box / + (weight goods in kg, ± 100 g). DISCOUNT: the till has no per-line discount, so it is 0.00, or the full amount when a manager ticks **Free** in that column. TAX 0.00 (sales carry no VAT today). × removes the line. |
| Empty cart picture | "No items added yet / Scan barcode or search item to add to the list" with a round grey cart icon. |
| % Discount, ⚙ Settings, T&C | **Discount**: amount, reason, coupon, offers, amount due. **Settings** (this device): receipt paper, print the receipt automatically after each sale, default customer; links to Devices and Receipt content. **T&C**: the receipt's return / exchange policy; staff with Settings edit change it (EN / AR, saved with the receipt settings, audited); others read it. |

Under the bottom bar: **Hold cart** (dialog: label + Hold cart / Save hold) and **Held carts (n)**;
after a sale the **Last sale** bar (Print again, Copy receipt); the payment strip (method buttons,
then the method's own field: amount received + change for cash, transfer reference, delivery
address …) with **Payment options** (split payment, pay part now, payment link, delivery details,
whole invoice free); the dock with Items / Qty / Discount, **Amount due** and **Complete sale & print**.

Top bar: ☰ (menu), title, Till / B2B tabs, Grooming today (when there are appointments), Refunds,
Open drawer (no sale), Devices, Refresh, Held carts. The calculator button sits at the top right.

## 2. Product browser

- **-All Categories-** and **-All Brands-** selects, each with a reset button; the brand select is
  hidden while no product has a brand. **Search Item Name...** (name, SKU or barcode) with a reset.
- Cards (~140 × 190 px, 4 columns at 1600 px): quantity badge (purple; red at 0), picture or a grey
  placeholder, bold name (2 lines), "QAR 30.00" (variants: the lowest price). Out-of-stock cards are
  tinted pink.
- A tap adds the product. Products with sizes ask for the size; weight goods ask for the kg. The
  till's stock rule is unchanged: an out-of-stock product, or more than the stock, is refused with a
  message ("… is out of stock at this location", "Only 2 of … in stock here").
- The grid scrolls inside the panel and shows 48 cards at a time (more while scrolling, or **Show more**).

## 3. Screen sizes

- **1366 × 768 (Windows touch kiosk), 1024 × 768, 1600:** the side menu folds into ☰ so the till has
  the whole width; both panels fit, no page scroll, targets at least 44 px. Narrow cart panels hide
  TAX / UNIT, then STOCK.
- **1800 px and wider:** the side menu stays open.
- **Phones (≤ 768 px):** **Cart (n)** / **Products** tabs; cart lines become cards; the amount due
  and Complete sale button stay at the bottom; no sideways scroll.
- **Short screens (125 % zoom on a 768 px tall terminal, e.g. 819 × 574 CSS px):** tighter spacing,
  payment methods shown as icons on one line, so Complete sale stays on screen.
- Arabic: everything mirrors (cart on the right).

## 4. Feature checklist (kept from the previous till)

Each line was checked by the browser test `pui/ui-test.cjs` (P) or by the existing suites that still
pass against the new layout (E: pos, hw, rb, so, bday, dlg, menu, co, rcp …).

| Feature | Checked by |
|---|---|
| Location chooser, change location with confirmation | P §9, E dlg |
| Customer choice, walk-in, quick add customer | P §4, E rb / bday |
| Product search (touch panel, keyboard, mouse), USB scanner | P §3, E pos / hw |
| Variants and weight prompts | P §3 |
| Quantity edit, remove, stock limit | P §2–3 |
| Free line / whole invoice free (managers) | P §3, E so |
| Discount, reason, coupon, offers | P §5, E bday |
| Payment methods, cash received / change, bank transfer reference, split, pay part now, payment link, on delivery + hold | P §6 / §9, E rb / so / co |
| Cash session required for cash (warning + link) | E bday |
| Complete sale, receipt print (paper size, auto-print), print again, copy receipt | P §5–6, E rcp / hw |
| Hold cart with label, held carts modal, resume / delete | P §7, E pos / hw |
| Open drawer (no sale), Devices, refunds, grooming today, refresh | E hw, P §1 |
| Below-cost warning | E so |
| Arabic RTL, 1366 / 1920 / 1024 touch / 390 | P §10 |

## 5. How to check by hand

1. Open the till at 1366 × 768: cart left, grid right, no scroll bar on the page.
2. Tap a few cards: lines appear with unit, stock, price, subtotal; tap an out-of-stock card → message.
3. Pick a customer with a balance → Previous Due shows it in brown.
4. Discount → 5 → Done: the dock shows Discount 5.00. Settings → untick auto-print. T&C → read / edit.
5. Cash → amount received → change; Complete sale & print → the Sales box goes up by one.
