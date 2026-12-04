import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { findBranchInOrg } from "../lib/orgScope.js";
import { authMiddleware, requireModule } from "../middleware/auth.js";
import { writeAudit } from "../lib/auditLog.js";
import { lockStockRow, moveStock } from "../lib/stockLedger.js";
import { toBaseQuantity, lineNames } from "../lib/stockUnits.js";
import { fmt, lineAmount } from "../lib/money.js";
import { hideCostsUnlessAllowed } from "../lib/productCosts.js";
import { BUSY_RETRY, isDeadlockError } from "../lib/dbErrors.js";

/**
 * fix-inv: "Stock count & adjustment" → Adjustment (docs/testing/units-images-stock-adjust.md).
 *
 *   GET  /api/stock-adjustments?branchId=&limit=   history at a location, newest first
 *   POST /api/stock-adjustments                    { branchId, productId, variantId?, direction: ADD|REDUCE,
 *                                                    quantity, unit?: PIECE|CARTON|KG, reasonCode, note? }
 *
 * Stock moves only through lib/stockLedger.js as an ADJUSTMENT movement (posted to the ledger like a
 * count difference: Inventory against Stock adjustments). An Add comes in at the location's current
 * average cost (else the purchase price), so the average does not move. A Reduce never takes stock
 * below zero. Every adjustment writes a StockAdjustment row and a STOCK_ADJUST audit entry.
 * Same rights as the stock count: Warehouses → view to see, Warehouses → edit to adjust.
 */
const router = Router();
router.use(authMiddleware);
// Staff without Costs → view never see unit costs or values.
router.use(hideCostsUnlessAllowed);
router.use(requireModule("warehouses", "view"));

export const ADJUST_REASONS = {
  DAMAGED: ["تالف", "Damaged"],
  EXPIRED: ["منتهي الصلاحية", "Expired"],
  LOST: ["مفقود / سرقة", "Lost / theft"],
  FOUND: ["عُثر عليه", "Found"],
  GIFT: ["هدية / عينة", "Gift / sample"],
  CORRECTION: ["تصحيح", "Correction"],
  OTHER: ["أخرى", "Other"],
};

function bad(errorAr, errorEn, code, status = 400, extra = {}) {
  const err = new Error(errorAr);
  err.status = status;
  err.errorAr = errorAr;
  err.errorEn = errorEn;
  err.code = code;
  err.extra = extra;
  return err;
}

function send(res, e) {
  if (isDeadlockError(e)) return res.status(409).json(BUSY_RETRY);
  if (!e?.status) throw e;
  return res.status(e.status).json({
    error: e.errorAr || e.message,
    errorAr: e.errorAr || e.message,
    errorEn: e.errorEn || e.message,
    ...(e.code && !String(e.code).startsWith("P") ? { code: e.code } : {}),
    ...(e.extra || {}),
  });
}

/** Stock units → what people read: "1.250 kg" or "12". */
const shownQty = (qty, sellBy) => (sellBy === "WEIGHT" ? `${(Number(qty) / 1000).toFixed(3)} kg` : String(qty));

function rowOut(a) {
  const sellBy = a.product?.sellBy || "PIECE";
  const names = lineNames(a.product, a.variant);
  return {
    id: a.id,
    createdAt: a.createdAt,
    branchId: a.branchId,
    branchName: a.branch?.name || null,
    branchNameEn: a.branch?.nameEn || null,
    productId: a.productId,
    variantId: a.variantId,
    productName: names.ar,
    productNameEn: names.en,
    sellBy,
    direction: a.direction,
    quantity: a.quantity,
    before: a.before,
    after: a.after,
    reasonCode: a.reasonCode,
    reasonAr: ADJUST_REASONS[a.reasonCode]?.[0] || a.reasonCode,
    reasonEn: ADJUST_REASONS[a.reasonCode]?.[1] || a.reasonCode,
    note: a.note,
    unitCost: fmt(a.unitCost),
    lineValue: fmt(a.value),
    stockMovementId: a.stockMovementId,
    userId: a.userId,
    userName: a.user?.name || a.user?.email || null,
  };
}

const INCLUDE = {
  product: { select: { name: true, nameEn: true, sellBy: true } },
  variant: { select: { label: true, labelEn: true } },
  branch: { select: { name: true, nameEn: true } },
  user: { select: { name: true, email: true } },
};

router.get("/", async (req, res) => {
  try {
    const orgId = req.user.organizationId;
    const branchId = req.query.branchId ? String(req.query.branchId) : null;
    if (branchId && !(await findBranchInOrg(prisma, orgId, branchId))) {
      throw bad("فرع غير صالح", "Invalid branch", "BAD_BRANCH");
    }
    const limit = Math.min(200, Math.max(1, Number.parseInt(String(req.query.limit || "50"), 10) || 50));
    const rows = await prisma.stockAdjustment.findMany({
      where: {
        organizationId: orgId,
        ...(branchId ? { branchId } : {}),
        ...(req.query.productId ? { productId: String(req.query.productId) } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
      include: INCLUDE,
    });
    res.json(rows.map(rowOut));
  } catch (e) {
    return send(res, e);
  }
});

router.post("/", requireModule("warehouses", "edit"), async (req, res) => {
  try {
    const orgId = req.user.organizationId;
    const body = req.body || {};
    const branchId = String(body.branchId || req.user.branchId || "");
    if (!branchId) throw bad("يجب اختيار الفرع", "Choose the till location", "BRANCH_REQUIRED");
    // Same rule as the stock count: staff tied to a location adjust only that location.
    if (req.user.role !== "ADMIN" && req.user.branchId && req.user.branchId !== branchId) {
      throw bad("لا يمكن تعديل مخزون فرع آخر", "You can't adjust the stock of another location", "OTHER_BRANCH", 403);
    }
    const branch = await prisma.branch.findFirst({ where: { id: branchId, organizationId: orgId }, select: { id: true, name: true, nameEn: true } });
    if (!branch) throw bad("فرع غير صالح", "Invalid branch", "BAD_BRANCH");

    const direction = String(body.direction || "").toUpperCase();
    if (direction !== "ADD" && direction !== "REDUCE") {
      throw bad("اختر إضافة أو إنقاص", "Choose Add or Reduce", "DIRECTION_REQUIRED");
    }
    const reasonCode = String(body.reasonCode || "").toUpperCase();
    if (!ADJUST_REASONS[reasonCode]) throw bad("اختر سبب التعديل", "Choose the reason for the adjustment", "REASON_REQUIRED");
    const note = String(body.note ?? "").trim();
    if (note.length > 300) throw bad("الملاحظة طويلة جداً (300 حرف كحد أقصى)", "The note is too long (at most 300 characters)", "NOTE_TOO_LONG");
    if (reasonCode === "OTHER" && !note) throw bad("اكتب السبب عند اختيار «أخرى»", "Describe the reason when you choose Other", "NOTE_REQUIRED");

    const product = await prisma.product.findFirst({
      where: { id: String(body.productId || ""), organizationId: orgId },
      include: { variants: { select: { id: true, label: true, labelEn: true, cost: true, piecesPerCarton: true } } },
    });
    if (!product) throw bad("المنتج غير موجود", "Product not found", "PRODUCT_NOT_FOUND", 404);
    const variantId = body.variantId ? String(body.variantId) : null;
    const variant = variantId ? product.variants.find((v) => v.id === variantId) : null;
    if (variantId && !variant) throw bad("الحجم غير تابع للمنتج", "This variant is not on the product", "VARIANT_NOT_FOUND", 404);
    if (!variantId && product.variants.length) {
      throw bad("اختر الحجم — مخزون هذا المنتج لكل حجم", "This product keeps stock per variant. Choose the variant.", "VARIANT_REQUIRED");
    }
    const unit = body.unit || (product.sellBy === "WEIGHT" ? "KG" : "PIECE");
    // Decimals follow the unit's kind: whole pieces / cartons, or kg with up to 3 decimals (grams).
    const { baseQty } = toBaseQuantity({ product, variant, unit, quantity: body.quantity, label: lineNames(product, variant).en });
    const names = lineNames(product, variant);
    const reasonEn = ADJUST_REASONS[reasonCode][1];

    const adj = await prisma.$transaction(async (tx) => {
      const row = await lockStockRow(tx, { productId: product.id, variantId, branchId });
      const before = Number(row.quantity) || 0;
      if (direction === "REDUCE" && baseQty > before) {
        throw bad(
          `لا يمكن الإنقاص أكثر من الموجود (${shownQty(before, product.sellBy)})`,
          `You can't reduce more than is on hand (${shownQty(before, product.sellBy)})`,
          "NOT_ENOUGH_STOCK",
          400,
          { onHand: before },
        );
      }
      // An Add comes in at the current average cost (else the purchase price): the average stays.
      const ownCost = variant ? variant.cost ?? product.cost : product.cost;
      const unitCost = row.unitCost != null ? Number(row.unitCost) : ownCost ?? null;
      const moved = await moveStock(tx, {
        orgId,
        userId: req.user.sub,
        productId: product.id,
        variantId,
        branchId,
        delta: direction === "ADD" ? baseQty : -baseQty,
        reason: "ADJUSTMENT",
        note: `Adjustment (${reasonEn})${note ? `: ${note}` : ""}`,
        receiptUnitCost: direction === "ADD" && unitCost != null ? unitCost : null,
      });
      const created = await tx.stockAdjustment.create({
        data: {
          organizationId: orgId,
          branchId,
          productId: product.id,
          variantId,
          direction,
          quantity: baseQty,
          before: moved.before,
          after: moved.after,
          reasonCode,
          note: note || null,
          unitCost,
          value: unitCost != null ? lineAmount(unitCost, baseQty, product.sellBy) : null,
          stockMovementId: moved.movementId,
          userId: req.user.sub,
        },
        include: INCLUDE,
      });
      await writeAudit({
        userId: req.user.sub,
        action: "STOCK_ADJUST",
        entityType: "StockAdjustment",
        entityId: created.id,
        branchId,
        summary: `${direction === "ADD" ? "Add" : "Reduce"} ${shownQty(baseQty, product.sellBy)} ${names.en} at ${branch.nameEn || branch.name}: ${shownQty(moved.before, product.sellBy)} -> ${shownQty(moved.after, product.sellBy)}. Reason: ${reasonEn}${note ? ` (${note})` : ""}`,
        meta: {
          productId: product.id,
          variantId,
          product: names.en,
          branchId,
          direction,
          quantity: baseQty,
          before: moved.before,
          after: moved.after,
          reasonCode,
          reason: reasonEn,
          note: note || null,
          stockMovementId: moved.movementId,
        },
      }, tx);
      return created;
    });
    res.status(201).json(rowOut(adj));
  } catch (e) {
    return send(res, e);
  }
});

export default router;
