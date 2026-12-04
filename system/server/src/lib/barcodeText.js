/**
 * fix-hw: a barcode as a USB scanner or a person typed it → the stored form. With the Arabic
 * keyboard layout active the digits can arrive as Arabic-Indic (٠-٩) or Persian (۰-۹) digits;
 * they are the same code. Also drops invisible direction marks and surrounding spaces.
 */
export function normalizeBarcode(raw) {
  let out = "";
  for (const ch of String(raw ?? "")) {
    const c = ch.codePointAt(0);
    if (c >= 0x0660 && c <= 0x0669) out += String(c - 0x0660);
    else if (c >= 0x06f0 && c <= 0x06f9) out += String(c - 0x06f0);
    else if (c === 0x200e || c === 0x200f || c === 0x061c || c === 0xfeff) continue;
    else out += ch;
  }
  return out.trim();
}
