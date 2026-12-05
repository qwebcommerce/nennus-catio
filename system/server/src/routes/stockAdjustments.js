import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { findBranchInOrg } from "../lib/orgScope.js";
import { authMiddleware, requireModule } from "../middleware/auth.js";
import { lineNames } from "../lib/stockUnits.js";
import { fmt } from "../lib/money.js";
import { refuseManualStock } from "../lib/manualStock.js";
import { hideCostsUnlessAllowed } from "../lib/productCosts.js";
import { BUSY_RETRY, isDeadlockError } from "../lib/dbErrors.js";

/**
 * fix-inv: "Stock count & adjustment" → Adjustment (docs/testing/units-images-stock-adjust.md).
 *
 *   GET  /api/stock-adjustments?branchId=&limit=   history at a location, newest first
 *   POST /api/stock-adjustments                    fix-ops: refused, 403 MANUAL_STOCK_DISABLED (stock is
 *                                                  changed only by purchases, transfers, damage, sales,
 *                                                  returns). Past adjustments stay listed by the GET.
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
  // fix-wo: write-off reasons (routes/stockWriteOffs.js; write-offs share this table, source WRITE_OFF)
  THEFT: ["سرقة", "Theft"],
  IN_STORE_USE: ["استخدام داخلي / عينة", "Used in-store / sample"],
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
    source: a.source || "ADJUSTMENT",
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

// fix-ops: manual adjustments are switched off (lib/manualStock.js). The history above stays.
router.post("/", requireModule("warehouses", "edit"), (_req, res) => refuseManualStock(res));

export default router;
