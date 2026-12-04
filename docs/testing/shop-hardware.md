# Shop hardware: receipt printer, cash drawer, barcode scanner, touch terminal

Branch `fix-hw`. The shop opens with a Windows 11 touch all-in-one (Chrome / Edge), an 80 mm ESC/POS
thermal printer on the Windows driver, an RJ11 cash drawer on the printer's DK port and a USB
keyboard-wedge barcode scanner. Setup guide for the shop: `docs/shop-hardware-setup.md` (Arabic:
`docs/shop-hardware-setup.ar.md`).

## What changed

| Area | Change |
|---|---|
| Thermal receipts | `.print-invoice.print-paper--thermal80/58` (index.css, "fix-hw: thermal receipts"): 72 mm (48 mm) content centred on the 80 (58) mm page, 1 mm / 2 mm padding, pure black text ≥ 11 px (12 px body, 16 px bold total), dotted black rules, greyscale high-contrast logo (14 mm). Applied on screen too, so the receipt can be measured. |
| Print page | `utils/printDocument.js`: before `window.print()` the page is set to `@page { size: 80mm <receipt height>mm; margin: 0 }` and every other element leaves the print layout (`body.hw-print-open`, ancestors `hw-print-path`) → one page, one strip, one cut, no blank second page. Undone on `afterprint`. One print at a time (a second call while printing is ignored). Waits for the logo (fix-co). |
| Default paper | Retail (till) paper defaults to **Thermal 80 mm** on a terminal with no saved choice (it is a per-browser setting). Also on Settings → Devices. |
| Scanner | `hooks/useBarcodeScanner.js` + `utils/barcode.js`: page-wide, capture-phase listener. Burst = character keys < 50 ms apart ending in Enter / Tab; ≥ 6 characters when a text box has focus (≥ 3 otherwise). Characters come from `KeyboardEvent.code` (Digit/Numpad/Key/Minus …), so the Arabic layout gives the right code; Arabic-Indic / Persian digits → 0-9. A scan's Enter is stopped (no form submit, no button press) and the box it landed in gets its previous value back. |
| Scan targets | Till (exact barcode / SKU of product or variant → add 1 / +1, beep, green flash; not found → message + low beep), stock count (shows the row, cursor in its count; filter Enter no longer submits the count), purchases (selects the product in a line, +1 on repeat), PO receiving (cursor in that line's receive quantity), transfers / van returns (StockLineEditor), product + variant barcode field (`BarcodeInput`: fills the field, Enter never saves). |
| Server | `lib/barcodeText.js` `normalizeBarcode`: transfer lookup, product search, product create / update / import barcodes. |
| Drawer | `POST /api/till/drawer-open` `{ branchId, reason }` (pos → create; own location unless admin): reason ≥ 3 chars (400 `REASON_REQUIRED`), audit `TILL_DRAWER_OPEN` (user, branch, summary with reason, meta with time). Till button "Open drawer (no sale)" → reason dialog → prints the "Drawer opened — no sale" slip (date/time, cashier, location, reason, ref) → the driver opens the drawer. Shown in the Audit log screen. |
| Devices page | `/settings/devices` (admin, supervisor, manager; link in Settings and on the till): till paper size, test receipt EN / AR (logo, company header, long line, Arabic text, items, total, "cut here"), drawer test, scanner test (code, length, likely type, product, "Arabic layout detected"), screen / scale / touch / installed-as-app, Windows checklist. |
| Terminal layout | Pay dock pinned to the bottom of the window (≥ 769 px; floating at 769–959 px), 52 px Pay button, 44 px quantity buttons on touch, floating calculator moved above the dock (it covered "Complete sale"), focused payment fields scroll to the middle (Windows touch keyboard), `inputmode="decimal"` on the cart quantity. |

Not done: Web Serial "direct connection" mode (optional; skipped for the deadline — the driver path
covers the drawer). No demo data added: the only new record is an audit row, and audit rows are
immutable, so demo load → remove could not restore it.

## Tests

`SCRATCH/tests/fix-hw/hw/ui-test.cjs` (Playwright Chromium, fresh seeded DB; `hw/run.sh ui`):

- API: Arabic-Indic digits in the transfer lookup and product search.
- Till scanner: US burst with nothing focused (added once, then qty 2); Arabic layout with
  Arabic-Indic digits in the search box; Code128 letters through the Arabic layout; Arabic-Indic digits
  without key codes; burst while a quantity box is focused (box keeps its value); short fast typing in
  the quantity box is not a scan; slow typing in another box is not a scan; scanner Enter on the focused
  Pay button → no sale; Tab suffix; unknown code message (EN / AR).
- Sale receipt EN / AR: one sale, `print` called exactly once, page `80mm × height`, logo loaded at
  print time, print classes removed afterwards; print-mode checks: 72 mm wide, nothing outside it, all
  text `rgb(0,0,0)`, no text < 11 px, logo greyscale ≤ 15 mm; PDF (`preferCSSPageSize`) has one page,
  80 mm wide; 576-px-wide PNG (printer resolution).
- 25-line receipt on 58 mm: one page, 48 mm content. Fresh browser → Thermal 80 default.
- Reprint from sales history on 80 mm.
- Drawer: no reason 400 (AR + EN), other location 403, accountant 403, cashier 201 + audit row; till
  dialog requires a reason, slip printed once with reason / cashier / location; audit screen lists it.
- Layout: 1024×768, 1366×768, 1920×1080 at 100 % and 125 % (CSS viewport = size / scale − 40 px),
  touch: no horizontal scroll, Pay + total visible and ≥ 44 px, not covered by the calculator, search
  and first cart line visible, all till buttons ≥ 44 px.
- Devices page EN / AR: title, RTL, Arabic-layout scan decoded and flagged, US scan into the box (box
  left empty), test receipt printed once on 80 mm with the long line / Arabic / cut mark, test receipt
  print-mode checks + PDF; cashier denied.
- Count, product form, purchases, transfer scans (Arabic layout too), no form submits.

Result: **150 / 150**. Full regression on the branch (each suite on a fresh DB): co API 89/89, co UI
286/286, business day 323/323, rd 164 + 104, ra 202 + 131, so 150 + 116, vr 125 + 76, rb 155 + 106,
rc 213 + 129, re 165 + 109, rg 105 + 255, menu 64 + 186, pp 156 + 214, gl2 195 + 179, demo
load → remove identical (117 tables, 41/41), gl1 169 + 102 + backfill 43 — all passing, no test changed.

Screenshots / PDFs: `SCRATCH/tests/fix-hw/shots-hw/` — `receipt-sale-80mm-en|ar.png/.pdf`,
`receipt-test-80mm-en|ar`, `receipt-reprint-80mm-en`, `receipt-long-58mm-en`, `till-1366x768.png`,
`till-1366x768-125.png`, `devices-en|ar.png`.

Not verifiable without the hardware: the driver's menu names and whether it feeds blank paper after
the browser's page, the cutter and drawer pulse, Bluetooth pairing, the scanner's real speed / suffix,
the Windows on-screen keyboard.
