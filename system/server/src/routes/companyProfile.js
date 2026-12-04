/**
 * fix-co: company profile printed on every receipt and document (docs/testing/company-profile-receipts.md).
 *
 *   GET    /api/company-profile        any signed-in staff (every till prints it); + canEdit
 *   PATCH  /api/company-profile        Settings → edit; body: fields + version (NFR-13)
 *   POST   /api/company-profile/logo   Settings → edit; multipart "file" (PNG/JPG/SVG/WebP ≤ 2 MB) + version
 *   DELETE /api/company-profile/logo   Settings → edit; version (body or If-Match) — back to the brand logo
 *
 * Every change is audited (COMPANY_PROFILE_UPDATE, COMPANY_LOGO_UPLOAD, COMPANY_LOGO_REMOVE).
 */
import { Router } from "express";
import multer from "multer";
import { prisma } from "../lib/prisma.js";
import { authMiddleware, hasModule, requireModule } from "../middleware/auth.js";
import { writeAudit } from "../lib/auditLog.js";
import { requireVersion, staleEditError, versionedUpdate } from "../lib/recordVersion.js";
import { fail } from "../lib/bizError.js";
import {
  LOGO_MAX_BYTES,
  companyProfileView,
  deleteLogoFile,
  ensureCompanyProfile,
  normalizeLogo,
  profileData,
  saveLogoFile,
} from "../lib/companyProfile.js";

const router = Router();
router.use(authMiddleware);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: LOGO_MAX_BYTES, files: 1 } });
function logoUpload(req, res, next) {
  upload.single("file")(req, res, (e) => {
    if (!e) return next();
    if (e.code === "LIMIT_FILE_SIZE") return next(fail(413, "LOGO_TOO_LARGE", "الشعار أكبر من 2 ميغابايت", "The logo is larger than 2 MB"));
    return next(fail(400, "FILE_UPLOAD_INVALID", "تعذّر قراءة الملف المرفوع", "The uploaded file could not be read"));
  });
}

async function view(req) {
  const out = await companyProfileView(req.user.organizationId);
  out.canEdit = await hasModule(req, "settings", "edit");
  return out;
}

/** The organisation's profile row (created with the defaults when missing). */
async function profileRow(db, orgId) {
  await ensureCompanyProfile(db, orgId);
  return db.companyProfile.findUnique({
    where: { organizationId: orgId },
    include: { logoFile: { select: { id: true, fileName: true, storagePath: true } } },
  });
}

router.get("/", async (req, res) => {
  res.json(await view(req));
});

router.patch("/", requireModule("settings", "edit"), async (req, res) => {
  const version = requireVersion(req);
  const data = profileData(req.body || {});
  const keys = Object.keys(data);
  if (!keys.length) throw fail(400, "NOTHING_TO_UPDATE", "لا توجد إعدادات للتحديث", "No settings to update");
  const orgId = req.user.organizationId;
  await prisma.$transaction(async (tx) => {
    const row = await profileRow(tx, orgId);
    const before = Object.fromEntries(keys.map((k) => [k, row[k]]));
    const changed = keys.filter((k) => (row[k] || null) !== data[k]);
    await versionedUpdate(tx, "companyProfile", { id: row.id, version, data, where: { organizationId: orgId } });
    await writeAudit(
      {
        userId: req.user.sub,
        action: "COMPANY_PROFILE_UPDATE",
        entityType: "CompanyProfile",
        entityId: row.id,
        summary: changed.length ? `Company profile updated: ${changed.join(", ")}` : "Company profile saved (no change)",
        meta: { before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, data[k]])) },
      },
      tx
    );
  });
  res.json(await view(req));
});

router.post("/logo", requireModule("settings", "edit"), logoUpload, async (req, res) => {
  const version = requireVersion(req);
  const orgId = req.user.organizationId;
  if (!req.file?.buffer?.length) throw fail(400, "FILE_REQUIRED", "اختر ملفاً لرفعه", "Choose a file to upload");
  const logo = await normalizeLogo(req.file.buffer);
  // Early stale check before anything is stored.
  const current = await profileRow(prisma, orgId);
  if (current.version !== version) throw staleEditError(current.version);
  const file = await saveLogoFile({ orgId, userId: req.user.sub, buffer: logo.buffer, originalName: req.file.originalname });
  let old = null;
  try {
    await prisma.$transaction(async (tx) => {
      const row = await profileRow(tx, orgId);
      old = row.logoFile;
      await versionedUpdate(tx, "companyProfile", { id: row.id, version, data: { logoFileId: file.id }, where: { organizationId: orgId } });
      await writeAudit(
        {
          userId: req.user.sub,
          action: "COMPANY_LOGO_UPLOAD",
          entityType: "CompanyProfile",
          entityId: row.id,
          summary: old ? `Company logo replaced (${file.fileName})` : `Company logo uploaded (${file.fileName})`,
          meta: { fileId: file.id, fileName: file.fileName, size: file.size, width: logo.width, height: logo.height, replaced: old?.id || null },
        },
        tx
      );
    });
  } catch (e) {
    await deleteLogoFile(prisma, file);
    throw e;
  }
  if (old) await deleteLogoFile(prisma, old);
  res.status(201).json(await view(req));
});

router.delete("/logo", requireModule("settings", "edit"), async (req, res) => {
  const version = requireVersion(req);
  const orgId = req.user.organizationId;
  let old = null;
  await prisma.$transaction(async (tx) => {
    const row = await profileRow(tx, orgId);
    if (!row.logoFileId) throw fail(400, "LOGO_NONE", "لا يوجد شعار مرفوع لحذفه", "There is no uploaded logo to remove");
    old = row.logoFile;
    await versionedUpdate(tx, "companyProfile", { id: row.id, version, data: { logoFileId: null }, where: { organizationId: orgId } });
    await writeAudit(
      {
        userId: req.user.sub,
        action: "COMPANY_LOGO_REMOVE",
        entityType: "CompanyProfile",
        entityId: row.id,
        summary: `Company logo removed (${old?.fileName || ""}); the brand logo is printed again`,
        meta: { fileId: old?.id || null, fileName: old?.fileName || null },
      },
      tx
    );
  });
  if (old) await deleteLogoFile(prisma, old);
  res.json(await view(req));
});

export default router;
