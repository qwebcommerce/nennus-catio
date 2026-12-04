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
 */
const PRINTABLE = ".print-invoice img, .rg-doc-live img, .dashboard-print-area img, .co-head img";
const PAGE_STYLE_ID = "hw-thermal-page";

function ready(img) {
  if (img.complete && img.naturalWidth > 0) return Promise.resolve();
  if (img.complete) return Promise.resolve(); // broken: printed without it rather than waiting
  if (typeof img.decode === "function") return img.decode().catch(() => undefined);
  return new Promise((resolve) => {
    img.addEventListener("load", resolve, { once: true });
    img.addEventListener("error", resolve, { once: true });
  });
}

export async function imagesReady(timeoutMs = 3000) {
  const imgs = [...document.querySelectorAll(PRINTABLE)];
  await Promise.race([Promise.all(imgs.map(ready)), new Promise((r) => setTimeout(r, timeoutMs))]);
}

const isThermal = (el) => el.classList.contains("print-paper--thermal80") || el.classList.contains("print-paper--thermal58");

/** The thermal receipt about to be printed, or null (A4 / A5 / Letter documents print as before). */
export function activeThermalReceipt() {
  const live = document.querySelector(".rg-doc-live");
  if (document.body.classList.contains("rg-doc-open") && live) return isThermal(live) ? live : null;
  const list = [...document.querySelectorAll(".print-invoice")].filter(isThermal);
  return list.find((el) => el.childElementCount > 0 && el.getBoundingClientRect().height > 0) || null;
}

/**
 * Sizes the print page to the receipt and hides the rest of the screen from print.
 * Returns a function that undoes it.
 */
export function prepareThermalPrint(el) {
  if (!el) return () => {};
  const heightPx = Math.ceil(el.getBoundingClientRect().height);
  // CSS px are 1/96 in. A few mm extra so rounding never spills one line onto a second page.
  const heightMm = Math.min(3000, Math.max(40, Math.ceil((heightPx * 25.4) / 96) + 6));
  const widthMm = el.classList.contains("print-paper--thermal58") ? 58 : 80;
  let style = document.getElementById(PAGE_STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = PAGE_STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = `@page { size: ${widthMm}mm ${heightMm}mm; margin: 0; }`;
  const marked = [];
  if (!document.body.classList.contains("rg-doc-open")) {
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      n.classList.add("hw-print-path");
      marked.push(n);
    }
    el.classList.add("hw-print-target");
    document.body.classList.add("hw-print-open");
  }
  el.dataset.printPage = `${widthMm}x${heightMm}`;
  return () => {
    style.remove();
    marked.forEach((n) => n.classList.remove("hw-print-path"));
    el.classList.remove("hw-print-target");
    document.body.classList.remove("hw-print-open");
  };
}

let printing = false;
let printCount = 0;
/** True while a print is being prepared or spooled. */
export function isPrinting() {
  return printing;
}

/** window.print() after the document's images are ready (and after `delayMs` for React to render). */
export async function printDocument({ delayMs = 0, timeoutMs = 3000 } = {}) {
  if (printing) return false;
  printing = true;
  let undo = () => {};
  try {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    await imagesReady(timeoutMs);
    undo = prepareThermalPrint(activeThermalReceipt());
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
if (typeof window !== "undefined") window.__hwPrint = { active: activeThermalReceipt, prepare: prepareThermalPrint };
