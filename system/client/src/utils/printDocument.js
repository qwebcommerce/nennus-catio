/**
 * fix-co: print once every picture of the printed document has loaded (the company logo above all),
 * so the first print is never missing the logo. Gives up waiting after `timeoutMs`.
 *
 * fix-hw: thermal receipts (Retail paper 80 / 58 mm, docs/shop-hardware-setup.md):
 *  - the page is exactly the receipt: `@page { size: 80mm <receipt height>; margin: 0 }`, so a long
 *    receipt is one continuous strip with one cut at the end and there is never a blank second page;
 *  - everything else on the screen is taken out of the print layout (body.hw-print-open);
 *  - one print at a time: a second call while a print is being prepared or spooled is ignored
 *    (double tap on "Pay", or Chrome's --kiosk-printing returning at once), see `isPrinting()`.
 *
 * fix-rcp: "long extra empty receipts" (docs/testing/receipt-settings.md → root causes):
 *  - reports printed on 80 / 58 mm paper (Dashboard → Print with Settings → Print → Reports = thermal)
 *    had no page size at all → printed on the driver's paper length (A4 / 3276 mm), several pages;
 *    every thermal print area is sized now, not only receipts;
 *  - the page height is the receipt height + a fixed 5 mm for the cutter (was + 6 mm on top of a
 *    4 mm spacer at the end of each receipt: ~10–15 mm of blank paper per receipt);
 *  - measured after the web fonts are ready and with the print-only parts of the area shown and the
 *    screen-only parts hidden (hw-measure), so the page matches what is printed;
 *  - A4 / A5 documents outside the document viewer also print alone (everything else removed from
 *    the print layout): no blank pages after the document.
 */
const PRINTABLE = ".print-invoice img, .rg-doc-live img, .dashboard-print-area img, .co-head img";
const PAGE_STYLE_ID = "hw-thermal-page";
/** Blank paper after the last line so the auto-cutter never cuts through text. */
export const CUT_MARGIN_MM = 5;
/** Longest page we ask for (the 80 mm roll driver sizes go up to 3276 mm). */
const MAX_PAGE_MM = 3200;

function ready(img) {
  if (img.complete && img.naturalWidth > 0) return Promise.resolve();
  if (img.complete) return Promise.resolve(); // broken: printed without it rather than waiting
  if (typeof img.decode === "function") return img.decode().catch(() => undefined);
  return new Promise((resolve) => {
    img.addEventListener("load", resolve, { once: true });
    img.addEventListener("error", resolve, { once: true });
  });
}

export async function imagesReady(timeoutMs = 3000, { fonts: waitFonts = false } = {}) {
  const imgs = [...document.querySelectorAll(PRINTABLE)];
  // Thermal receipts are measured for the page height: web fonts still loading (e.g. no internet on
  // the till) delay that print by at most 800 ms. A4 pages do not depend on it.
  const fonts =
    waitFonts && document.fonts?.status === "loading"
      ? Promise.race([Promise.resolve(document.fonts.ready).catch(() => undefined), new Promise((r) => setTimeout(r, 800))])
      : Promise.resolve();
  await Promise.race([Promise.all([...imgs.map(ready), fonts]), new Promise((r) => setTimeout(r, timeoutMs))]);
}

const isThermal = (el) => el.classList.contains("print-paper--thermal80") || el.classList.contains("print-paper--thermal58");
const shown = (el) => el.childElementCount > 0 && el.getBoundingClientRect().height > 0;

/** The area about to be printed: the open document, else the receipt / report block that has content. */
export function activePrintTarget() {
  const live = document.querySelector(".rg-doc-live");
  if (document.body.classList.contains("rg-doc-open") && live) return live;
  // Previews (Settings → Receipt content) are never printed.
  const areas = [...document.querySelectorAll(".print-invoice, .dashboard-print-area")].filter((el) => !el.closest("[data-print-preview]") && shown(el));
  return areas.find(isThermal) || areas[0] || null;
}

/** The thermal receipt / report about to be printed, or null (A4 / A5 / Letter documents). */
export function activeThermalReceipt() {
  const el = activePrintTarget();
  return el && isThermal(el) ? el : null;
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

/** Page height for a thermal print area: its height (rounded up) + the cutter margin, in whole mm. */
export function thermalPageMm(el, heightPx = el.getBoundingClientRect().height) {
  const mm = Math.ceil((heightPx * 25.4) / 96 + 0.5) + CUT_MARGIN_MM;
  return Math.min(MAX_PAGE_MM, Math.max(30, mm));
}

const PATH_STYLE = "display:block;position:static;margin:0;padding:0;border:0;width:auto;max-width:none;min-width:0;height:auto;min-height:0;overflow:visible;transform:none;";

/**
 * Height of `el` laid out in a page-wide window (80 / 58 mm): in print the page is the window, so
 * width media queries (phone layouts) apply there and not on the wide screen. Used for reports
 * (Dashboard) printed on thermal paper; receipts have a fixed layout and are measured in place.
 */
async function heightInPageFrame(el, widthMm) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = `position:fixed;left:-20000px;top:0;width:${widthMm}mm;height:200px;border:0;visibility:hidden;`;
  document.body.appendChild(frame);
  try {
    const doc = frame.contentDocument;
    doc.open();
    doc.write("<!doctype html><html><head></head><body></body></html>");
    doc.close();
    for (const a of ["dir", "lang", "data-theme"]) {
      const v = document.documentElement.getAttribute(a);
      if (v != null) doc.documentElement.setAttribute(a, v);
    }
    const loads = [];
    for (const n of document.querySelectorAll('link[rel="stylesheet"], style')) {
      const c = doc.importNode(n, true);
      if (c.tagName === "LINK") loads.push(new Promise((r) => { c.onload = r; c.onerror = r; }));
      doc.head.appendChild(c);
    }
    doc.body.className = `${document.body.className} hw-measure`;
    doc.body.style.cssText = "margin:0;padding:0;min-height:0;height:auto;";
    let node = el.cloneNode(true);
    node.setAttribute("data-hw-measure", "1");
    node.style.position = "static";
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const c = a.cloneNode(false);
      c.removeAttribute("id");
      c.style.cssText += PATH_STYLE;
      c.appendChild(node);
      node = c;
    }
    doc.body.appendChild(doc.importNode(node, true));
    await Promise.race([Promise.all(loads), new Promise((r) => setTimeout(r, 1500))]);
    if (doc.fonts?.ready) await Promise.race([doc.fonts.ready, new Promise((r) => setTimeout(r, 1000))]);
    await nextFrame();
    const target = doc.querySelector("[data-hw-measure]");
    return target ? target.getBoundingClientRect().height : null;
  } catch {
    return null;
  } finally {
    frame.remove();
  }
}

/**
 * Sizes the print page to the receipt (thermal only) and hides the rest of the screen from print.
 * Returns a function that undoes it.
 */
export function prepareThermalPrint(el, heightPx = null) {
  if (!el) return () => {};
  let style = null;
  if (isThermal(el)) {
    const heightMm = heightPx ? thermalPageMm(el, Math.max(heightPx, el.getBoundingClientRect().height)) : thermalPageMm(el);
    const widthMm = el.classList.contains("print-paper--thermal58") ? 58 : 80;
    style = document.getElementById(PAGE_STYLE_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = PAGE_STYLE_ID;
      document.head.appendChild(style);
    }
    style.textContent = `@page { size: ${widthMm}mm ${heightMm}mm; margin: 0; }`;
    el.dataset.printPage = `${widthMm}x${heightMm}`;
  }
  const marked = [];
  if (!document.body.classList.contains("rg-doc-open")) {
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      n.classList.add("hw-print-path");
      marked.push(n);
    }
    el.classList.add("hw-print-target");
    document.body.classList.add("hw-print-open");
  }
  return () => {
    if (style) style.remove();
    marked.forEach((n) => n.classList.remove("hw-print-path"));
    el.classList.remove("hw-print-target");
    document.body.classList.remove("hw-print-open");
  };
}

/** Lays the area out as it prints (print-only parts shown, screen-only parts hidden), then sizes the page. */
export async function measureAndPrepare(el) {
  if (!el) return () => {};
  document.body.classList.add("hw-measure");
  // Measuring forces a synchronous layout, so receipts need no wait. Charts (reports) resize a little later.
  let heightPx = null;
  if (el.classList.contains("dashboard-print-area") && isThermal(el)) {
    await nextFrame();
    await new Promise((r) => setTimeout(r, 200));
    heightPx = await heightInPageFrame(el, el.classList.contains("print-paper--thermal58") ? 58 : 80);
  }
  const undo = prepareThermalPrint(el, heightPx);
  return () => {
    undo();
    document.body.classList.remove("hw-measure");
  };
}

let printing = false;
let printCount = 0;
/** True while a print is being prepared or spooled. */
export function isPrinting() {
  return printing;
}

/** window.print() after the document's images and fonts are ready (and after `delayMs` for React to render). */
export async function printDocument({ delayMs = 0, timeoutMs = 3000 } = {}) {
  if (printing) return false;
  printing = true;
  let undo = () => {};
  try {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    let target = activePrintTarget();
    await imagesReady(timeoutMs, { fonts: !!target && isThermal(target) });
    target = activePrintTarget() || target;
    undo = await measureAndPrepare(target);
    printCount += 1;
    window.dispatchEvent(new CustomEvent("app-print", { detail: { n: printCount } }));
    window.print();
  } finally {
    // Chrome's window.print() returns when the dialog closes, or at once with --kiosk-printing once
    // the page has been rendered for the printer: undo the page set-up on "afterprint" or shortly after.
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.removeEventListener("afterprint", finish);
      undo();
      printing = false;
    };
    window.addEventListener("afterprint", finish);
    setTimeout(finish, 1500);
  }
  return true;
}

// Diagnostics / automated print checks (Devices page, tests): size the page like a real print.
if (typeof window !== "undefined") {
  window.__hwPrint = { active: activeThermalReceipt, target: activePrintTarget, prepare: prepareThermalPrint, measure: measureAndPrepare, pageMm: thermalPageMm };
}
