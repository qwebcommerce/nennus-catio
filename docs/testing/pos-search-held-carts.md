# Till: product search on the touch terminal, held carts modal, Sales history in Selling

## 1. Product search with the touch keyboard

**Where:** Selling → Till, the search box at the top ("Search by name or SKU to add…").

On the shop's Windows 11 touch terminal the on-screen keyboard covers the lower part of the screen.
The search results are now a touch panel that stays usable while the keyboard is up:

- The results **do not close** when the box loses focus or the keyboard is hidden. They close on:
  the **×** button, **Escape** (also when the box no longer has focus), picking a product (the search
  is cleared, ready for the next scan), clearing the search, or a **tap** clearly outside the box and
  the results. A finger drag (scrolling the page) outside does not close them.
- The panel is sized to the space between the box and the top of the keyboard (browser
  VisualViewport; without it, the window height), so every result can be scrolled to and reached.
- The list scrolls on its own by finger. Dragging the list never adds a product; only a tap
  (moved less than 10 px) does. After a tap the box is not focused again, so the keyboard stays down;
  the USB scanner works without focus.
- Rows are 60 px: picture, name, SKU / barcode, stock (red when 0) and price.
- While the box has focus on a touch screen the panel shows **Hide keyboard** (takes the focus off the
  box, the results stay). Tapping the box again reopens the results.
- Arrow keys + Enter and mouse clicks work as before; the USB scanner (`useBarcodeScanner`) is unchanged.

Code: `client/src/components/PosProductSearch.jsx` (+ `.css`), used by `pages/POS.jsx`.

**Check (touch terminal):** type "kib" → results; close the touch keyboard → results stay; scroll the
list with a finger → nothing is added; tap a result → added once; tap the page title → closed.

## 2. Held carts in a modal

**Where:** Till → **Held carts (n)** (top bar, next to Refresh; also on the "Hold the current cart" card).

- The held carts list moved from the checkout column into a modal. The card in the column keeps the
  label field and **Hold cart / Save hold**; the checkout dock keeps its Hold cart button.
  (Since the two-panel layout, `pos-layout.md`, the label and **Hold cart / Save hold** are in the
  **Hold cart** dialog opened from the cart's bottom bar.)
- Each held cart shows its label (or "Cart #…"), customer (or Walk-in), item count, total, the time
  it was held (Qatar time; date when not today) and who held it, with **Resume** and **Delete**.
- **Delete** asks inside the modal (Keep / Yes, delete). **Resume** over a cart that already has
  items asks before replacing it; resuming takes the cart off the held list (as before) and closes the modal.
- Escape, × or the backdrop close the modal; Escape first cancels an open question. The list scrolls
  inside the modal; it fits 1366×768 / 1024×768 touch screens and 390 px phones (Arabic RTL too).
- Same API as before: `GET /api/held-carts?branchId=`, `POST /api/held-carts`, `DELETE /api/held-carts/:id`.
  There never was a separate held-carts page or route, so nothing had to be redirected.

Code: `client/src/components/HeldCartsDialog.jsx` (+ `.css`).

## 3. Sales history in the Selling menu

Sales history (`/sales`) moved from **Overview** to **Selling**, right under the Till, in the desktop
sidebar and the phone drawer (both come from `client/src/lib/menuDefinition.js`). Route and rule are
unchanged (`pos` or `reports`). See `menu-roles.md`.

## Tests

Suite `SCRATCH/tests/fix-pos/pos/` (`run.sh api|ui`, each on a fresh seeded DB): held carts API and
menu definition (api), Playwright touch tests for the search (blur, keyboard hide, VisualViewport
shrink with a controllable viewport, finger drag vs tap, outside tap / drag, ×, Escape, arrows,
scanner, fallback without VisualViewport, 390 AR) and the held carts modal (1366 / 1024 touch, 390 AR).
