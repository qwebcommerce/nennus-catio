/**
 * fix-rcp: receipt content — Settings → "Receipt content" (docs/testing/receipt-settings.md).
 *
 * One ReceiptSettings row per organisation (NFR-13 version, audited edits in routes/receiptSettings.js).
 * Without a row the DEFAULT_RECEIPT values apply: they reproduce the receipt as it was printed before
 * this setting existed (no extra lines, no footer, no code; logo, cashier, customer, payment and
 * discount lines shown; no SKU, no "You saved"). The row is created on the first save only.
 *
 * Texts are bilingual (…En / …Ar). The client prints the text of the receipt language and falls back
 * to the other language when that one is empty.
 */
import { prisma } from "./prisma.js";
import { fail } from "./bizError.js";

/** Multi-line texts: [maximum characters, maximum lines]. */
export const RECEIPT_TEXTS = Object.freeze({
  headerEn: [300, 5],
  headerAr: [300, 5],
  footerEn: [300, 4],
  footerAr: [300, 4],
  policyEn: [600, 8],
  policyAr: [600, 8],
  contactEn: [160, 2],
  contactAr: [160, 2],
});

export const RECEIPT_TOGGLES = Object.freeze([
  "showLogo",
  "showCashier",
  "showCustomer",
  "showPayments",
  "showSku",
  "showDiscounts",
  "showSavings",
]);

/** Receipt kinds whose title can be changed (EN / AR); empty → the built-in title. */
export const RECEIPT_TITLE_KINDS = Object.freeze(["sale", "refund", "account", "order", "booking", "transfer", "vanReturn", "drawer"]);
export const RECEIPT_TITLE_MAX = 60;
export const RECEIPT_CODES = Object.freeze(["NONE", "BARCODE", "QR"]);

export const DEFAULT_RECEIPT = Object.freeze({
  headerEn: "",
  headerAr: "",
  footerEn: "",
  footerAr: "",
  policyEn: "",
  policyAr: "",
  contactEn: "",
  contactAr: "",
  titles: {},
  showLogo: true,
  showCashier: true,
  showCustomer: true,
  showPayments: true,
  showSku: false,
  showDiscounts: true,
  showSavings: false,
  receiptCode: "NONE",
});

const SELECT = {
  id: true,
  version: true,
  updatedAt: true,
  titles: true,
  receiptCode: true,
  ...Object.fromEntries(Object.keys(RECEIPT_TEXTS).map((k) => [k, true])),
  ...Object.fromEntries(RECEIPT_TOGGLES.map((k) => [k, true])),
};

/** Only known kinds with non-empty texts: { sale: { en, ar } }. */
function cleanTitles(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const kind of RECEIPT_TITLE_KINDS) {
    const t = raw[kind];
    if (!t || typeof t !== "object") continue;
    const en = String(t.en ?? "").replace(/\s+/g, " ").trim();
    const ar = String(t.ar ?? "").replace(/\s+/g, " ").trim();
    if (en || ar) out[kind] = { en, ar };
  }
  return out;
}

/** API view: every field present (defaults filled in), plus version. */
export async function receiptSettingsView(orgId, db = prisma) {
  const row = await db.receiptSettings.findUnique({ where: { organizationId: orgId }, select: SELECT });
  const out = { version: row?.version ?? 1, saved: Boolean(row), updatedAt: row?.updatedAt ?? null };
  for (const k of Object.keys(RECEIPT_TEXTS)) out[k] = row?.[k] ?? DEFAULT_RECEIPT[k];
  for (const k of RECEIPT_TOGGLES) out[k] = row ? row[k] : DEFAULT_RECEIPT[k];
  out.receiptCode = row?.receiptCode || DEFAULT_RECEIPT.receiptCode;
  out.titles = cleanTitles(row?.titles);
  return out;
}

/** The organisation's row, created with the defaults when missing. */
export async function receiptSettingsRow(db, orgId) {
  await db.receiptSettings.upsert({ where: { organizationId: orgId }, create: { organizationId: orgId }, update: {}, select: { id: true } });
  return db.receiptSettings.findUnique({ where: { organizationId: orgId }, select: SELECT });
}

const tooLong = (field, max) =>
  fail(400, "RECEIPT_TEXT_TOO_LONG", `النص طويل جداً (الحد ${max} حرفاً)`, `The text is too long (at most ${max} characters)`, { field });
const tooManyLines = (field, max) =>
  fail(400, "RECEIPT_TOO_MANY_LINES", `عدد الأسطر كبير جداً (الحد ${max} أسطر)`, `Too many lines (at most ${max} lines)`, { field });

/** Validates the fields present in `body`; returns the data to write (only those keys). */
export function receiptSettingsData(body) {
  const data = {};
  for (const [k, [max, maxLines]] of Object.entries(RECEIPT_TEXTS)) {
    if (body?.[k] === undefined) continue;
    if (body[k] !== null && typeof body[k] !== "string") throw fail(400, "RECEIPT_SETTINGS_INVALID", "قيمة غير صالحة في إعدادات الإيصال", "Invalid value in the receipt settings", { field: k });
    const lines = String(body[k] ?? "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((l) => l.replace(/[\t ]+/g, " ").trim());
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    while (lines.length && !lines[0]) lines.shift();
    const v = lines.join("\n");
    if (v.length > max) throw tooLong(k, max);
    if (lines.length > maxLines) throw tooManyLines(k, maxLines);
    data[k] = v || null;
  }
  for (const k of RECEIPT_TOGGLES) {
    if (body?.[k] === undefined) continue;
    if (typeof body[k] !== "boolean") throw fail(400, "RECEIPT_SETTINGS_INVALID", "قيمة غير صالحة في إعدادات الإيصال", "Invalid value in the receipt settings", { field: k });
    data[k] = body[k];
  }
  if (body?.receiptCode !== undefined) {
    if (!RECEIPT_CODES.includes(body.receiptCode)) throw fail(400, "RECEIPT_SETTINGS_INVALID", "قيمة غير صالحة في إعدادات الإيصال", "Invalid value in the receipt settings", { field: "receiptCode" });
    data.receiptCode = body.receiptCode;
  }
  if (body?.titles !== undefined) {
    if (body.titles !== null && (typeof body.titles !== "object" || Array.isArray(body.titles))) {
      throw fail(400, "RECEIPT_SETTINGS_INVALID", "قيمة غير صالحة في إعدادات الإيصال", "Invalid value in the receipt settings", { field: "titles" });
    }
    for (const kind of Object.keys(body.titles || {})) {
      if (!RECEIPT_TITLE_KINDS.includes(kind)) throw fail(400, "RECEIPT_SETTINGS_INVALID", "قيمة غير صالحة في إعدادات الإيصال", "Invalid value in the receipt settings", { field: `titles.${kind}` });
      for (const lang of ["en", "ar"]) {
        const v = body.titles[kind]?.[lang];
        if (v != null && typeof v !== "string") throw fail(400, "RECEIPT_SETTINGS_INVALID", "قيمة غير صالحة في إعدادات الإيصال", "Invalid value in the receipt settings", { field: `titles.${kind}.${lang}` });
        if (String(v ?? "").trim().length > RECEIPT_TITLE_MAX) throw tooLong(`titles.${kind}.${lang}`, RECEIPT_TITLE_MAX);
      }
    }
    data.titles = cleanTitles(body.titles);
  }
  return data;
}

/** Field names whose value differs between the stored row and `data`. */
export function changedReceiptFields(row, data) {
  return Object.keys(data).filter((k) => {
    if (k === "titles") return JSON.stringify(cleanTitles(row?.titles)) !== JSON.stringify(data.titles);
    return (row?.[k] ?? null) !== data[k];
  });
}
