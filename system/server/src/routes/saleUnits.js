import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { authMiddleware, requireModule } from "../middleware/auth.js";
import { assertVersion, requireVersion, versionedUpdate } from "../lib/recordVersion.js";
import { writeAudit } from "../lib/auditLog.js";
import { UNIT_KINDS, ensureSaleUnits } from "../lib/saleUnits.js";

/**
 * fix-inv: "Sold by" units of the organisation (docs/testing/units-images-stock-adjust.md).
 *   GET    /api/sale-units          list (with how many products use each)
 *   POST   /api/sale-units          { name, nameEn, kind: PIECE|WEIGHT }
 *   PATCH  /api/sale-units/:id      { version, name?, nameEn?, kind?, isActive?, sortOrder? }
 *   DELETE /api/sale-units/:id      only when no product uses it (409 IN_USE with the count)
 * Same permissions as the product form (Products → view / create / edit / delete).
 */
const router = Router();
router.use(authMiddleware);
router.use(requireModule("products", "view"));

const MAX_NAME = 40;

function send(res, e) {
  if (!e?.status) throw e;
  return res.status(e.status).json({
    error: e.errorAr || e.message,
    errorAr: e.errorAr || e.message,
    errorEn: e.errorEn || e.message,
    ...(e.code && !String(e.code).startsWith("P") ? { code: e.code } : {}),
    ...(e.extra || {}),
  });
}

function bad(errorAr, errorEn, code, status = 400) {
  const err = new Error(errorAr);
  err.status = status;
  err.errorAr = errorAr;
  err.errorEn = errorEn;
  err.code = code;
  return err;
}

function readNames(body, { partial = false } = {}) {
  const out = {};
  for (const key of ["name", "nameEn"]) {
    if (partial && body?.[key] === undefined) continue;
    const v = String(body?.[key] ?? "").trim();
    if (!v) throw bad("اكتب اسم الوحدة بالعربية والإنجليزية", "Enter the unit name in Arabic and English", "NAME_REQUIRED");
    if (v.length > MAX_NAME) throw bad("اسم الوحدة طويل جداً (40 حرفاً كحد أقصى)", "The unit name is too long (at most 40 characters)", "NAME_TOO_LONG");
    out[key] = v;
  }
  return out;
}

function readKind(raw) {
  const kind = String(raw ?? "").trim().toUpperCase();
  if (!UNIT_KINDS.includes(kind)) throw bad("نوع الوحدة غير صالح (قطعة أو وزن)", "Choose how the unit counts stock (pieces or weight)", "KIND_INVALID");
  return kind;
}

async function assertUniqueName(orgId, { name, nameEn }, exceptId) {
  const or = [];
  if (name) or.push({ name: { equals: name, mode: "insensitive" } });
  if (nameEn) or.push({ nameEn: { equals: nameEn, mode: "insensitive" } });
  if (!or.length) return;
  const dup = await prisma.saleUnit.findFirst({
    where: { organizationId: orgId, OR: or, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (dup) throw bad("توجد وحدة بيع بهذا الاسم بالفعل", "A sale unit with this name already exists", "DUPLICATE_NAME", 409);
}

const usageOf = (id) => prisma.product.count({ where: { saleUnitId: id } });
const summary = (u) => `${u.name} / ${u.nameEn} (${u.kind === "WEIGHT" ? "weight" : "pieces"})${u.isActive === false ? " inactive" : ""}`;

router.get("/", async (req, res) => {
  const orgId = req.user.organizationId;
  await ensureSaleUnits(prisma, orgId);
  const [rows, counts] = await Promise.all([
    prisma.saleUnit.findMany({ where: { organizationId: orgId }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] }),
    prisma.product.groupBy({ by: ["saleUnitId"], where: { organizationId: orgId, saleUnitId: { not: null } }, _count: { _all: true } }),
  ]);
  const used = new Map(counts.map((c) => [c.saleUnitId, c._count._all]));
  res.json(rows.map((u) => ({ ...u, productCount: used.get(u.id) || 0 })));
});

router.post("/", requireModule("products", "create"), async (req, res) => {
  try {
    const orgId = req.user.organizationId;
    await ensureSaleUnits(prisma, orgId);
    const names = readNames(req.body);
    const kind = readKind(req.body?.kind ?? "PIECE");
    await assertUniqueName(orgId, names);
    const last = await prisma.saleUnit.aggregate({ where: { organizationId: orgId }, _max: { sortOrder: true } });
    const row = await prisma.$transaction(async (tx) => {
      const u = await tx.saleUnit.create({
        data: { organizationId: orgId, ...names, kind, isActive: req.body?.isActive !== false, sortOrder: (last._max.sortOrder ?? 0) + 1 },
      });
      await writeAudit({ userId: req.user.sub, action: "PRODUCT_UNIT_CREATE", entityType: "SaleUnit", entityId: u.id, summary: summary(u), meta: { name: u.name, nameEn: u.nameEn, kind: u.kind } }, tx);
      return u;
    });
    res.status(201).json({ ...row, productCount: 0 });
  } catch (e) {
    return send(res, e);
  }
});

router.patch("/:id", requireModule("products", "edit"), async (req, res) => {
  try {
    const orgId = req.user.organizationId;
    const version = requireVersion(req);
    const existing = await prisma.saleUnit.findFirst({ where: { id: String(req.params.id), organizationId: orgId } });
    if (!existing) throw bad("وحدة البيع غير موجودة", "This sale unit was not found", "NOT_FOUND", 404);
    assertVersion(existing, version);
    const data = readNames(req.body, { partial: true });
    if (data.name || data.nameEn) await assertUniqueName(orgId, data, existing.id);
    if (req.body?.isActive !== undefined) data.isActive = req.body.isActive !== false;
    if (req.body?.sortOrder !== undefined) {
      const n = Number(req.body.sortOrder);
      if (!Number.isInteger(n) || n < 0 || n > 100000) throw bad("الترتيب يجب أن يكون عدداً صحيحاً", "The order must be a whole number", "SORT_INVALID");
      data.sortOrder = n;
    }
    const used = await usageOf(existing.id);
    if (req.body?.kind !== undefined) {
      const kind = readKind(req.body.kind);
      // Pieces vs grams: products already counted in one cannot silently switch to the other.
      if (kind !== existing.kind && used) {
        throw bad(
          `لا يمكن تغيير نوع الوحدة لأن ${used} منتج يستخدمها`,
          `The unit's kind can't change while ${used} product(s) use it`,
          "UNIT_KIND_IN_USE",
          409,
        );
      }
      data.kind = kind;
    }
    const row = await prisma.$transaction(async (tx) => {
      const u = await versionedUpdate(tx, "saleUnit", { id: existing.id, version, data });
      await writeAudit({
        userId: req.user.sub,
        action: "PRODUCT_UNIT_UPDATE",
        entityType: "SaleUnit",
        entityId: u.id,
        summary: summary(u),
        meta: { before: { name: existing.name, nameEn: existing.nameEn, kind: existing.kind, isActive: existing.isActive }, after: { name: u.name, nameEn: u.nameEn, kind: u.kind, isActive: u.isActive } },
      }, tx);
      return u;
    });
    res.json({ ...row, productCount: used });
  } catch (e) {
    return send(res, e);
  }
});

/** Delete a unit no product uses; otherwise 409 IN_USE with the count, so the screen offers Deactivate. */
router.delete("/:id", requireModule("products", "delete"), async (req, res) => {
  try {
    const orgId = req.user.organizationId;
    const existing = await prisma.saleUnit.findFirst({ where: { id: String(req.params.id), organizationId: orgId } });
    if (!existing) throw bad("وحدة البيع غير موجودة", "This sale unit was not found", "NOT_FOUND", 404);
    const products = await usageOf(existing.id);
    if (products) {
      return res.status(409).json({
        error: `وحدة البيع مستخدمة في ${products} منتج. عطّلها بدلاً من الحذف.`,
        errorAr: `وحدة البيع مستخدمة في ${products} منتج. عطّلها بدلاً من الحذف.`,
        errorEn: `This sale unit is used by ${products} product(s). Deactivate it instead.`,
        code: "IN_USE",
        usage: { total: products, products },
      });
    }
    await prisma.$transaction(async (tx) => {
      await tx.saleUnit.delete({ where: { id: existing.id } });
      await writeAudit({ userId: req.user.sub, action: "PRODUCT_UNIT_DELETE", entityType: "SaleUnit", entityId: existing.id, summary: summary(existing) }, tx);
    });
    res.json({ ok: true, id: existing.id });
  } catch (e) {
    return send(res, e);
  }
});

export default router;
