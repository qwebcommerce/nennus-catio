# Shop hardware setup — till, receipt printer, cash drawer, barcode scanner

For the person setting up the shop terminal. Arabic version: `shop-hardware-setup.ar.md`.

Hardware:

| Device | What it is |
|---|---|
| POS terminal "Nebular Gemini 1 SE" | Windows 11 touch-screen all-in-one (15.6"), Chrome or Edge |
| 80 mm thermal receipt printer ("80MM BLUETOOTH PRINTER") | ESC/POS, 203 dpi, auto-cutter, USB / LAN / Bluetooth; printable width 72 mm |
| GP USB barcode scanner | USB keyboard ("keyboard wedge"): types the code, then Enter |
| Cash drawer (RJ11) | Opened by the receipt printer through its DK (drawer kick) port |

How it works together: the app prints the receipt through the **Windows printer driver**. The browser
renders the receipt (Arabic included) as an image, so the printer's own fonts and code pages are never
used. The browser cannot send commands to the drawer: the **printer driver opens the drawer every time
it prints** (a driver setting). That is why every cash sale prints a receipt, and "Open drawer (no
sale)" prints a small slip.

> Menu names in the Windows driver differ between printer makers. Names below marked *typically*
> are what the common 80 mm ESC/POS drivers ("POS-80", Xprinter-style) use. They have not been tried
> on this exact printer — check them against the driver that comes with it.

---

## 1. Receipt printer (USB, recommended)

1. Install the printer's **Windows driver** from the CD / download that came with the printer
   (choose the 80 mm model, USB port). Plug in the USB cable and switch the printer on.
2. **Settings → Bluetooth & devices → Printers & scanners**: select the printer → **Set as default**.
   Turn **off** "Let Windows manage my default printer".
3. Printer → **Printing preferences** (and *typically* also **Printer properties → Device Settings /
   Advanced**):
   - **Paper size**: 80 mm **receipt** size — *typically* "80mm x Receipt" / "72mm x Receipt"
     (variable length, ends where the receipt ends) or "80 x 297 mm". Do **not** pick A4 or the
     longest roll size ("80(72.1) x 3276 mm") unless the driver also has a paper-saving / "reduce blank"
     option that is on: Windows may feed the whole page length of blank paper after every receipt.
     Short version of this guide: `shop-quick-setup.md`.
   - **Margins**: none / 0.
   - **Cut**: *typically* "Paper cut" / "Cut at end of document" / "Cutter: Partial cut" → **on, at
     end of document** (not "per page").
   - **Cash drawer**: *typically* "Cash Drawer" / "Open cash drawer" / "Drawer kick-out" → **Drawer 1,
     open before printing** (or after printing). Pulse default (often "Pin 2, 25/250 ms").
   - If there is a "**paper saving**", "reduce blank lines" or "feed to end of page" option: set it
     so the printer **does not feed blank paper** to the end of the page size.
4. Print a Windows test page from the printer properties to check the driver works.
5. **Plug the cash drawer's RJ11 cable into the printer's DK / "Cash drawer" port** (not the LAN port).

Alternatives:

- **Bluetooth**: Windows **Settings → Bluetooth & devices → Add device → Bluetooth**, choose
  "80MM BLUETOOTH PRINTER" (PIN *typically* `0000` or `1234`). Then install the same Windows driver
  on the Bluetooth COM port Windows created (Device Manager → Ports shows it). USB is more reliable for
  a fixed till.
- **LAN**: give the printer a fixed IP, install the driver with a "Standard TCP/IP port" to that IP.

## 2. Browser: silent printing (no print dialog each sale)

Make a desktop shortcut that opens the till with silent printing:

1. Right-click the desktop → **New → Shortcut**.
2. Target (Chrome):

   ```
   "C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing --app=https://<your-domain>/pos
   ```

   Edge:

   ```
   "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --kiosk-printing --app=https://<your-domain>/pos
   ```

3. Name it "Till". Use only this shortcut on the till.
4. **Close every Chrome / Edge window first** (also in the system tray — "Continue running background
   apps" off in the browser settings), otherwise the flag is ignored by the already running browser.

With `--kiosk-printing` the browser prints straight to the **default printer** with its default
settings. Each sale prints exactly once, after the logo has loaded; the till is then ready for the next
sale. Add `--kiosk` instead of `--app=` if the till must run full-screen without the window frame.

Optional: install the app (Chrome / Edge menu → **Install app** / "Apps → Install this site as an
app"). An installed app opens in its own window; to keep silent printing, edit the installed app's
shortcut (Start menu → right-click → Open file location → Properties) and add `--kiosk-printing`
after `chrome_proxy.exe` / `msedge_proxy.exe`.

## 3. In the app

1. Log in as the owner / supervisor → **Settings → Devices & till setup** (also the **Devices** button on
   the till).
2. **Till receipt paper on this terminal**: **Thermal 80 mm** (default on a new terminal). Saved in
   this browser — set it once on each till.
3. **Print test receipt (English)** and **(Arabic)**. Check: logo clear, nothing cut off at the edges,
   Arabic correct, one continuous strip, **one cut at the end**, black (not grey) text, and the
   **drawer opens** (if the driver's cash-drawer option is on).
4. **Cash drawer → Open drawer (no sale)**: enter a reason → a small "Drawer opened — no sale" slip
   prints and the drawer opens. Each opening is in **Audit log** (action `TILL_DRAWER_OPEN`, who,
   location, time, reason).
5. **Barcode scanner**: scan a product — the code and the product appear (no need to tap the box).

Windows display: **Settings → System → Display → Scale: 100 % or 125 %** (150 % works but shows less
of the cart).

## 4. Barcode scanner (USB)

- Plug-and-play: Windows sees it as a keyboard. Default suffix **Enter** (CR) — keep it. Tab also works.
- On the till a scan adds the item **wherever the focus is** (search box, quantity box, nothing
  focused). A quantity / price box that had focus keeps its value. The scanner's Enter never completes
  the sale. Same code again → quantity + 1. Unknown code → message "No product found for barcode …"
  and a low beep.
- **Arabic keyboard layout**: works — the app reads the key positions, not the letters, and
  Arabic-Indic digits (٠١٢…) are converted. The Devices page says "Arabic keyboard layout active —
  decoded correctly" when that happened.
- Also works on: stock count (finds the item, cursor in its counted quantity), purchases (adds the line),
  purchase-order receiving, transfers / van returns, the product form's barcode field (fills it, never
  saves the form).
- Products need their barcode entered in **Products → barcode** (scan into the field).

## 5. Daily use

- Cash sale → **Complete sale & print** → receipt prints → drawer opens.
- Refund → open the refund receipt and print it → drawer opens (cash refunds).
- Change for a customer / count float → **Open drawer (no sale)** with a reason.

## 6. Troubleshooting

| Problem | Likely cause → fix |
|---|---|
| Print dialog still appears | Browser not started from the `--kiosk-printing` shortcut, or another Chrome/Edge window was already open. Close all windows (and background apps) and use the shortcut. |
| Receipt prints on the wrong printer | The receipt printer is not the Windows **default** printer; turn off "Let Windows manage my default printer". |
| Blank receipt | Wrong driver / port (USB001 vs COM), or paper roll in upside down (thermal side must face the head: scratch test). Print a Windows test page. |
| Text cut off on the sides | Driver paper size is not 80 mm (e.g. A4 or 58 mm), or the app's paper is 58 mm. Set the driver to 80 mm and Devices → Thermal 80 mm. |
| Two pages / long blank paper after the receipt | Driver "cut per page" or a fixed page length: set cut at **end of document**, roll paper size, paper saving on. |
| Drawer does not open | Driver cash-drawer option off; RJ11 in the LAN port instead of DK; drawer locked with its key; try the other pulse pin (Pin 5) in the driver. Test with Devices → Open drawer. |
| Scanner types Arabic letters elsewhere | Normal in Windows apps with the Arabic layout; inside the app scans are decoded correctly. In other programs switch the layout (Win + Space). |
| Scan does nothing | Scanner suffix not Enter/Tab, or it types too slowly (set the scanner's "inter-character delay" to 0 / fast mode). Check in Devices → scanner box. |
| Faint / grey print | Paper quality or print density: raise "Darkness / Density" in the driver; use proper 80 mm thermal paper. |
| Logo missing on the first receipt | Upload the logo in Settings → Company details; the app waits for it before printing. |
| Layout too big / pay button hidden | Windows scale above 125 % or browser zoom not 100 % (Ctrl + 0). |

## What could not be checked without the real hardware

Tested in Chrome (automated): receipt PDFs at 80 / 58 mm are one page with 72 / 48 mm black content,
English and Arabic; one print call per sale; scanner bursts with US and Arabic key layouts; the
no-sale slip and its audit entry; the till layout at 1024×768, 1366×768, 1920×1080, 100 % and 125 %
with touch. **Not tested on the physical devices**: the driver's exact menu names, that it honours the
page size sent by the browser (no blank feed), cut and drawer pulse timing, Bluetooth pairing, the
scanner model's default suffix and speed, and the Windows on-screen keyboard behaviour.
