# Shop quick setup — receipt printer, Chrome, drawer, scanner

One page for the till (Windows 11 + 80 mm thermal printer with cutter). Arabic: `shop-quick-setup.ar.md`.
Details and alternatives (Bluetooth, LAN, Edge): `shop-hardware-setup.md`. The same steps are in the app:
**Settings → Devices & till setup → Quick setup guide**.

1. **Receipt printer driver**
   - Install the printer's Windows driver (80 mm model, USB). **Settings → Bluetooth & devices → Printers**:
     select it → **Set as default**; turn off "Let Windows manage my default printer".
   - Printer → **Printing preferences** (also *Printer properties → Device settings*). Names differ by driver:
     - **Paper size**: 80 mm receipt, 72 mm printable — "80mm x Receipt" / "Receipt" / "80 x 297 mm".
       Not A4; not "80 x 3276 mm" unless paper saving below is on.
     - **Stop wasted paper**: "Page mode: off" / "Document" / "Continuous"; "Paper saving" or
       "Reduce blank: on"; "Feed after print: off / minimal".
     - **Cut**: "Partial cut" or "Full cut" **after each job** (end of document, not per page). Margins 0.
   - Print a Windows test page, then in the app **Devices → Print test receipt**.
2. **Chrome kiosk shortcut**
   - Desktop → New → Shortcut, target:
     `"C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing --kiosk https://<your-domain>/pos`
   - **Once, first**: open Chrome normally (**without** `--kiosk-printing`), print one receipt and in the
     print dialog choose: Printer = receipt printer, **Margins: None**, **Scale: 100 (Default)**,
     **Headers and footers: off**, **Background graphics: on**. Chrome remembers these for kiosk printing.
   - Close every Chrome window (and "continue running background apps": off), then use only the shortcut.
3. **Cash drawer**: RJ11 cable into the printer's **DK / Cash drawer** port (not LAN). Driver: "Open cash
   drawer" → Drawer 1, before/after printing. Test: **Devices → Open drawer (no sale)**.
4. **Barcode scanner**: USB keyboard mode, **English (US)** layout, suffix **Enter**. Test in **Devices → scanner box**.
5. **Touch keyboard**: Windows **Settings → Time & language → Typing → Touch keyboard** → "Show the touch
   keyboard when there's no keyboard attached" **on** (or *Always*).
6. **Troubleshooting**
   - **Long blank paper after the receipt** → driver paper size is A4 / 3276 mm or page mode is on: set
     80 mm Receipt + paper saving; in Chrome Margins **None**, Scale **100**, no "Fit to page". Do not print
     A4 documents (purchase orders, B2B invoices, reports set to A4) from the kiosk till: they go to the
     receipt printer as a full A4 page.
   - **Prints twice** → driver Copies = 2, or two Chrome windows open (close all, use the shortcut).
   - **No cut** → driver: cut at end of document on; check the printer has a cutter (and its cover is closed).
   - **Arabic shows as boxes** → print from the app, not the printer's tool; driver set to print as
     graphics / image, not "printer fonts".
