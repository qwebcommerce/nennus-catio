import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { authMiddleware, requireModule } from "../middleware/auth.js";
import { assertVersion, requireVersion, versionedUpdate } from "../lib/recordVersion.js";
import { writeAudit } from "../lib/auditLog.js";

function duplicateName(res) {
  return res.status(409).json({
    error: "يوجد نوع حيوان بهذا الاسم بالفعل",
    errorAr: "يوجد نوع حيوان بهذا الاسم بالفعل",
    errorEn: "A pet type with this name already exists",
    code: "DUPLICATE_NAME",
  });
}

/** Another pet type of the organisation with the same Arabic or English name (case-insensitive). */
function findDuplicate(orgId, name, nameEn, exceptId) {
  const or = [];
  if (name) or.push({ name: { equals: name, mode: "insensitive" } });
  if (nameEn) or.push({ nameEn: { equals: nameEn, mode: "insensitive" } });
  if (!or.length) return null;
  return prisma.catalogPetType.findFirst({
    where: { organizationId: orgId, OR: or, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
}

const router = Router();
router.use(authMiddleware);
router.use(requireModule("products", "view"));

router.get("/", async (req, res) => {
  const rows = await prisma.catalogPetType.findMany({
    where: { organizationId: req.user.organizationId },
    orderBy: { name: "asc" },
  });
  res.json(rows);
});

router.post("/", requireModule("products", "create"), async (req, res) => {
  const name = String(req.body?.name || "").trim();
  const nameEn = String(req.body?.nameEn || "").trim();
  if (!name || !nameEn) return res.status(400).json({ error: "Arabic and English names are required" });
  if (await findDuplicate(req.user.organizationId, name, nameEn)) return duplicateName(res);
  const row = await prisma.catalogPetType.create({
    data: {
      organizationId: req.user.organizationId,
      name,
      nameEn,
      isActive: req.body?.isActive !== false,
    },
  });
  await writeAudit({ userId: req.user.sub, action: "PET_TYPE_CREATE", entityType: "CatalogPetType", entityId: row.id, summary: `${row.name} / ${row.nameEn}` });
  res.status(201).json(row);
});

router.patch("/:id", requireModule("products", "edit"), async (req, res) => {
  const version = requireVersion(req);
  const existing = await prisma.catalogPetType.findFirst({
    where: { id: req.params.id, organizationId: req.user.organizationId },
  });
  if (!existing) return res.status(404).json({ error: "Not found" });
  assertVersion(existing, version);
  const data = {};
  if (req.body?.name != null) data.name = String(req.body.name).trim();
  if (req.body?.nameEn != null) data.nameEn = String(req.body.nameEn).trim();
  // fix-ux: a rename keeps both names filled and unique (same rule as adding).
  if (data.name === "" || data.nameEn === "") return res.status(400).json({ error: "Arabic and English names are required" });
  if ((data.name || data.nameEn) && (await findDuplicate(req.user.organizationId, data.name, data.nameEn, existing.id))) return duplicateName(res);
  if (req.body?.isActive !== undefined) data.isActive = req.body.isActive !== false;
  const row = await versionedUpdate(prisma, "catalogPetType", { id: existing.id, version, data });
  await writeAudit({ userId: req.user.sub, action: "PET_TYPE_UPDATE", entityType: "CatalogPetType", entityId: row.id, summary: `${row.name} / ${row.nameEn} ${row.isActive ? "active" : "inactive"}` });
  res.json(row);
});

/**
 * fix-ux: delete a pet type nobody uses. When products, customers' pets or grooming packages
 * use it, refuse (409 IN_USE) with the counts so the screen can offer Deactivate instead.
 */
router.delete("/:id", requireModule("products", "delete"), async (req, res) => {
  const existing = await prisma.catalogPetType.findFirst({
    where: { id: req.params.id, organizationId: req.user.organizationId },
  });
  if (!existing) return res.status(404).json({ error: "Not found" });
  const [products, pets, packages] = await Promise.all([
    prisma.productPetType.count({ where: { petTypeId: existing.id } }),
    prisma.customerPet.count({ where: { petTypeId: existing.id } }),
    prisma.groomingPackagePet.count({ where: { petTypeId: existing.id } }),
  ]);
  const total = products + pets + packages;
  if (total) {
    return res.status(409).json({
      error: `نوع الحيوان مستخدم في ${total} سجل (منتجات ${products}، حيوانات العملاء ${pets}، باقات العناية ${packages}). عطّله بدلاً من الحذف.`,
      errorAr: `نوع الحيوان مستخدم في ${total} سجل (منتجات ${products}، حيوانات العملاء ${pets}، باقات العناية ${packages}). عطّله بدلاً من الحذف.`,
      errorEn: `This pet type is used by ${total} record(s) (products ${products}, customers' pets ${pets}, grooming packages ${packages}). Deactivate it instead.`,
      code: "IN_USE",
      usage: { total, products, pets, packages },
    });
  }
  await prisma.$transaction(async (tx) => {
    await tx.catalogPetType.delete({ where: { id: existing.id } });
    await writeAudit({ userId: req.user.sub, action: "PET_TYPE_DELETE", entityType: "CatalogPetType", entityId: existing.id, summary: `${existing.name} / ${existing.nameEn}` }, tx);
  });
  res.json({ ok: true, id: existing.id });
});

export default router;
