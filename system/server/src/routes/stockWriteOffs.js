import { Router } from "express";
import multer from "multer";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { authMiddleware, requireModule } from "../middleware/auth.js";
import { writeAudit } from "../lib/auditLog.js";
import { lockStockRow, moveStock } from "../lib/stockLedger.js";
import { toBaseQuantity, lineNames } from "../lib/stockUnits.js";
import { fmt, lineAmount } from "../lib/money.js";
import { fail, optText } from "../lib/bizError.js";
import { canSeeCosts, hideCostsUnlessAllowed } from "../lib/productCosts.js";
import { BUSY_RETRY, isDeadlockError } from "../lib/dbErrors.js";
import { shownQty, stockReport } from "../lib/stockReport.js";
import { saveBusinessFile, signedFileLink, uploadError } from "../lib/businessFiles.js";
import { sniffFileType } from "../lib/fileCheck.js";
import { qatarDayStart } from "../lib/qatarTime.js";

/**
 * fix-wo: stock write-off (docs/testing/stock-write-off.md). The only way to take stock off by
 * hand: damaged, expired, lost, theft, used in the shop / sample, or other (with a note). It only
 * ever reduces stock; there is no way to add stock here (manual adjustments and counts stay
 * refused, 403 MANUAL_STOCK_DISABLED).
 *
 *   GET  /api/stock-writeoffs/reasons              the reasons (bilingual)
 *   GET  /api/stock-writeoffs/stock?branchId=&q=   items with stock at a location (for the dialog)
 *   POST /api/stock-writeoffs/photo                optional photo (multipart "file", images only)
 *   POST /api/stock-writeoffs                      { clientMutationId, branchId, productId, variantId?,
 *                                                    quantity, unit?, reasonCode, note?, photoFileId? }
 *   GET  /api/stock-writeoffs?branchId=&reason=&from=&to=&q=&limit=&format=csv&lang=
 *   GET  /api/stock-writeoffs/:id/photo            a short download link of the photo
 *
 * Record: a StockAdjustment row with direction REDUCE and source WRITE_OFF (same table as the old
 * manual adjustments, so history, movement link and value columns are shared). Stock moves through
 * lib/stockLedger.js as an ADJUSTMENT movement, valued at the location's average cost (else the
 * purchase price); the GL posts it as Dr Stock adjustments (5500) / Cr Inventory at that value
 * (lib/ledger/sources.js STOCK_MOVEMENT). Audit: STOCK_WRITE_OFF.
 * A double tap or a retry with the same clientMutationId saves one write-off (the second answer is
 * the first record, 200 with replayed: true).
 * Rights: module `stockWriteOff` (view = the list, create = write off). Staff tied to a location
 * write off only there. Value and unit cost only for Costs → view.
 */
const router = Router();
router.use(authMiddleware);
router.use(hideCostsUnlessAllowed);

export const WRITE_OFF_REASONS = {
  DAMAGED: ["تالف", "Damaged"],
  EXPIRED: ["منتهي الصلاحية", "Expired"],
  LOST: ["مفقود", "Lost"],
  THEFT: ["سرقة", "Theft"],
  IN_STORE_USE: ["استخدام داخلي / عينة", "Used in-store / sample"],
  OTHER: ["أخرى", "Other"],
};
const REASON_CODES = Object.keys(WRITE_OFF_REASONS);
const NOTE_MAX = 300;
const PHOTO_MAX_BYTES = 6 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PHOTO_MAX_BYTES, files: 1 } });

const INCLUDE = {
  product: { select: { name: true, nameEn: true, sellBy: true, sku: true, barcode: true } },
  variant: { select: { label: true, labelEn: true, barcode: true } },
  branch: { select: { name: true, nameEn: true } },
  user: { select: { name: true, nameEn: true, email: true } },
};

function rowOut(a) {
  const sellBy = a.product?.sellBy || "PIECE";
  const names = lineNames(a.product, a.variant);
  return {
    id: a.id,
    createdAt: a.createdAt,
    branchId: a.branchId,
    branchName: a.branch?.name || null,
    branchNameEn: a.branch?.nameEn || a.branch?.name || null,
    productId: a.productId,
    variantId: a.variantId,
    productName: names.ar,
    productNameEn: names.en,
    sku: a.product?.sku || null,
    sellBy,
    quantity: a.quantity,
    shown: shownQty(a.quantity, sellBy),
    before: a.before,
    after: a.after,
    beforeShown: shownQty(a.before, sellBy),
    afterShown: shownQty(a.after, sellBy),
    reasonCode: a.reasonCode,
    reasonAr: WRITE_OFF_REASONS[a.reasonCode]?.[0] || a.reasonCode,
    reasonEn: WRITE_OFF_REASONS[a.reasonCode]?.[1] || a.reasonCode,
    note: a.note,
    hasPhoto: Boolean(a.photoFileId),
    unitCost: fmt(a.unitCost),
    lineValue: fmt(a.value),
    stockMovementId: a.stockMovementId,
    userId: a.userId,
    userName: a.user?.name || a.user?.email || null,
    userNameEn: a.user?.nameEn || a.user?.name || a.user?.email || null,
  };
}

/** Staff tied to a location work only there; the top admin and staff without a location anywhere. */
function locationAllowed(req, branchId) {
  return req.user.role === "ADMIN" || !req.user.branchId || req.user.branchId === branchId;
}
const LOCATION_NOT_ALLOWED = () =>
  fail(403, "LOCATION_NOT_ALLOWED", "لا يمكنك شطب مخزون موقع آخر", "You can't write off the stock of another location");

async function activeBranch(req, raw) {
  const branchId = String(raw || "").trim();
  if (!branchId) throw fail(400, "BRANCH_REQUIRED", "اختر الموقع", "Choose the location");
  const branch = await prisma.branch.findFirst({
    where: { id: branchId, organizationId: req.user.organizationId },
    select: { id: true, name: true, nameEn: true, isActive: true },
  });
  if (!branch) throw fail(400, "BAD_BRANCH", "فرع غير صالح", "Invalid branch");
  if (!locationAllowed(req, branch.id)) throw LOCATION_NOT_ALLOWED();
  if (branch.isActive === false) throw fail(400, "BRANCH_INACTIVE", "هذا الموقع غير نشط", "This location is not active");
  return branch;
}

router.get("/reasons", requireModule("stockWriteOff", "view"), (_req, res) => {
  res.json(REASON_CODES.map((code) => ({ code, ar: WRITE_OFF_REASONS[code][0], en: WRITE_OFF_REASONS[code][1], noteRequired: code === "OTHER" })));
});

/** Items holding stock at one location (active products / variants only), for the dialog. */
router.get("/stock", requireModule("stockWriteOff", "create"), async (req, res) => {
  const branch = await activeBranch(req, req.query.branchId);
  const data = await stockReport(req.user.organizationId, { branchId: branch.id, q: req.query.q || "", withCosts: await canSeeCosts(req) });
  res.json({
    branchId: branch.id,
    rows: data.rows
      .filter((r) => r.onHand > 0 && r.isActive)
      .map((r) => ({
        key: r.key,
        productId: r.productId,
        variantId: r.variantId,
        name: r.name,
        nameEn: r.nameEn,
        variantLabel: r.variantLabel,
        variantLabelEn: r.variantLabelEn,
        sku: r.sku,
        barcode: r.barcode,
        sellBy: r.sellBy,
        onHand: r.onHand,
        shown: r.shown,
        unitName: r.unitName,
        unitNameEn: r.unitNameEn,
        avgCost: r.avgCost,
      })),
  });
});

/** Optional photo of what is written off: a real JPEG / PNG / WebP, at most 6 MB, metadata dropped. */
router.post(
  "/photo",
  requireModule("stockWriteOff", "create"),
  (req, res, next) => upload.single("file")(req, res, (e) => (e ? next(e.code === "LIMIT_FILE_SIZE" ? fail(413, "PHOTO_TOO_LARGE", "الصورة أكبر من 6 ميغابايت", "The photo must be 6 MB or smaller") : uploadError(e)) : next())),
  async (req, res) => {
    const buffer = req.file?.buffer;
    if (!buffer?.length) throw fail(400, "FILE_REQUIRED", "اختر ملفاً لرفعه", "Choose a file to upload");
    const kind = sniffFileType(buffer);
    if (!kind || !["image/jpeg", "image/png", "image/webp"].includes(kind.mime)) {
      throw fail(400, "PHOTO_TYPE_INVALID", "الصورة يجب أن تكون JPEG أو PNG أو WebP", "The photo must be a JPEG, PNG or WebP image");
    }
    const file = await saveBusinessFile({
      orgId: req.user.organizationId,
      userId: req.user.sub,
      purpose: "WRITE_OFF_PHOTO",
      buffer,
      originalName: req.file?.originalname || "write-off-photo",
    });
    res.status(201).json({ id: file.id, fileName: file.fileName, mime: file.mime, size: file.size });
  },
);

async function findReplay(orgId, clientMutationId) {
  const row = await prisma.stockAdjustment.findFirst({ where: { organizationId: orgId, clientMutationId }, include: INCLUDE });
  return row ? { ...rowOut(row), replayed: true, source: row.source } : null;
}

router.post("/", requireModule("stockWriteOff", "create"), async (req, res) => {
  const orgId = req.user.organizationId;
  const body = req.body || {};
  const clientMutationId = String(body.clientMutationId ?? "").trim().slice(0, 100);
  if (!clientMutationId) throw fail(400, "REQUEST_ID_REQUIRED", "معرّف الطلب مطلوب", "The request id is missing");
  // A double tap / retry: answer with the write-off already saved under this id.
  const earlier = await findReplay(orgId, clientMutationId);
  if (earlier) {
    if (earlier.source !== "WRITE_OFF") throw fail(409, "REQUEST_ID_USED", "معرّف الطلب مستخدم من قبل", "This request id was already used");
    return res.status(200).json(earlier);
  }

  const branch = await activeBranch(req, body.branchId || req.user.branchId);
  const reasonCode = String(body.reasonCode || "").trim().toUpperCase();
  if (!WRITE_OFF_REASONS[reasonCode]) {
    throw fail(400, "REASON_REQUIRED", "اختر سبب الشطب", "Choose the reason for the write-off", { field: "reason" });
  }
  const note = String(body.note ?? "").trim();
  if (note.length > NOTE_MAX) throw fail(400, "NOTE_TOO_LONG", "الملاحظة طويلة جداً (300 حرف كحد أقصى)", "The note is too long (at most 300 characters)", { field: "note" });
  if (reasonCode === "OTHER" && !note) {
    throw fail(400, "NOTE_REQUIRED", "اكتب السبب عند اختيار «أخرى»", "Describe the reason when you choose Other", { field: "note" });
  }

  const product = await prisma.product.findFirst({
    where: { id: String(body.productId || ""), organizationId: orgId },
    include: { variants: { select: { id: true, label: true, labelEn: true, cost: true, piecesPerCarton: true, isActive: true } } },
  });
  if (!product) throw fail(404, "PRODUCT_NOT_FOUND", "المنتج غير موجود", "Product not found", { field: "product" });
  if (product.takesStock === false) throw fail(400, "NO_STOCK_ITEM", "هذا المنتج لا يحمل مخزوناً", "This product does not keep stock", { field: "product" });
  const variantId = body.variantId ? String(body.variantId) : null;
  const variant = variantId ? product.variants.find((v) => v.id === variantId) : null;
  if (variantId && !variant) throw fail(404, "VARIANT_NOT_FOUND", "الحجم غير تابع للمنتج", "This variant is not on the product", { field: "product" });
  if (!variantId && product.variants.length) {
    throw fail(400, "VARIANT_REQUIRED", "اختر الحجم — مخزون هذا المنتج لكل حجم", "This product keeps stock per variant. Choose the variant.", { field: "product" });
  }
  if (product.isActive === false || variant?.isActive === false) {
    throw fail(400, "PRODUCT_INACTIVE", "المنتج غير نشط — لا يمكن شطبه", "This product is not active and can't be written off", { field: "product" });
  }
  const names = lineNames(product, variant);
  const unit = body.unit || (product.sellBy === "WEIGHT" ? "KG" : "PIECE");
  let baseQty;
  try {
    // Whole pieces / cartons, or kg with up to 3 decimals (stored as grams).
    ({ baseQty } = toBaseQuantity({ product, variant, unit, quantity: body.quantity, label: names.en }));
  } catch (e) {
    e.code = e.code || "QUANTITY_INVALID";
    e.extra = { ...(e.extra || {}), field: "quantity" };
    throw e;
  }

  let photoFileId = body.photoFileId ? String(body.photoFileId) : null;
  if (photoFileId) {
    const file = await prisma.businessFile.findFirst({
      where: { id: photoFileId, organizationId: orgId, purpose: "WRITE_OFF_PHOTO" },
      select: { id: true, uploadedByUserId: true, writeOffPhotoOf: { select: { id: true } } },
    });
    if (!file || file.writeOffPhotoOf || (file.uploadedByUserId && file.uploadedByUserId !== req.user.sub)) {
      throw fail(400, "PHOTO_NOT_FOUND", "الصورة غير موجودة — ارفعها مرة أخرى", "The photo was not found. Upload it again.", { field: "photo" });
    }
    photoFileId = file.id;
  }

  const reasonEn = WRITE_OFF_REASONS[reasonCode][1];
  const sellBy = product.sellBy;
  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      const row = await lockStockRow(tx, { productId: product.id, variantId, branchId: branch.id });
      const before = Number(row.quantity) || 0;
      if (baseQty > before) {
        throw fail(
          400,
          "NOT_ENOUGH_STOCK",
          `لا يمكن شطب أكثر من الموجود (${shownQty(before, sellBy)})`,
          `You can't write off more than is on hand (${shownQty(before, sellBy)})`,
          { onHand: before, onHandShown: shownQty(before, sellBy), field: "quantity" },
        );
      }
      // Valued at the location's average cost, else the purchase price (variant, else product).
      const ownCost = variant ? variant.cost ?? product.cost : product.cost;
      const unitCost = row.unitCost != null ? Number(row.unitCost) : ownCost ?? null;
      const moved = await moveStock(tx, {
        orgId,
        userId: req.user.sub,
        productId: product.id,
        variantId,
        branchId: branch.id,
        delta: -baseQty,
        reason: "ADJUSTMENT",
        note: `Write-off (${reasonEn})${note ? `: ${note}` : ""}`,
      });
      const value = unitCost != null ? lineAmount(unitCost, baseQty, sellBy) : null;
      const saved = await tx.stockAdjustment.create({
        data: {
          organizationId: orgId,
          branchId: branch.id,
          productId: product.id,
          variantId,
          direction: "REDUCE",
          source: "WRITE_OFF",
          quantity: baseQty,
          before: moved.before,
          after: moved.after,
          reasonCode,
          note: note || null,
          unitCost,
          value,
          stockMovementId: moved.movementId,
          userId: req.user.sub,
          clientMutationId,
          photoFileId,
        },
        include: INCLUDE,
      });
      await writeAudit(
        {
          userId: req.user.sub,
          action: "STOCK_WRITE_OFF",
          entityType: "StockAdjustment",
          entityId: saved.id,
          branchId: branch.id,
          summary: `Write off ${shownQty(baseQty, sellBy)}${sellBy === "WEIGHT" ? " kg" : ""} ${names.en} at ${branch.nameEn || branch.name}: ${shownQty(moved.before, sellBy)} -> ${shownQty(moved.after, sellBy)}. Reason: ${reasonEn}${note ? ` (${note})` : ""}`,
          meta: {
            productId: product.id,
            variantId,
            product: names.en,
            branchId: branch.id,
            location: branch.nameEn || branch.name,
            quantity: baseQty,
            shown: shownQty(baseQty, sellBy),
            before: moved.before,
            after: moved.after,
            reasonCode,
            reason: reasonEn,
            note: note || null,
            unitCost: unitCost != null ? fmt(unitCost) : null,
            value: value != null ? fmt(value) : null,
            stockMovementId: moved.movementId,
            photoFileId,
          },
        },
        tx,
      );
      return saved;
    });
  } catch (e) {
    if (isDeadlockError(e)) return res.status(409).json(BUSY_RETRY);
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      // The same request finished first in a parallel call: this one rolled back.
      const replay = await findReplay(orgId, clientMutationId);
      if (replay) return res.status(200).json(replay);
    }
    throw e;
  }
  res.status(201).json(rowOut(created));
});

function listWhere(req) {
  const q = req.query;
  const where = { organizationId: req.user.organizationId, source: "WRITE_OFF" };
  const branchId = q.branchId ? String(q.branchId) : null;
  if (branchId) {
    if (!locationAllowed(req, branchId)) throw LOCATION_NOT_ALLOWED();
    where.branchId = branchId;
  } else if (req.user.role !== "ADMIN" && req.user.branchId) {
    where.branchId = req.user.branchId;
  }
  const reason = String(q.reason || "").toUpperCase();
  if (reason && WRITE_OFF_REASONS[reason]) where.reasonCode = reason;
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const dayStart = (v) => {
    if (!v || !day.test(String(v))) return null;
    const [y, m, dd] = String(v).split("-").map(Number);
    const check = new Date(Date.UTC(y, m - 1, dd));
    if (check.getUTCMonth() !== m - 1 || check.getUTCDate() !== dd) return null;
    return qatarDayStart(String(v));
  };
  const from = dayStart(q.from);
  const toStart = dayStart(q.to);
  const to = toStart ? new Date(toStart.getTime() + 24 * 3600 * 1000) : null;
  if ((q.from && !from) || (q.to && !to)) throw fail(400, "BAD_DATE", "تاريخ غير صالح", "Invalid date");
  if (from || to) where.createdAt = { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) };
  const needle = optText(q.q, 80);
  if (needle) {
    where.OR = [
      { product: { name: { contains: needle, mode: "insensitive" } } },
      { product: { nameEn: { contains: needle, mode: "insensitive" } } },
      { product: { sku: { contains: needle, mode: "insensitive" } } },
      { product: { barcode: { contains: needle } } },
      { note: { contains: needle, mode: "insensitive" } },
    ];
  }
  return where;
}

const csvCell = (v) => {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

router.get("/", requireModule("stockWriteOff", "view"), async (req, res) => {
  const where = listWhere(req);
  const csv = req.query.format === "csv";
  const limit = csv ? 10000 : Math.min(500, Math.max(1, Number.parseInt(String(req.query.limit || "200"), 10) || 200));
  const rows = await prisma.stockAdjustment.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit, include: INCLUDE });
  const withCosts = await canSeeCosts(req);
  const totalValue = withCosts ? rows.reduce((s, r) => s + (r.value || 0), 0) : null;
  if (!csv) {
    return res.json({ rows: rows.map(rowOut), count: rows.length, ...(withCosts ? { costs: { totalValue: fmt(totalValue) } } : {}) });
  }
  const lang = String(req.query.lang || "en") === "ar" ? "ar" : "en";
  const ar = lang === "ar";
  const doha = (d) => new Date(new Date(d).getTime() + 3 * 3600000).toISOString().slice(0, 16).replace("T", " ");
  const head = ar
    ? ["التاريخ (الدوحة)", "الموقع", "المنتج", "الكمية", "الوحدة", "السبب", "ملاحظة", "المستخدم", ...(withCosts ? ["تكلفة الوحدة", "القيمة"] : [])]
    : ["Date (Doha)", "Location", "Product", "Quantity", "Unit", "Reason", "Note", "User", ...(withCosts ? ["Unit cost", "Value"] : [])];
  const lines = rows.map((r) => {
    const o = rowOut(r);
    return [
      doha(o.createdAt),
      ar ? o.branchName : o.branchNameEn,
      ar ? o.productName : o.productNameEn,
      o.shown,
      o.sellBy === "WEIGHT" ? (ar ? "كغ" : "kg") : ar ? "قطعة" : "pc",
      ar ? o.reasonAr : o.reasonEn,
      o.note || "",
      ar ? o.userName : o.userNameEn,
      ...(withCosts ? [r.unitCost == null ? "" : fmt(r.unitCost), r.value == null ? "" : fmt(r.value)] : []),
    ];
  });
  if (withCosts) lines.push([ar ? "الإجمالي" : "Total", "", "", "", "", "", "", "", "", fmt(totalValue)]);
  const body = "﻿" + [head, ...lines].map((l) => l.map(csvCell).join(",")).join("\r\n") + "\r\n";
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="stock-writeoffs-${lang}.csv"`);
  res.send(body);
});

/** A 5-minute link to the photo (the download checks Stock write-off → view again). */
router.get("/:id/photo", requireModule("stockWriteOff", "view"), async (req, res) => {
  const row = await prisma.stockAdjustment.findFirst({
    where: { id: String(req.params.id), organizationId: req.user.organizationId, source: "WRITE_OFF" },
    select: { id: true, branchId: true, photoFileId: true },
  });
  if (!row || !row.photoFileId) throw fail(404, "PHOTO_NOT_FOUND", "الصورة غير موجودة", "Photo not found");
  if (!locationAllowed(req, row.branchId)) throw LOCATION_NOT_ALLOWED();
  res.json(signedFileLink(row.photoFileId, req.user.sub));
});

export default router;
