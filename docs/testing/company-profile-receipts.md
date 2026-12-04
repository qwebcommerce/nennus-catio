# Company details and logo on every receipt and document

Branch `fix-co`. The owner asked for the company details from the reference image on every receipt,
with a small logo. The details are the default and can be changed in Settings:

| Field | Default |
|---|---|
| Country line | UNITED ARAB EMIRATES |
| Company name (English) | Al Nawras Medi-Lab Supplies |
| Company name (Arabic) | empty, so Arabic documents print the English name |
| P.O. Box | 27426 (the label is printed as "P.O. Box" / "ص.ب") |
| City / address | Sharjah - U.A.E |
| Tel / Fax | 9716 5344550 / 9716 5340255 |
| Email | alnawras@emirates.net.ae |
| Contact person | Ms. Mohini Sanil |
| Tax / registration number, website | optional, empty |
| Logo | the system brand logo (Nennus Catio) until one is uploaded |

## Data

- `CompanyProfile` holds one row per organisation and has an NFR-13 `version` with the bump trigger.
  The logo is `logoFileId`, which points to a `BusinessFile` with purpose `COMPANY_LOGO`.
- Migration `20261212100000_company_profile` is additive. It creates the table and gives every
  organisation that has no profile the defaults. A profile that already exists is never touched, and the
  migration can be run again without changing anything. The seed does the same for the organisations it
  creates. An organisation created later reads the defaults (version 1, nothing written), and its first
  save creates the row.
- The defaults are defined in `src/lib/companyDefaults.js` and repeated in the migration.

## API (`routes/companyProfile.js`)

| Call | Who | Notes |
|---|---|---|
| `GET /api/company-profile` | any signed-in staff | Every till needs it. Returns the fields, `version`, `logo { source: UPLOAD\|DEFAULT, dataUrl, fileName, size }` and `canEdit`. |
| `PATCH /api/company-profile` | Settings → edit | Fields + `version`. Without a version: 428. Stale version: 409 `STALE_EDIT`. The English name is required, the email must be valid and lengths are capped. |
| `POST /api/company-profile/logo` | Settings → edit | Multipart `file` + `version`. Accepts PNG, JPG, WebP or SVG up to 2 MB (413 above that). |
| `DELETE /api/company-profile/logo` | Settings → edit | Takes `version`. The brand logo is printed again. |

- The logo is checked by its real bytes. It is re-encoded as a PNG at most 480 px on the long side
  (metadata dropped). An SVG is accepted only when it is self-contained: no script, event handler,
  entity, foreignObject or link to another file or site. It is rasterised, so no markup is ever stored
  or served. When the logo is replaced or removed, the old file and its storage object are deleted.
- Audit actions: `COMPANY_PROFILE_UPDATE` (with the before and after values of the changed fields),
  `COMPANY_LOGO_UPLOAD` (the summary says when it replaced a logo) and `COMPANY_LOGO_REMOVE`.
- Settings → edit is on by default for the admin and the supervisor / manager and off for every other
  role. The admin can change this on the Permissions screen. Sales, accountant, B2B and driver users
  get 403.
- `GET /api/documents/business`, the header of the fix-rg documents, now returns the company profile.

## The shared header

- **Client:** `components/docs/CompanyHeader.jsx` is the only place the printed company block is
  defined. It shows the small logo, the country line, the name (Arabic name in Arabic, else English),
  the P.O. Box and address, Tel and Fax, Email and website, and the contact person and tax number.
  Numbers, the email and the website are LTR (`<bdi dir="ltr">`) inside Arabic text. In Arabic the logo
  sits on the right.
  - On 80 mm thermal paper the block is stacked and centred, with a 14 mm logo (11 mm on 58 mm paper).
  - On A4 the logo (about 14 mm) sits beside the text, and the header is at most 32 mm tall.
  - `DocHeader` (`DocShared.jsx`) uses it, so every fix-rg document has it.
- **Server:** `drawCompanyHeader()` in `lib/pdfTable.js` draws the same block, with the logo and Arabic
  shaping, at the top of the first page of every server PDF. `tablePdf({ company })` takes the
  `pdfCompany(orgId)` data.
- **Logo delivery:** the logo arrives as a PNG data URL inside the profile. The client caches the
  profile in localStorage (`utils/companyProfile.js`). It loads once per visit in the staff layout,
  updates after a save in Settings and is cleared at sign-out. This lets offline / PWA tills print the
  header and logo with nothing to download, and the logo can never be a broken link.
- **Printing:** `utils/printDocument.js` waits until the document's images are decoded, up to 3 s, then
  calls `window.print()`. The first print is never missing the logo. All receipt and document print
  buttons use it.

## Documents carrying the header

| Document | Where |
|---|---|
| Till sale receipt (shop and van till), printed at checkout | POS (`InvoicePrint`) |
| Reprint of a sale | Sales history |
| Plain-text receipt (copy for text printers), without the logo | POS (`receiptText.js`) |
| Customer account sale / collection receipt | Customer accounts (`InvoicePrint`, `PaymentReceiptPrint`) |
| Refund receipt (new) | Till refunds → Print |
| Online order receipt (new) | Website orders → Print receipt |
| Grooming booking receipt (new) | Appointments → Print |
| Stock transfer note (new) | Transfer history → transfer → Print |
| Van return note (new) | Van returns desk / van dashboard → Print |
| Purchase order, status sheet / goods received, supplier payment, freight and prepayment vouchers | Purchase orders, supplier bills |
| Sales order invoice, payment receipt, delivery note | Sales orders |
| B2B delivery note, invoice, cash receipt | B2B / Wholesale |
| Coupon print sheet | Promotions → coupons → Print |
| Printed dashboard report (header shown only when printing) | Dashboard |
| PDF exports (website orders, customers, products, bookings, supplier bills / payments, expenses, cash-ups, P&L, sales and refunds, stock value, …) | `/api/exports/:list?format=pdf` |
| Accounting report PDFs (trial balance, statements, aging, …) | `/api/accounting/export/:report?format=pdf` |

The new receipts use `SimpleReceipt` with the same frame and header, printed on the Retail paper size
(the transfer note uses Other). On thermal paper they print 72 / 48 mm wide.

Not changed: held carts and quotes have no printed document. Customer emails are plain text and render
no receipt. Barcode labels and the menu guide are not receipts.

## Tests (`scratchpad/tests/fix-co/co`, `run.sh api|ui`, fresh seeded DB)

- `api-test.cjs` (89 checks) covers:
  - defaults after migrate + seed;
  - the migration run again on a database with an organisation without a profile (filled) and one with
    its own values (untouched);
  - an organisation without a row (defaults, version 1, the first save creates the row);
  - reading as admin, sales and B2B staff, and anonymous (401);
  - 403 for sales, accountant and B2B on edit, upload and remove, with nothing changed;
  - 428 / 409 and validation errors (both languages);
  - supervisor allowed; a seed re-run keeps the admin's values;
  - the audit rows with before / after;
  - the logo: GIF, PDF and text refused, unsafe SVGs refused (script, external image, event handler),
    over 2 MB refused (413), missing file, missing and stale version; PNG, JPEG, WebP and SVG stored as
    a ≤ 480 px PNG in storage; replace keeps a single file; remove goes back to the brand logo;
  - PDF exports in English and Arabic (products, customers, sales and refunds, stock value) and the
    accounting trial balance: `pdftotext` finds the company name, P.O. Box, tel and email, and
    `pdfimages` finds the logo on page 1 (the brand logo when none is uploaded).
- `ui-test.cjs` (287 checks, demo data loaded):
  - every document in the table above, in English and Arabic, at 80 mm thermal and A4. Each shows the
    company name (Arabic name in Arabic), P.O. Box, tel and email, and the logo `<img>` has loaded
    (`naturalWidth > 0`). The tel, fax, email and P.O. Box are LTR. In Arabic the layout is RTL with
    the logo on the right. Thermal output is at most 72 mm wide with the logo at most 15 mm; A4 output
    fits the page width with a header at most 32 mm tall;
  - the logo had loaded when `print()` ran (sales history reprint, and a real POS sale in each
    language);
  - the dashboard header is hidden on screen;
  - Settings: a sales user doesn't see the section. The admin, at 390 px, sees the defaults and the
    brand logo, saves a field, gets the browser-side 2 MB refusal and the server's GIF refusal,
    uploads an SVG (both previews show it and the next receipt prints it), then removes it. The three
    audit rows are written, and the Arabic Settings page is RTL;
  - no page or server errors.
- Screenshots (`scratchpad/tests/fix-co/shots/`) include `till-receipt-en-thermal80.png`,
  `till-receipt-ar-thermal80.png`, `purchase-order-en-A4.png`, `pdf-export-products-en-1.png` and
  `settings-company-390.png`.

Demo data: the demo doesn't change the company profile (the defaults are the demo). Load → remove
leaves every table identical.
