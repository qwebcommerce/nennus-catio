/**
 * fix-rcp: receipt content (docs/testing/receipt-settings.md).
 *
 *   GET   /api/receipt-settings   any signed-in staff (every till prints with it); + canEdit
 *   PATCH /api/receipt-settings   Settings → edit; body: fields + version (NFR-13: 428 / 409)
 *
 * Every save is audited (RECEIPT_SETTINGS_UPDATE) with the fields before / after.
 */
import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { authMiddleware, hasModule, requireModule } from "../middleware/auth.js";
import { writeAudit } from "../lib/auditLog.js";
import { requireVersion, versionedUpdate } from "../lib/recordVersion.js";
import { fail } from "../lib/bizError.js";
import { changedReceiptFields, receiptSettingsData, receiptSettingsRow, receiptSettingsView } from "../lib/receiptSettings.js";

const router = Router();
router.use(authMiddleware);

async function view(req) {
  const out = await receiptSettingsView(req.user.organizationId);
  out.canEdit = await hasModule(req, "settings", "edit");
  return out;
}

router.get("/", async (req, res) => {
  res.json(await view(req));
});

router.patch("/", requireModule("settings", "edit"), async (req, res) => {
  const version = requireVersion(req);
  const data = receiptSettingsData(req.body || {});
  const keys = Object.keys(data);
  if (!keys.length) throw fail(400, "NOTHING_TO_UPDATE", "لا توجد إعدادات للتحديث", "No settings to update");
  const orgId = req.user.organizationId;
  await prisma.$transaction(async (tx) => {
    const row = await receiptSettingsRow(tx, orgId);
    const changed = changedReceiptFields(row, data);
    await versionedUpdate(tx, "receiptSettings", { id: row.id, version, data, where: { organizationId: orgId } });
    await writeAudit(
      {
        userId: req.user.sub,
        action: "RECEIPT_SETTINGS_UPDATE",
        entityType: "ReceiptSettings",
        entityId: row.id,
        summary: changed.length ? `Receipt content updated: ${changed.join(", ")}` : "Receipt content saved (no change)",
        meta: {
          before: Object.fromEntries(changed.map((k) => [k, row[k] ?? null])),
          after: Object.fromEntries(changed.map((k) => [k, data[k]])),
        },
      },
      tx
    );
  });
  res.json(await view(req));
});

export default router;
