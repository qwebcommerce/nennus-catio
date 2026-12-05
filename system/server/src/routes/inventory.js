import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { findBranchInOrg } from "../lib/orgScope.js";
import { authMiddleware, requireModule } from "../middleware/auth.js";
import { writeAudit } from "../lib/auditLog.js";
import { executeInventoryTransfer } from "../lib/inventoryTransfer.js";
import { lockStockRow } from "../lib/stockLedger.js";
import { refuseManualStock } from "../lib/manualStock.js";
import { toApi } from "../lib/moneyFields.js";
import { listLowStock } from "../lib/lowStock.js";
import { BUSY_RETRY, isDeadlockError } from "../lib/dbErrors.js";
import { hideCostsUnlessAllowed } from "../lib/productCosts.js";

const router = Router();
router.use(authMiddleware);
// fix-pp: no purchase prices / unit costs / margins for staff without Costs → view.
router.use(hideCostsUnlessAllowed);
router.use(requireModule("warehouses", "view"));

router.get("/low-stock", async (req, res) => {
  const branchId = req.query.branchId || req.user.branchId;
  res.json(await listLowStock(prisma, req.user.organizationId, branchId || null));
});

// fix-ops: the stock count no longer changes stock ("Stock report" is read-only). Counted
// differences used to be written here as ADJUSTMENT movements; past counts stay in the history.
router.post("/reconcile", requireModule("warehouses", "edit"), (_req, res) => refuseManualStock(res));

/**
 * One-step transfer with a transfer record (lib/inventoryTransfer.js). Body: { fromBranchId, toBranchId,
 * items: [{ productId, variantId?, unit?: PIECE|CARTON|KG, quantity }], transferredByUserId?,
 * authorisedByUserId?, vehicleId? (omit for the van's vehicle, null for none), note? }
 */
router.post("/transfer", requireModule("warehouses", "edit"), async (req, res) => {
  const { fromBranchId, toBranchId, items, transferredByUserId, authorisedByUserId, vehicleId, note } = req.body || {};
  const from = String(fromBranchId || "");
  const to = String(toBranchId || "");
  if (req.user.role !== "ADMIN" && req.user.branchId && req.user.branchId !== from) {
    return res.status(403).json({ error: "لا يمكن التحويل من فرع آخر" });
  }
  const orgId = req.user.organizationId;
  const bFrom = await findBranchInOrg(prisma, orgId, from);
  const bTo = await findBranchInOrg(prisma, orgId, to);
  if (!bFrom || !bTo) return res.status(400).json({ error: "فرع غير صالح" });

  try {
    const result = await executeInventoryTransfer({
      orgId,
      userId: req.user.sub,
      fromBranchId: from,
      toBranchId: to,
      items: Array.isArray(items) ? items : [],
      transferredByUserId,
      authorisedByUserId,
      vehicleId: Object.prototype.hasOwnProperty.call(req.body || {}, "vehicleId") ? vehicleId || null : undefined,
      note,
    });
    res.json(result);
  } catch (e) {
    if (isDeadlockError(e)) return res.status(409).json(BUSY_RETRY);
    if (!e?.status && !e?.errorAr) throw e;
    const status = e?.status || 400;
    const msg = e?.errorAr || (e instanceof Error ? e.message : "فشل التحويل");
    res.status(status).json({
      error: msg,
      errorAr: e?.errorAr || msg,
      errorEn: e?.errorEn || msg,
    });
  }
});

/**
 * Low-stock level (FR-92) for one balance. Body: { minStockLevel?, variantId? }.
 * fix-ops: a stock change (quantity / delta) is refused with 403 MANUAL_STOCK_DISABLED: quantities
 * change only through purchases, transfers, damaged stock, sales and returns (lib/manualStock.js).
 */
async function adjustBalance(req, res, { productId, variantId, branchId }) {
  const { quantity, delta, minStockLevel } = req.body || {};
  const orgId = req.user.organizationId;
  const br = await findBranchInOrg(prisma, orgId, branchId);
  if (!br) return res.status(404).json({ error: "غير موجود" });
  const pr = await prisma.product.findFirst({
    where: { id: productId, organizationId: orgId },
    include: { variants: { select: { id: true } } },
  });
  if (!pr) return res.status(404).json({ error: "غير موجود" });
  if (variantId && !pr.variants.some((v) => v.id === variantId)) {
    return res.status(404).json({ error: "غير موجود" });
  }

  let level = null;
  if (minStockLevel != null && minStockLevel !== "") {
    level = Number(minStockLevel);
    if (!Number.isInteger(level) || level < 0) {
      return res.status(400).json({
        error: "حد المخزون المنخفض يجب أن يكون عدداً صحيحاً",
        errorAr: "حد المخزون المنخفض يجب أن يكون عدداً صحيحاً",
        errorEn: "The low-stock level must be a whole number of zero or more",
      });
    }
  }
  const wantsQty = quantity != null && quantity !== "";
  const wantsDelta = delta != null && delta !== "" && Number(delta) !== 0;
  if (wantsQty || wantsDelta) return refuseManualStock(res);

  try {
    const result = await prisma.$transaction(async (tx) => {
      await lockStockRow(tx, { productId, variantId, branchId });
      if (level != null) {
        if (variantId) {
          await tx.variantStock.update({
            where: { variantId_branchId: { variantId, branchId } },
            data: { minStockLevel: level },
          });
        } else {
          await tx.inventory.update({
            where: { productId_branchId: { productId, branchId } },
            data: { minStockLevel: level },
          });
        }
      }
      const row = variantId
        ? await tx.variantStock.findUnique({
            where: { variantId_branchId: { variantId, branchId } },
            include: { branch: true, variant: true },
          })
        : await tx.inventory.findUnique({
            where: { productId_branchId: { productId, branchId } },
            include: { product: true, branch: true },
          });
      return { row };
    });
    if (level != null) {
      await writeAudit({
        userId: req.user.sub,
        action: "LOW_STOCK_LEVEL",
        entityType: variantId ? "VariantStock" : "Inventory",
        entityId: result.row.id,
        branchId,
        summary: `Low-stock level ${level}`,
        meta: { productId, variantId, minStockLevel: level },
      });
    }
    res.json({ ...toApi(variantId ? "VariantStock" : "Inventory", result.row), adjustment: null });
  } catch (e) {
    res.status(e?.status || 400).json({
      error: e instanceof Error ? e.message : "فشل التعديل",
      ...(e?.errorEn ? { errorAr: e.errorAr, errorEn: e.errorEn } : {}),
      ...(typeof e?.code === "string" && !e.code.startsWith("P") ? { code: e.code } : {}),
    });
  }
}

router.patch("/variants/:variantId/:branchId", requireModule("warehouses", "edit"), async (req, res) => {
  const variant = await prisma.productVariant.findFirst({
    where: { id: req.params.variantId, organizationId: req.user.organizationId },
    select: { id: true, productId: true },
  });
  if (!variant) return res.status(404).json({ error: "غير موجود" });
  return adjustBalance(req, res, { productId: variant.productId, variantId: variant.id, branchId: req.params.branchId });
});

router.patch("/:productId/:branchId", requireModule("warehouses", "edit"), async (req, res) => {
  const variantId = req.body?.variantId ? String(req.body.variantId) : null;
  return adjustBalance(req, res, { productId: req.params.productId, variantId, branchId: req.params.branchId });
});

export default router;
