import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { findBranchInOrg } from "../lib/orgScope.js";
import { authMiddleware, requireModule } from "../middleware/auth.js";
import { canSeeCosts, hideCostsUnlessAllowed } from "../lib/productCosts.js";
import { stockMovements, stockReport } from "../lib/stockReport.js";

/**
 * fix-ops: "Stock report" — read-only (docs/testing/stock-report-toasts.md).
 *
 *   GET /api/stock-report?branchId=&q=&categoryId=&lowOnly=1&includeInactive=1
 *       one row per product / variant at a location (or summed over every active location when
 *       branchId is empty): on hand, unit, low-stock level and flag; average cost and stock value
 *       only for staff with Costs → view.
 *   GET /api/stock-report/movements?productId=&variantId=&branchId=&limit=
 *       the latest ledger movements of one item (read-only).
 *
 * Same right as the page (permission key `stockCount` = Warehouses → edit). Nothing here changes stock.
 * Export: GET /api/exports/stockreport (routes/exports.js, Warehouses → export).
 */
const router = Router();
router.use(authMiddleware);
router.use(hideCostsUnlessAllowed);
router.use(requireModule("warehouses", "edit"));

const badBranch = (res) => res.status(400).json({ error: "فرع غير صالح", errorAr: "فرع غير صالح", errorEn: "Invalid branch" });

router.get("/", async (req, res) => {
  const orgId = req.user.organizationId;
  const branchId = req.query.branchId ? String(req.query.branchId) : null;
  if (branchId && !(await findBranchInOrg(prisma, orgId, branchId))) return badBranch(res);
  res.json(
    await stockReport(orgId, {
      branchId,
      q: req.query.q || "",
      categoryId: req.query.categoryId || "",
      lowOnly: req.query.lowOnly === "1" || req.query.lowOnly === "true",
      includeInactive: req.query.includeInactive === "1",
      withCosts: await canSeeCosts(req),
    }),
  );
});

router.get("/movements", async (req, res) => {
  const orgId = req.user.organizationId;
  const productId = String(req.query.productId || "");
  const product = productId ? await prisma.product.findFirst({ where: { id: productId, organizationId: orgId }, select: { id: true } }) : null;
  if (!product) return res.status(404).json({ error: "المنتج غير موجود", errorAr: "المنتج غير موجود", errorEn: "Product not found" });
  const branchId = req.query.branchId ? String(req.query.branchId) : null;
  if (branchId && !(await findBranchInOrg(prisma, orgId, branchId))) return badBranch(res);
  res.json(
    await stockMovements(orgId, {
      productId,
      variantId: req.query.variantId ? String(req.query.variantId) : null,
      branchId,
      limit: req.query.limit,
    }),
  );
});

export default router;
