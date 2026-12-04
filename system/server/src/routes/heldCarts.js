import { Router } from "express";
import { lineAmount, riyals } from "../lib/money.js";
import { toApi } from "../lib/moneyFields.js";
import { prisma } from "../lib/prisma.js";
import { authMiddleware, requireModule } from "../middleware/auth.js";
import { writeAudit } from "../lib/auditLog.js";
import { hideCostsUnlessAllowed } from "../lib/productCosts.js";

const router = Router();
router.use(authMiddleware);
// fix-pp: no purchase prices / unit costs / margins for staff without Costs → view.
router.use(hideCostsUnlessAllowed);
router.use(requireModule("pos", "view"));

const MAX_HELD_PER_USER_BRANCH = 15;

async function normalizeCartPayload(db, organizationId, branchId, rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new Error("السلة فارغة");
  }
  const out = [];
  for (const line of rawItems) {
    const productId = line?.productId;
    if (!productId) continue;
    const product = await db.product.findFirst({
      where: { id: String(productId), organizationId },
      include: { inventories: { where: { branchId: String(branchId) } } },
    });
    if (!product) continue;
    const inv = product.inventories[0];
    const stock = inv?.quantity ?? 0;
    const want = Math.max(1, Math.floor(Number(line.quantity) || 1));
    const qty = Math.min(want, stock);
    if (qty < 1) continue;
    // The payload is the till's cart snapshot (riyals for the screen); subtotal is whole dirhams.
    const unitPrice = riyals(product.price);
    out.push({
      dirhams: lineAmount(product.price, qty, product.sellBy),
      productId: product.id,
      name: product.name,
      nameEn: product.nameEn,
      imageUrl: product.imageUrl,
      unitPrice,
      quantity: qty,
      maxStock: stock,
      lineKey: product.id,
    });
  }
  if (!out.length) throw new Error("لا توجد أصناف صالحة أو المخزون غير كافٍ");
  const subtotal = out.reduce((s, i) => s + i.dirhams, 0);
  return { items: out.map(({ dirhams, ...item }) => item), subtotal };
}

router.get("/", async (req, res) => {
  const qBranch = req.query.branchId;
  const bid = qBranch || req.user.branchId;
  if (!bid) return res.json([]);
  if (req.user.role !== "ADMIN" && req.user.branchId && req.user.branchId !== String(bid)) {
    return res.status(403).json({ error: "غير مصرح" });
  }
  const where = {
    branchId: String(bid),
    branch: { organizationId: req.user.organizationId },
  };
  const rows = await prisma.heldCart.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 50,
    include: { user: { select: { id: true, name: true, nameEn: true, role: true } } },
  });
  res.json(toApi("HeldCart", rows));
});

router.post("/", requireModule("pos", "create"), async (req, res) => {
  const {
    branchId: bodyBranch,
    label,
    items: rawItems,
    customerId,
    discountInput,
    paymentMethod: paymentMethodRaw,
    deliveryAddress: deliveryAddressRaw,
    orderNote: orderNoteRaw,
  } = req.body || {};
  const bid = bodyBranch || req.user.branchId;
  if (!bid) return res.status(400).json({ error: "يجب اختيار الفرع" });
  if (req.user.role !== "ADMIN" && req.user.branchId && req.user.branchId !== String(bid)) {
    return res.status(403).json({ error: "لا يمكن التعليق لفرع آخر" });
  }

  try {
    const existing = await prisma.heldCart.count({
      where: { branchId: String(bid), userId: req.user.sub },
    });
    if (existing >= MAX_HELD_PER_USER_BRANCH) {
      return res.status(400).json({
        error: `الحد الأقصى ${MAX_HELD_PER_USER_BRANCH} فواتير معلّقة لكل مستخدم في الفرع`,
      });
    }

    const { items, subtotal } = await normalizeCartPayload(
      prisma,
      req.user.organizationId,
      bid,
      rawItems,
    );
    const payload = {
      items,
      customerId:
        customerId != null && String(customerId).trim() ? String(customerId).trim() : "",
      discountInput: discountInput != null ? String(discountInput) : "",
      paymentMethod:
        paymentMethodRaw != null && String(paymentMethodRaw).trim()
          ? String(paymentMethodRaw).trim().toUpperCase().slice(0, 20)
          : "",
      deliveryAddress:
        deliveryAddressRaw != null && String(deliveryAddressRaw).trim()
          ? String(deliveryAddressRaw).trim().slice(0, 500)
          : "",
      orderNote:
        orderNoteRaw != null && String(orderNoteRaw).trim()
          ? String(orderNoteRaw).trim().slice(0, 500)
          : "",
    };
    const created = await prisma.heldCart.create({
      data: {
        branchId: String(bid),
        userId: req.user.sub,
        label: label != null && String(label).trim() ? String(label).trim().slice(0, 80) : null,
        payload,
        lineCount: items.length,
        subtotal,
      },
      include: { user: { select: { id: true, name: true, nameEn: true, role: true } } },
    });

    await writeAudit({
      userId: req.user.sub,
      action: "HELD_CART_CREATE",
      entityType: "HeldCart",
      entityId: created.id,
      branchId: String(bid),
      summary: `Held ${created.lineCount} lines`,
    });

    res.status(201).json(toApi("HeldCart", created));
  } catch (e) {
    const msg = e instanceof Error ? e.message : "فشل تعليق السلة";
    res.status(400).json({ error: msg });
  }
});

router.delete("/:id", requireModule("pos", "create"), async (req, res) => {
  const row = await prisma.heldCart.findFirst({
    where: {
      id: req.params.id,
      branch: { organizationId: req.user.organizationId },
    },
  });
  if (!row) return res.status(404).json({ error: "غير موجود" });
  if (req.user.role !== "ADMIN" && req.user.branchId && req.user.branchId !== row.branchId) {
    return res.status(403).json({ error: "غير مصرح" });
  }
  // Anyone at the till (pos → create, checked above) may clear a held cart; a floor associate
  // only their own.
  const canDelete = row.userId === req.user.sub || req.user.role !== "ASSOCIATE";
  if (!canDelete) {
    return res.status(403).json({ error: "يمكنك حذف تعليقاتك فقط" });
  }
  await prisma.heldCart.delete({ where: { id: row.id } });
  await writeAudit({
    userId: req.user.sub,
    action: "HELD_CART_DELETE",
    entityType: "HeldCart",
    entityId: row.id,
    branchId: row.branchId,
    summary: "Deleted held cart",
  });
  res.status(204).end();
});

export default router;
