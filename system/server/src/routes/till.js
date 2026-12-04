import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { authMiddleware, requireModule } from "../middleware/auth.js";
import { writeAudit } from "../lib/auditLog.js";

/**
 * fix-hw: till hardware actions (docs/shop-hardware-setup.md).
 *
 * POST /api/till/drawer-open  { branchId, reason }  — "Open drawer (no sale)".
 *   The browser cannot pulse the cash drawer itself: the till prints a small "no sale" slip and the
 *   receipt printer's Windows driver ("open cash drawer when printing") kicks the drawer. This call
 *   records who opened it, where, when and why (audit action TILL_DRAWER_OPEN) and returns the
 *   slip's data. Same right as selling at the till (pos → create).
 */
const router = Router();
router.use(authMiddleware);

const REASON_REQUIRED = {
  error: "اكتب سبب فتح الدرج",
  errorAr: "اكتب سبب فتح الدرج",
  errorEn: "Enter the reason for opening the drawer",
  code: "REASON_REQUIRED",
};
const LOCATION_REQUIRED = {
  error: "اختر موقع البيع",
  errorAr: "اختر موقع البيع",
  errorEn: "Choose the till location",
  code: "LOCATION_REQUIRED",
};
const LOCATION_DENIED = {
  error: "لا يمكنك فتح درج موقع آخر",
  errorAr: "لا يمكنك فتح درج موقع آخر",
  errorEn: "You cannot open the drawer of another location",
  code: "LOCATION_DENIED",
};

router.post("/drawer-open", requireModule("pos", "create"), async (req, res) => {
  const reason = String(req.body?.reason ?? "").trim().slice(0, 300);
  if (reason.length < 3) return res.status(400).json(REASON_REQUIRED);
  const bid = String(req.body?.branchId || req.user.branchId || "");
  if (!bid) return res.status(400).json(LOCATION_REQUIRED);
  if (req.user.role !== "ADMIN" && req.user.branchId && req.user.branchId !== bid) {
    return res.status(403).json(LOCATION_DENIED);
  }
  const branch = await prisma.branch.findFirst({
    where: { id: bid, organizationId: req.user.organizationId },
    select: { id: true, name: true, nameEn: true },
  });
  if (!branch) return res.status(404).json(LOCATION_REQUIRED);
  const user = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { id: true, name: true, nameEn: true } });
  const at = new Date();
  const row = await writeAudit({
    userId: req.user.sub,
    action: "TILL_DRAWER_OPEN",
    entityType: "Branch",
    entityId: branch.id,
    branchId: branch.id,
    summary: `Drawer opened (no sale): ${reason}`,
    meta: { reason, at: at.toISOString(), branchName: branch.name },
  });
  res.status(201).json({
    id: row.id,
    at: at.toISOString(),
    reason,
    branch,
    user: user || { id: req.user.sub, name: "", nameEn: "" },
  });
});

export default router;
