# Receipt content settings and long blank thermal receipts (fix-rcp)

## What was built

- **Settings → Receipt content** (`components/ReceiptSettingsForm.jsx`, Settings → edit only): lines below
  the company block (VAT/TRN, hours, web/social), footer message, return/exchange policy, WhatsApp /
  contact line — each in English and Arabic (an empty language falls back to the other); show toggles
  (logo, cashier, customer name/phone, payment breakdown, item SKU, discount lines, "You saved X");
  barcode (Code 128) or QR of the receipt number; receipt titles per kind (empty = built-in title in
  the receipt language); the receipt paper of this terminal, which **is** Settings → Print → Retail (same
  stored value, not a copy). Live preview on the receipt paper (80 / 58 mm) and A4, in either language.
- API `GET /api/receipt-settings` (any staff, `canEdit`), `PATCH` (Settings → edit, `version` required:
  428 / 409). Model `ReceiptSettings` (migration `20261220100000_receipt_settings`), no row = defaults =
  the receipt as printed before. Audit `RECEIPT_SETTINGS_UPDATE` (before/after of the changed fields),
  in the audit "Settings" group; client labels in `lib/auditLabels.js`.
- Applied to: till sale / reprint / account sale (`InvoicePrint`), account collection
  (`PaymentReceiptPrint`, no number → no code), refund, online order, booking, transfer, van return
  (`SimpleReceipt`, facts tagged cashier / customer / payment), drawer slip (logo, header lines, title),
  Devices test print, plain-text receipt. Server PDFs are A4 table exports, not receipts: unchanged.
- QR: `utils/qrCode.js` (byte mode, level M, v1–10), checked module-for-module against the `qrcode`
  package (64 symbols) and on the printed receipt.
- **Settings → Devices → Quick setup guide** (collapsible steps) = `docs/shop-quick-setup.md` / `.ar.md`.

## Long blank receipts — root causes found

In our code:
1. **Reports on thermal paper had no page size.** `printDocument` only sized `.print-invoice` receipts;
   Dashboard / report areas with Print → Reports = 80 mm printed on the driver's paper length
   (Playwright: 3 Letter pages, first one blank). Now every thermal print area is sized, and reports are
   measured in a page-wide (80 mm) frame because width media queries apply to the page in print.
2. **Too much paper after each receipt.** Page height was receipt + 6 mm on top of a 4 mm spacer in
   each receipt (and trailing paragraph margins): 10–15 mm blank per receipt. Now content + one 5 mm
   cutter margin for every template (measured: 5.2–6.5 mm blank).
3. **Measurement could differ from the print.** Web fonts were not awaited and print-only parts
   (`co-print-only`, `dashboard-print-hide`) were measured in their screen state. Now fonts still loading are awaited (at most 800 ms)
   and the area is measured with `body.hw-measure` (print-only parts shown, screen-only hidden).
4. **A4 documents outside the document viewer** (B2B docs, coupon sheet, A4 reprints) printed with
   `visibility:hidden` on the rest of the page, which still takes space → blank extra pages. They now
   print alone like receipts. Note: with `--kiosk-printing` every print goes to the default printer, so
   any A4 document printed on the till comes out as a 297 mm strip; the guide says not to.
5. html/body had `min-height:100%` and no print reset; now `height:auto; min-height:0; margin:0` in print.

Checked and not a cause: every receipt path goes through `printDocument` (only the product barcode
label and the menu guide call `window.print()` directly — not receipts); no fixed 297 / 3276 mm heights in
CSS; no iframe; no server PDF receipts.

Driver / Chrome side (the most likely cause on the shop PC, cannot be tested here): our own
`shop-hardware-setup.md` said "pick the longest 80 mm roll size" (80 × 3276 mm). Chrome prints the page
on the driver's paper size, and raster drivers feed the whole page length unless paper saving is on;
also Chrome "Margins: Default" / "Fit to page". Corrected; the quick guide gives the driver settings.

## Tests (`SCRATCH/tests/fix-rcp/rcp/`, `run.sh api|ui`)

| Suite | Covers | Result |
|---|---|---|
| api | defaults, read for all staff, 401/403, 428, 409 (+If-Match), validation (10 cases, bilingual), normalisation, titles, audit + group + facets, QR encoder = `qrcode` | 68/68 |
| ui | default receipt unchanged; print height 1/40 items × 80/58 mm × EN/AR (one page, page = content + 5 mm, blank 3–8 mm, html/body reset, nothing else printed); form + live preview EN/AR, fallback, paper = Print → Retail, save toast, audit; stale edit on two screens; AR 390 phone, 1024 touch, 44 px; cashier has no form; receipts with settings EN/AR (QR verified), toggles + barcode, refund receipt (title, QR, 30 lines one page), test print, dashboard on 80 mm one page; Devices guide EN/AR 1280/390 | 189/189 |
