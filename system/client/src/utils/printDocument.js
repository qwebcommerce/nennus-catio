/**
 * fix-co: print once every picture of the printed document has loaded (the company logo above all),
 * so the first print is never missing the logo. Gives up waiting after `timeoutMs`.
 */
const PRINTABLE = ".print-invoice img, .rg-doc-live img, .dashboard-print-area img, .co-head img";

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

/** window.print() after the document's images are ready (and after `delayMs` for React to render). */
export async function printDocument({ delayMs = 0, timeoutMs = 3000 } = {}) {
  if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
  await imagesReady(timeoutMs);
  window.print();
}
