/**
 * fix-hw: barcode text from a USB scanner (keyboard wedge) or typed by hand.
 *
 * The scanner "types" the code with the keyboard layout that Windows has active. With the Arabic
 * layout the same physical keys give Arabic letters (and sometimes Arabic-Indic digits), so a scan
 * is decoded from the physical key (KeyboardEvent.code), never from the produced character, and
 * every code is normalised (Arabic-Indic / Persian digits → 0-9) before it is looked up.
 */

const ARABIC_INDIC_ZERO = 0x0660; // ٠ … ٩
const PERSIAN_ZERO = 0x06f0; // ۰ … ۹

/** Arabic-Indic and Persian digits → ASCII 0-9; trims; removes invisible direction marks. */
export function normalizeBarcode(raw) {
  let out = "";
  for (const ch of String(raw ?? "")) {
    const c = ch.codePointAt(0);
    if (c >= ARABIC_INDIC_ZERO && c <= ARABIC_INDIC_ZERO + 9) out += String(c - ARABIC_INDIC_ZERO);
    else if (c >= PERSIAN_ZERO && c <= PERSIAN_ZERO + 9) out += String(c - PERSIAN_ZERO);
    else if (c === 0x200e || c === 0x200f || c === 0x061c || c === 0xfeff) continue;
    else out += ch;
  }
  return out.trim();
}

/** Same code, ignoring letter case (Code39 / SKU typed in lower case). */
export function sameCode(a, b) {
  if (a == null || b == null) return false;
  const x = normalizeBarcode(a);
  const y = normalizeBarcode(b);
  return Boolean(x) && x.toUpperCase() === y.toUpperCase();
}

/** Physical keys a 1D scanner sends (US layout scan codes) → character. */
const CODE_CHARS = {
  Minus: ["-", "_"],
  Equal: ["=", "+"],
  Period: [".", ">"],
  Comma: [",", "<"],
  Slash: ["/", "?"],
  Backslash: ["\\", "|"],
  Semicolon: [";", ":"],
  Quote: ["'", "\""],
  BracketLeft: ["[", "{"],
  BracketRight: ["]", "}"],
  Backquote: ["`", "~"],
  Space: [" ", " "],
  NumpadAdd: ["+", "+"],
  NumpadSubtract: ["-", "-"],
  NumpadMultiply: ["*", "*"],
  NumpadDivide: ["/", "/"],
  NumpadDecimal: [".", "."],
};
const SHIFT_DIGITS = [")", "!", "@", "#", "$", "%", "^", "&", "*", "("];

/**
 * One keydown → the character the scanner meant, from the physical key (layout independent).
 * Returns { ch, fromCode, layoutDiffers } or null for keys that are not characters.
 */
export function decodeScanKey(e) {
  const code = e.code || "";
  let ch = null;
  let m;
  if ((m = /^Digit(\d)$/.exec(code))) ch = e.shiftKey ? SHIFT_DIGITS[Number(m[1])] : m[1];
  else if ((m = /^Numpad(\d)$/.exec(code))) ch = m[1];
  else if ((m = /^Key([A-Z])$/.exec(code))) {
    // Latin layout: keep the letter as typed (Shift / Caps Lock); other layouts: Shift decides.
    const k = typeof e.key === "string" ? e.key : "";
    ch = k.length === 1 && k.toUpperCase() === m[1] ? k : e.shiftKey ? m[1] : m[1].toLowerCase();
  }
  else if (CODE_CHARS[code]) ch = CODE_CHARS[code][e.shiftKey ? 1 : 0];
  if (ch != null) {
    const key = typeof e.key === "string" ? e.key : "";
    // Another layout (Arabic letters, Arabic-Indic digits) produced a different character.
    return { ch, fromCode: true, layoutDiffers: key.length === 1 && key.toUpperCase() !== ch.toUpperCase() };
  }
  // No physical code (on-screen keyboard, some remote tools): fall back to the character itself.
  if (typeof e.key === "string" && e.key.length === 1) {
    return { ch: normalizeBarcode(e.key) || e.key, fromCode: false, layoutDiffers: normalizeBarcode(e.key) !== e.key };
  }
  return null;
}
