/**
 * fix-co: the company profile printed at the top of every receipt and printable document
 * (docs/testing/company-profile-receipts.md).
 *
 * - One CompanyProfile row per organisation (NFR-13 version, audited edits in routes/companyProfile.js).
 * - Organisations without a row get DEFAULT_COMPANY (migration 20261212100000_company_profile fills
 *   existing ones, ensureCompanyProfile() the seed and organisations created later). An existing row
 *   is never overwritten.
 * - Logo: an uploaded PNG / JPEG / WebP / SVG, checked and re-encoded as a small PNG (SVG is
 *   rasterised, so no markup is ever stored or served) and kept as a BusinessFile (purpose
 *   COMPANY_LOGO, Supabase when configured, else the database). Without one the system brand logo
 *   (assets/brand-logo.png, the Nennus Catio logo) is used.
 * - The logo goes to the client as a data URL inside the profile, so documents print it at once,
 *   offline too, and it can never be a broken link.
 */
import fs from "fs";
import sharp from "sharp";
import { prisma } from "./prisma.js";
import { fail } from "./bizError.js";
import { sniffFileType } from "./fileCheck.js";
import { saveBusinessFile } from "./businessFiles.js";
import { BUSINESS_DOCUMENTS_BUCKET, downloadObject, removeObjects } from "./storage.js";

import { DEFAULT_COMPANY } from "./companyDefaults.js";

export { DEFAULT_COMPANY };

/** Editable text fields and their maximum length. nameEn is required. */
export const PROFILE_FIELDS = Object.freeze({
  nameEn: 120,
  nameAr: 120,
  country: 80,
  poBox: 40,
  address: 160,
  tel: 40,
  fax: 40,
  email: 120,
  contactPerson: 80,
  taxNumber: 60,
  website: 120,
});

export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
/** Longest side of the stored logo: plenty for a 14–18 mm logo at 600 dpi. */
export const LOGO_MAX_SIDE = 480;

const BRAND_LOGO = new URL("../../assets/brand-logo.png", import.meta.url);
let brandLogo = null;
function brandLogoBuffer() {
  if (brandLogo === null) {
    try {
      brandLogo = fs.readFileSync(BRAND_LOGO);
    } catch {
      brandLogo = false;
    }
  }
  return brandLogo || null;
}

const PROFILE_SELECT = {
  id: true,
  version: true,
  nameEn: true,
  nameAr: true,
  country: true,
  poBox: true,
  address: true,
  tel: true,
  fax: true,
  email: true,
  contactPerson: true,
  taxNumber: true,
  website: true,
  logoFileId: true,
  updatedAt: true,
  logoFile: { select: { id: true, fileName: true, size: true, storagePath: true, createdAt: true } },
};

/** Creates the default profile when the organisation has none; an existing row is left as it is. */
export async function ensureCompanyProfile(db, orgId) {
  return db.companyProfile.upsert({
    where: { organizationId: orgId },
    create: { organizationId: orgId, ...DEFAULT_COMPANY },
    update: {},
    select: { id: true },
  });
}


/** The stored profile, or the defaults (not written) when the organisation has none yet. */
export async function readCompanyProfile(orgId, db = prisma) {
  const row = await db.companyProfile.findUnique({ where: { organizationId: orgId }, select: PROFILE_SELECT });
  if (row) return row;
  // version 1: the row is created with the defaults (version 1) on the first save.
  return { id: null, version: 1, ...DEFAULT_COMPANY, logoFileId: null, logoFile: null, updatedAt: null };
}

// Uploaded logo bytes by file id (a file never changes: a new upload is a new file).
const logoCache = new Map();

async function uploadedLogoBytes(fileId) {
  if (logoCache.has(fileId)) return logoCache.get(fileId);
  const file = await prisma.businessFile.findUnique({ where: { id: fileId }, select: { content: true, storagePath: true } });
  let buf = null;
  if (file?.content) buf = Buffer.from(file.content);
  else if (file?.storagePath) {
    try {
      buf = await downloadObject(BUSINESS_DOCUMENTS_BUCKET, file.storagePath);
    } catch (e) {
      console.error("[company-logo] download failed:", e?.message || e);
      return null; // not cached: tried again next time
    }
  }
  if (logoCache.size > 50) logoCache.clear();
  logoCache.set(fileId, buf);
  return buf;
}

/** The logo to print: { buffer, source: "UPLOAD" | "DEFAULT" } or null when there is none. */
export async function companyLogo(profile) {
  if (profile?.logoFileId) {
    const buf = await uploadedLogoBytes(profile.logoFileId);
    if (buf?.length) return { buffer: buf, source: "UPLOAD" };
  }
  const brand = brandLogoBuffer();
  return brand ? { buffer: brand, source: "DEFAULT" } : null;
}

/** API view of the profile, with the logo as a PNG data URL (or null). */
export async function companyProfileView(orgId) {
  const p = await readCompanyProfile(orgId);
  const logo = await companyLogo(p);
  const out = { version: p.version };
  for (const k of Object.keys(PROFILE_FIELDS)) out[k] = p[k] || "";
  out.logo = logo
    ? {
        source: logo.source,
        dataUrl: `data:image/png;base64,${logo.buffer.toString("base64")}`,
        fileName: logo.source === "UPLOAD" ? p.logoFile?.fileName || "logo.png" : null,
        size: logo.buffer.length,
        uploadedAt: logo.source === "UPLOAD" ? p.logoFile?.createdAt || null : null,
      }
    : null;
  out.updatedAt = p.updatedAt;
  return out;
}

/** Profile + logo bytes for server-rendered PDFs (lib/pdfTable.js drawCompanyHeader). */
export async function pdfCompany(orgId) {
  const p = await readCompanyProfile(orgId);
  const logo = await companyLogo(p);
  const fields = {};
  for (const k of Object.keys(PROFILE_FIELDS)) fields[k] = p[k] || "";
  return { ...fields, logo: logo?.buffer || null };
}

/** Validates the editable fields in `body` (only the keys present). Returns the data to write. */
export function profileData(body) {
  const data = {};
  for (const [k, max] of Object.entries(PROFILE_FIELDS)) {
    if (body?.[k] === undefined) continue;
    const v = String(body[k] ?? "").replace(/\s+/g, " ").trim();
    if (v.length > max) {
      throw fail(400, "COMPANY_FIELD_TOO_LONG", `النص طويل جداً (الحد ${max} حرفاً)`, `The text is too long (at most ${max} characters)`, { field: k });
    }
    data[k] = v || null;
  }
  if (data.nameEn === null) throw fail(400, "COMPANY_NAME_REQUIRED", "أدخل اسم الشركة بالإنجليزية", "Enter the company name in English", { field: "nameEn" });
  if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    throw fail(400, "COMPANY_EMAIL_INVALID", "البريد الإلكتروني غير صالح", "The email address is not valid", { field: "email" });
  }
  return data;
}

// ------------------------------------------------------------------ logo upload

const LOGO_TYPE_AR = "الشعار يجب أن يكون صورة PNG أو JPG أو SVG أو WebP";
const LOGO_TYPE_EN = "The logo must be a PNG, JPG, SVG or WebP image";

/** An SVG document (optional BOM, XML declaration and comments before <svg). */
function looksLikeSvg(buf) {
  const head = buf.subarray(0, 4096).toString("utf8").replace(/^﻿/, "").trimStart();
  return /^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head);
}

/**
 * SVG is accepted only as a self-contained drawing: no scripts, event handlers, entities,
 * embedded HTML or references to other files / sites. It is then rasterised to PNG.
 */
function svgSafe(text) {
  if (/<!ENTITY|<script|<foreignObject|<iframe|<embed|<object/i.test(text)) return false;
  if (/\son[a-z]+\s*=/i.test(text)) return false;
  // href / xlink:href / url() may only point inside the document (#id) or to an embedded data: image.
  const refs = [...text.matchAll(/(?:href\s*=\s*["']([^"']*)["'])|(?:url\(\s*["']?([^"')]*)["']?\s*\))/gi)];
  return refs.every((m) => {
    const v = String(m[1] ?? m[2] ?? "").trim();
    return !v || v.startsWith("#") || /^data:image\/(png|jpeg|gif|webp);base64,/i.test(v);
  });
}

/**
 * Checks an uploaded logo (real bytes, ≤ 2 MB, PNG / JPEG / WebP / SVG) and returns a small PNG
 * without metadata: { buffer, width, height }.
 */
export async function normalizeLogo(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  if (!buf.length) throw fail(400, "FILE_REQUIRED", "اختر ملفاً لرفعه", "Choose a file to upload");
  if (buf.length > LOGO_MAX_BYTES) throw fail(413, "LOGO_TOO_LARGE", "الشعار أكبر من 2 ميغابايت", "The logo is larger than 2 MB");
  const kind = sniffFileType(buf);
  const svg = !kind && looksLikeSvg(buf);
  if (!svg && (!kind || !["image/png", "image/jpeg", "image/webp"].includes(kind.mime))) {
    throw fail(400, "LOGO_TYPE_INVALID", LOGO_TYPE_AR, LOGO_TYPE_EN);
  }
  if (svg && !svgSafe(buf.toString("utf8"))) {
    throw fail(400, "LOGO_SVG_UNSAFE", "ملف SVG يحتوي على شيفرة أو روابط خارجية وتم رفضه", "The SVG contains scripts or external links and was refused");
  }
  const options = { limitInputPixels: 50_000_000, failOn: "error", pages: 1, ...(svg ? { density: 300 } : {}) };
  try {
    const { data, info } = await sharp(buf, options)
      .rotate()
      .resize({ width: LOGO_MAX_SIDE, height: LOGO_MAX_SIDE, fit: "inside", withoutEnlargement: !svg })
      .png({ compressionLevel: 9 })
      .toBuffer({ resolveWithObject: true });
    if (!info.width || !info.height) throw new Error("empty");
    return { buffer: data, width: info.width, height: info.height };
  } catch {
    throw fail(400, "LOGO_TYPE_INVALID", LOGO_TYPE_AR, LOGO_TYPE_EN);
  }
}

/** Stores a normalised logo as a BusinessFile (purpose COMPANY_LOGO). */
export async function saveLogoFile({ orgId, userId, buffer, originalName }) {
  const base = String(originalName || "logo").replace(/\.[^.]*$/, "") || "logo";
  return saveBusinessFile({ orgId, userId, purpose: "COMPANY_LOGO", buffer, originalName: `${base}.png` });
}

/** Deletes a replaced / removed logo file (row, and its storage object best effort). */
export async function deleteLogoFile(db, file) {
  if (!file?.id) return;
  logoCache.delete(file.id);
  await db.businessFile.delete({ where: { id: file.id } }).catch(() => null);
  if (file.storagePath) await removeObjects(BUSINESS_DOCUMENTS_BUCKET, [file.storagePath]);
}
