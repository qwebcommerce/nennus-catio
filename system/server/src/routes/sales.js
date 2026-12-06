import { Router } from "express";
import { Prisma } from "../lib/prisma-client-bundle.js";
import { prisma } from "../lib/prisma.js";
import { findBranchInOrg } from "../lib/orgScope.js";
import { authMiddleware } from "../middleware/auth.js";
import { writeAudit } from "../lib/auditLog.js";
import { mailStaff } from "../lib/mailer.js";
import { saleRequiresOpenCashSession } from "../lib/saleCash.js";
import {
  BUSY_RETRY,
  dbUnavailableMessage,
  isDbUnavailableError,
  isDeadlockError,
  stockRowKey,
} from "../lib/dbErrors.js";
import { quotePromotions } from "../lib/promotions.js";
import { createSkipcashPayment, skipcashConfigured } from "../lib/skipcash.js";
import { hasModule, requireModule } from "../middleware/auth.js";
import crypto from "crypto";
import QRCode from "qrcode";
import { heldQuantity } from "../lib/webOrder.js";
import { isTillKind } from "../lib/locationKinds.js";
import { d, fmt, lineAmount, toDirhams } from "../lib/money.js";
import { toApi } from "../lib/moneyFields.js";
import { parseTillDelivery } from "../lib/dispatch.js";
// fix-pp: sale cost fallback (variant purchase price).
import { hideCostsUnlessAllowed, saleUnitCost } from "../lib/productCosts.js";

const router = Router();
router.use(authMiddleware);
// fix-pp: no purchase prices / unit costs / margins for staff without Costs → view.
router.use(hideCostsUnlessAllowed);
router.use((req, res, next) => requireModule("pos", req.method === "GET" ? "view" : "create")(req, res, next));

const OK_PAY = new Set(["CASH", "CARD", "ONLINE", "FAWRAN", "PAYMENT_LINK", "ON_DELIVERY", "ON_ACCOUNT", "BANK_TRANSFER"]);

/** Free (complimentary) line: `isFree` on the line, or `complimentary: true` for the whole invoice. */
function lineIsFree(line, body) {
  return body?.complimentary === true || line?.isFree === true || line?.free === true;
}
const SALE_FILTER_PAY = new Set([...OK_PAY, "SPLIT"]);
/** Split tender lines — cash-like methods only (matches POS UI). */
const SPLIT_PAY = new Set(["CASH", "CARD", "ONLINE"]);

function generateInvoiceNumber(branchId) {
  const stamp = Date.now().toString().slice(-8);
  const rand = Math.floor(Math.random() * 9000 + 1000);
  const b = String(branchId || "").slice(-4).toUpperCase();
  return `INV-${b || "MAIN"}-${stamp}-${rand}`;
}

/**
 * Split tender rows from the till: riyal amounts in, whole dirhams out (stored as dirhams in
 * Sale.paymentSplits, NFR-03). The rows must add up to the bill exactly.
 * @param {unknown} splits
 * @param {number} expectedTotal whole dirhams
 */
function normalizePaymentSplits(splits, expectedTotal) {
  if (splits == null) return { useSplit: false, pm: null, normalized: null };
  if (!Array.isArray(splits) || splits.length < 2) {
    return { useSplit: false, pm: null, normalized: null };
  }
  const norm = [];
  let sum = 0;
  for (const row of splits) {
    const m = String(row?.method || "").toUpperCase();
    if (!SPLIT_PAY.has(m)) {
      throw new Error(
        "تقسيم الدفع يقتصر على نقد / بطاقة / إلكتروني — لا يُسمح بالآجل أو الدفع عند الاستلام داخل التقسيم",
      );
    }
    const amt = toDirhams(row?.amount, { allowZero: false });
    if (amt == null) {
      throw new Error("مبلغ غير صالح في تقسيم الدفع");
    }
    sum += amt;
    norm.push({ method: m, amount: amt });
  }
  if (sum !== expectedTotal) {
    throw new Error(`مجموع التقسيم (${fmt(sum)}) يجب أن يساوي المستحق (${fmt(expectedTotal)})`);
  }
  return { useSplit: true, pm: "SPLIT", normalized: norm };
}

router.post("/payment-link", async (req, res) => {
  if (!skipcashConfigured()) return res.status(503).json({ error: "Card payments need the SkipCash key and secret" });
  const amount = toDirhams(req.body?.amount, { allowZero: false });
  if (amount == null) return res.status(400).json({ error: "Enter the amount to collect (at most 2 decimals)", errorAr: "أدخل المبلغ المطلوب (منزلتان عشريتان كحد أقصى)", errorEn: "Enter the amount to collect (at most 2 decimals)" });
  const branch = await prisma.branch.findFirst({
    where: { id: String(req.body?.branchId || req.user.branchId || ""), organizationId: req.user.organizationId },
  });
  if (!branch || branch.kind !== "VAN") return res.status(400).json({ error: "A payment link is for the van till" });
  const name = String(req.body?.name || "Customer").trim();
  const [first, ...rest] = name.split(/\s+/);
  const payment = await createSkipcashPayment({
    Uid: crypto.randomUUID(),
    KeyId: process.env.SKIPCASH_KEY_ID.trim(),
    Amount: fmt(amount),
    FirstName: first || "Customer",
    LastName: rest.join(" ") || "Van",
    Phone: String(req.body?.phone || "00000000"),
    Email: String(req.body?.email || "till@nennus.local"),
    Street: "Van",
    City: "Doha",
    State: "Doha",
    Country: "QA",
    PostalCode: "00000",
    TransactionId: `till-${Date.now()}`,
    Custom1: `till:${req.user.organizationId}`,
  });
  const qr = await QRCode.toDataURL(payment.payUrl, { margin: 1, width: 220 });
  res.json({ id: payment.id, payUrl: payment.payUrl, qr });
});

/**
 * Till price check: the offers (automatic and coupon) the checkout below would apply to this cart,
 * so the till shows the same total the sale will record before the customer pays. Read-only.
 */
router.post("/quote", async (req, res) => {
  const orgId = req.user.organizationId;
  const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 200) : [];
  const couponCode = String(req.body?.couponCode || "").trim().toUpperCase().replace(/\s+/g, "") || null;
  const productIds = [...new Set(items.map((line) => String(line?.productId || "")).filter(Boolean))];
  const products = await prisma.product.findMany({
    where: { id: { in: productIds }, organizationId: orgId },
    select: { id: true, price: true, sellBy: true, categoryId: true, variants: { select: { id: true, price: true } } },
  });
  const byId = new Map(products.map((p) => [p.id, p]));
  const lines = [];
  for (const line of items) {
    const product = byId.get(String(line?.productId || ""));
    const qty = Math.round(Number(line?.quantity));
    if (!product || !Number.isFinite(qty) || qty < 1) continue;
    // Free lines bring no revenue: no price and no offer.
    if (lineIsFree(line, req.body)) continue;
    const variant = line.variantId ? product.variants.find((v) => v.id === String(line.variantId)) : null;
    const unitPrice = variant ? d(variant.price) : d(product.price);
    lines.push({ productId: product.id, categoryId: product.categoryId, quantity: qty, sellBy: product.sellBy, subtotal: lineAmount(unitPrice, qty, product.sellBy) });
  }
  const subtotal = lines.reduce((sum, line) => sum + line.subtotal, 0);
  let manual = 0;
  if (req.body?.discountAmount != null && String(req.body.discountAmount).trim() !== "") {
    manual = Math.min(toDirhams(req.body.discountAmount) ?? 0, subtotal);
  }
  let promo;
  try {
    promo = await quotePromotions(prisma, { organizationId: orgId, channel: "TILL", lines, goods: subtotal - manual, code: couponCode });
  } catch (e) {
    return res.json({ subtotal: fmt(subtotal), promotionDiscount: fmt(0), total: fmt(subtotal - manual), couponValid: false });
  }
  const total = Math.max(0, subtotal - manual - promo.discount);
  res.json({
    subtotal: fmt(subtotal),
    promotionDiscount: fmt(promo.discount),
    total: fmt(total),
    couponValid: couponCode ? Boolean(promo.codeApplied) : null,
  });
});

router.post("/checkout", async (req, res) => {
  const {
    branchId,
    items,
    paymentMethod,
    paymentSplits,
    customerId,
    discountAmount: discountRaw,
    clientMutationId: clientMutationIdRaw,
    couponCode: couponCodeRaw,
    orderNote: orderNoteRaw,
    discountReason: discountReasonRaw,
    paymentReference: paymentReferenceRaw,
  } = req.body || {};
  const bid = branchId || req.user.branchId;
  if (!bid) return res.status(400).json({ error: "يجب اختيار الفرع" });
  const tillBranch = await prisma.branch.findFirst({
    // kind decides shop vs van vs warehouse for this till.
    where: { id: String(bid), organizationId: req.user.organizationId },
    select: { id: true, kind: true, isActive: true },
  });
  if (!tillBranch) return res.status(400).json({ error: "الفرع غير موجود" });
  if (tillBranch.isActive === false || !isTillKind(tillBranch.kind)) {
    return res.status(400).json({
      error: "لا يمكن البيع من هذا الموقع. افتح صندوق متجر أو سيارة.",
      errorAr: "لا يمكن البيع من هذا الموقع. افتح صندوق متجر أو سيارة.",
      errorEn: "This location cannot take a sale. Open a shop or van till.",
      code: "TILL_LOCATION_REQUIRED",
    });
  }
  const orderChannel = tillBranch.kind === "VAN" ? "VAN" : "IN_STORE";
  // Complimentary goods (free lines / whole invoice): manager or owner only (complimentary → create), reason required.
  const anyFree = Array.isArray(items) && items.some((line) => lineIsFree(line, req.body));
  const freeReason = req.body?.freeReason != null && String(req.body.freeReason).trim() ? String(req.body.freeReason).trim().slice(0, 300) : null;
  if (anyFree) {
    if (!(await hasModule(req, "complimentary", "create"))) {
      return res.status(403).json({
        error: "البضاعة المجانية للمدير أو المالك فقط",
        errorAr: "البضاعة المجانية للمدير أو المالك فقط",
        errorEn: "Only a manager or the owner can give goods free",
        code: "FREE_GOODS_FORBIDDEN",
      });
    }
    if (!freeReason) {
      return res.status(400).json({
        error: "اكتب سبب إعطاء البضاعة مجاناً",
        errorAr: "اكتب سبب إعطاء البضاعة مجاناً",
        errorEn: "Enter the reason the goods are given free",
        code: "FREE_REASON_REQUIRED",
      });
    }
  }
  const paymentReference = String(paymentReferenceRaw || "").trim();
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "السلة فارغة" });
  }
  const pmRaw = String(paymentMethod ?? "").trim().toUpperCase();
  // An unknown tender is refused, never stored as cash.
  if (
    (pmRaw && !OK_PAY.has(pmRaw) && !(pmRaw === "SPLIT" && Array.isArray(paymentSplits))) ||
    (!pmRaw && !Array.isArray(paymentSplits))
  ) {
    return res.status(400).json({
      error: "طريقة الدفع غير معروفة",
      errorAr: "طريقة الدفع غير معروفة",
      errorEn: "Unknown payment method",
      code: "PAYMENT_METHOD_INVALID",
    });
  }
  const pmSingle = pmRaw && pmRaw !== "SPLIT" ? pmRaw : "CASH";

  if (
    pmSingle === "ON_ACCOUNT" &&
    (!customerId || !String(customerId).trim())
  ) {
    return res.status(400).json({ error: "اختر عميلاً للبيع على الحساب (الآجل)" });
  }
  if (pmSingle === "ON_DELIVERY" && (!customerId || !String(customerId).trim())) {
    return res.status(400).json({
      error: "اختر عميلاً للبيع عند الاستلام",
      errorAr: "اختر عميلاً للبيع عند الاستلام",
      errorEn: "Customer is required for cash on delivery",
      code: "DELIVERY_CUSTOMER_REQUIRED",
    });
  }
  const deliveryAddressRaw = req.body?.deliveryAddress;
  const deliveryAddress =
    deliveryAddressRaw != null && String(deliveryAddressRaw).trim()
      ? String(deliveryAddressRaw).trim().slice(0, 500)
      : null;
  if (pmSingle === "ON_DELIVERY" && !deliveryAddress) {
    return res.status(400).json({
      error: "عنوان التوصيل مطلوب للبيع عند الاستلام",
      errorAr: "عنوان التوصيل مطلوب للبيع عند الاستلام",
      errorEn: "Delivery address is required for cash on delivery",
      code: "DELIVERY_ADDRESS_REQUIRED",
    });
  }

  if (req.user.role !== "ADMIN" && req.user.branchId && req.user.branchId !== bid) {
    return res.status(403).json({ error: "لا يمكن البيع لفرع آخر" });
  }
  const orgId = req.user.organizationId;
  // fix-rb: a till sale "for delivery" (customer, address, area, date / window) becomes a delivery job.
  let tillDelivery = null;
  try {
    tillDelivery = await parseTillDelivery(prisma, orgId, req.body, { customerId, deliveryAddress });
  } catch (e) {
    return res.status(e.status || 400).json({ error: e.errorAr, errorAr: e.errorAr, errorEn: e.errorEn, code: e.code });
  }

  const clientMutationId =
    clientMutationIdRaw != null && String(clientMutationIdRaw).trim()
      ? String(clientMutationIdRaw).trim()
      : null;

  try {
    const branchOk = await findBranchInOrg(prisma, orgId, bid);
    if (!branchOk) return res.status(400).json({ error: "فرع غير صالح" });

    if (clientMutationId) {
      const existing = await prisma.sale.findFirst({
        where: {
          clientMutationId,
          branch: { organizationId: orgId },
        },
        include: {
          items: { include: { product: true } },
          branch: true,
          customer: true,
          user: { select: { id: true, name: true } },
        },
      });
      if (existing) {
        if (existing.branchId !== bid || existing.userId !== req.user.sub) {
          return res.status(409).json({ error: "تعارض معرف المزامنة" });
        }
        return res.status(200).json(toApi("Sale", existing));
      }
    }

    let custId = null;
    if (customerId != null && String(customerId).trim()) {
      const c = await prisma.customer.findFirst({
        where: { id: String(customerId), organizationId: orgId },
      });
      if (!c) return res.status(400).json({ error: "عميل غير موجود" });
      custId = c.id;
    }

    const couponCode = String(couponCodeRaw || "").trim().toUpperCase().replace(/\s+/g, "") || null;
    const orderNoteBase =
      orderNoteRaw != null && String(orderNoteRaw).trim()
        ? String(orderNoteRaw).trim().slice(0, 500)
        : null;
    const discountReason =
      discountReasonRaw != null && String(discountReasonRaw).trim()
        ? String(discountReasonRaw).trim().slice(0, 200)
        : null;
    let orderNote = orderNoteBase;

    // NFR-03: every amount below is whole dirhams.
    let total = 0;
    const lineData = [];

    for (const line of items) {
      const productId = line.productId;
      const product = await prisma.product.findFirst({
        where: { id: productId, organizationId: orgId },
        include: { variants: { select: { id: true, isActive: true } } },
      });
      if (!product) throw new Error(`منتج غير موجود: ${productId}`);
      if (product.isActive === false) throw new Error(`المنتج غير منشور: ${product.name}`);
      // FR-22: piece goods take a whole quantity, weight goods a weight in grams above zero.
      const rawQty = Number(line.quantity);
      const qty = product.sellBy === "WEIGHT" ? Math.round(rawQty) : rawQty;
      if (!Number.isFinite(rawQty) || !Number.isInteger(qty) || qty < 1) {
        throw new Error(
          product.sellBy === "WEIGHT"
            ? `وزن غير صالح: ${product.name} — Enter a weight above zero`
            : `كمية غير صالحة: ${product.name} — Enter a whole quantity above zero`,
        );
      }
      let variant = null;
      if (line.variantId) {
        variant = await prisma.productVariant.findFirst({
          where: { id: String(line.variantId), productId: product.id, organizationId: orgId },
        });
        if (!variant || !variant.isActive) throw new Error(`الصنف غير متاح: ${product.name} — This variant cannot be sold`);
      } else if (product.variants.length) {
        // FR-18: a product with variants is sold only through an active variant, never at the bare product price.
        if (!product.variants.some((v) => v.isActive)) {
          throw new Error(`الصنف غير متاح: ${product.name} — This product has no active variant`);
        }
        throw new Error(`اختر صنفاً: ${product.name}`);
      }
      const stockRow = variant
        ? await prisma.variantStock.findUnique({
            where: { variantId_branchId: { variantId: variant.id, branchId: bid } },
          })
        : await prisma.inventory.findUnique({
            where: { productId_branchId: { productId, branchId: bid } },
          });
      const onHand = stockRow?.quantity ?? 0;
      // No cost recorded at this location yet: fall back to the product's cost, never a silent 0.
      // fix-pp: variant lines fall back to the variant's purchase price (lib/productCosts.js).
      const unitCost = saleUnitCost(stockRow, product, variant);
      const held = await heldQuantity(prisma, {
        branchId: bid,
        productId,
        variantId: variant?.id || null,
      });
      if (onHand - held < qty) throw new Error(`كمية غير كافية: ${variant?.label || product.name}`);
      const unitPrice = variant ? d(variant.price) : d(product.price);
      const isFree = lineIsFree(line, req.body);
      // A weight line is grams × price per kg / 1000, rounded half away from zero to a dirham.
      // A free line brings no revenue (subtotal 0); its cost is kept and reported as Complimentary.
      const subtotal = isFree ? 0 : lineAmount(unitPrice, qty, product.sellBy);
      total += subtotal;
      lineData.push({
        isFree,
        productId,
        categoryId: product.categoryId,
        sellBy: product.sellBy,
        variantId: variant?.id || null,
        quantity: qty,
        unitPrice,
        subtotal,
        unitCost,
        costAmount: lineAmount(unitCost, qty, product.sellBy),
        discountAmount: 0,
      });
    }

    const subtotalDec = total;
    let discountDec = 0;
    if (discountRaw != null && String(discountRaw).trim() !== "") {
      const asked = toDirhams(discountRaw);
      if (asked == null) throw new Error("خصم غير صالح — Enter a valid discount (at most 2 decimals)");
      discountDec = Math.min(asked, subtotalDec);
    }

    if (discountReason && discountDec > 0) {
      const tag = `Discount reason: ${discountReason}`;
      orderNote = orderNote ? `${orderNote} · ${tag}`.slice(0, 500) : tag;
    }

    const afterManualNum = subtotalDec - discountDec;

    // Offers apply to the paid lines only.
    const paidLines = lineData.filter((line) => !line.isFree);
    const promo = await quotePromotions(prisma, {
      organizationId: orgId,
      channel: "TILL",
      lines: paidLines.map((line) => ({
        productId: line.productId,
        categoryId: line.categoryId,
        quantity: line.quantity,
        subtotal: line.subtotal,
        sellBy: line.sellBy,
      })),
      goods: afterManualNum,
      code: couponCode,
    });
    paidLines.forEach((line, index) => {
      line.discountAmount = promo.lineDiscounts[index] || 0;
    });

    if (couponCode && !promo.codeApplied) {
      throw new Error("كوبون غير صالح");
    }

    let afterPromoNum = afterManualNum - promo.discount;
    if (afterPromoNum < 0) afterPromoNum = 0;

    const custRow = custId
      ? await prisma.customer.findUnique({ where: { id: custId } })
      : null;

    // Qatar has no VAT: sales carry no tax.
    const grandTotal = afterPromoNum;
    const grandNum = afterPromoNum;

    const splitInfo = normalizePaymentSplits(paymentSplits, grandNum);
    let pm = splitInfo.useSplit ? "SPLIT" : pmSingle;
    if (splitInfo.useSplit && pmSingle === "ON_DELIVERY") {
      throw new Error("لا يمكن تقسيم الدفع مع الدفع عند الاستلام");
    }
    if (splitInfo.useSplit && pmSingle === "ON_ACCOUNT") {
      throw new Error("لا يمكن تقسيم الدفع مع البيع على الحساب");
    }
    if (!splitInfo.useSplit && (pm === "FAWRAN" || pm === "PAYMENT_LINK")) {
      if (orderChannel !== "VAN") {
        throw new Error("فوراً ورابط الدفع متاحان من سيارة البيع فقط");
      }
      if (!paymentReference) {
        throw new Error("أدخل رقم مرجع الدفع بعد تأكيد العميل");
      }
    }

    const amountPaidRaw = (req.body || {}).amountPaid;
    let amountPaidNum = grandNum;
    let amountDueNum = 0;
    if (splitInfo.useSplit) {
      if (amountPaidRaw != null && String(amountPaidRaw).trim() !== "") {
        throw new Error("لا يمكن دفع جزئي مع تقسيم طرق الدفع");
      }
      amountPaidNum = grandNum;
      amountDueNum = 0;
    } else if (pm === "ON_DELIVERY") {
      // Not collected at till — keep invoice open until cash is received.
      amountPaidNum = 0;
      amountDueNum = grandNum;
    } else if (pm === "ON_ACCOUNT") {
      if (!custRow?.creditApproved) {
        throw new Error("This customer is not approved to buy on credit");
      }
      const limit = custRow.creditLimit != null ? d(custRow.creditLimit) : null;
      if (limit != null && d(custRow.accountBalance) + grandNum > limit) {
        throw new Error("This sale would pass the customer's credit limit");
      }
      amountPaidNum = 0;
      amountDueNum = grandNum;
    } else {
      if (amountPaidRaw != null && String(amountPaidRaw).trim() !== "") {
        amountPaidNum = toDirhams(amountPaidRaw);
        if (amountPaidNum == null) {
          throw new Error("مبلغ المدفوع غير صالح");
        }
        if (amountPaidNum > grandNum) {
          throw new Error("المبلغ المدفوع يتجاوز إجمالي الفاتورة");
        }
        amountDueNum = grandNum - amountPaidNum;
      } else {
        amountPaidNum = grandNum;
        amountDueNum = 0;
      }
      if (amountDueNum > 0 && !custId) {
        throw new Error("يجب اختيار عميلاً للبيع بالآجل (المتبقي على الحساب)");
      }
      // Part payment leaves a due on the customer's account: same credit rules as On account.
      if (amountDueNum > 0) {
        if (!custRow?.creditApproved) {
          throw new Error("This customer is not approved to buy on credit");
        }
        const limit = custRow.creditLimit != null ? d(custRow.creditLimit) : null;
        if (limit != null && d(custRow.accountBalance) + amountDueNum > limit) {
          throw new Error("This sale would pass the customer's credit limit");
        }
      }
    }

    const needsCashDrawer = saleRequiresOpenCashSession(
      pm,
      splitInfo.useSplit ? splitInfo.normalized : null,
      amountPaidNum,
    );
    const openSession = await prisma.cashSession.findFirst({
      where: {
        branchId: bid,
        closedAt: null,
        branch: { organizationId: orgId },
      },
      select: { id: true },
    });
    if (needsCashDrawer && !openSession) {
      throw new Error(
        "لا توجد جلسة صندوق مفتوحة — افتح الصندوق من صفحة الصندوق قبل البيع النقدي",
      );
    }
    // Attach non-delivery paid sales to the open session when present (cash required above).
    const attachSessionId =
      pm !== "ON_DELIVERY" && amountPaidNum > 0 && openSession
        ? openSession.id
        : null;

    const saleInclude = {
      items: { include: { product: true } },
      branch: true,
      customer: true,
      user: { select: { id: true, name: true, nameEn: true, role: true, email: true } },
    };

    const sale = await prisma.$transaction(async (tx) => {
      let customerIdFinal = custId;
      if (customerIdFinal) {
        const lock = await tx.customer.findUnique({
          where: { id: customerIdFinal },
        });
        if (!lock) throw new Error("عميل غير موجود");
      }

      const created = await tx.sale.create({
        data: {
          branchId: bid,
          userId: req.user.sub,
          customerId: customerIdFinal,
          orderChannel,
          ...(paymentReference ? { paymentReference: paymentReference.slice(0, 120) } : {}),
          ...(clientMutationId ? { clientMutationId } : {}),
          total: grandTotal,
          discountAmount: discountDec,
          taxAmount: 0,
          taxPercent: new Prisma.Decimal(0),
          amountPaid: amountPaidNum,
          amountDue: amountDueNum,
          invoiceNumber: generateInvoiceNumber(bid),
          invoiceStatus:
            amountDueNum <= 0 ? "PAID" : amountPaidNum > 0 ? "PARTIAL" : "ISSUED",
          dueDate: amountDueNum > 0 ? new Date(Date.now() + 14 * 24 * 60 * 60 * 1000) : null,
          paidAt: amountDueNum <= 0 ? new Date() : null,
          paymentMethod: pm,
          ...(splitInfo.useSplit ? { paymentSplits: splitInfo.normalized } : {}),
          cashSessionId: attachSessionId,
          promotionDiscount: promo.discount,
          orderNote,
          deliveryAddress,
          ...(tillDelivery || {}),
          ...(anyFree ? { freeReason } : {}),
          items: {
            create: lineData.map((l) => ({
              isFree: l.isFree,
              productId: l.productId,
              variantId: l.variantId,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              subtotal: l.subtotal,
              discountAmount: d(l.discountAmount),
              unitCost: d(l.unitCost),
              costAmount: d(l.costAmount),
            })),
          },
        },
        include: saleInclude,
      });

      // Stock rows are taken in one fixed order (as website payments do) so a till sale and a
      // payment touching the same rows cannot deadlock.
      for (const l of [...lineData].sort((a, b) => stockRowKey({ ...a, branchId: bid }).localeCompare(stockRowKey({ ...b, branchId: bid })))) {
        if (l.variantId) {
          const updated = await tx.variantStock.updateMany({
            where: { variantId: l.variantId, branchId: bid, quantity: { gte: l.quantity } },
            data: { quantity: { decrement: l.quantity } },
          });
          if (updated.count !== 1) throw new Error("كمية غير كافية");
        } else {
          const updated = await tx.inventory.updateMany({
            where: { productId: l.productId, branchId: bid, quantity: { gte: l.quantity } },
            data: { quantity: { decrement: l.quantity } },
          });
          if (updated.count !== 1) throw new Error("كمية غير كافية");
        }
        await tx.stockMovement.create({
          data: {
            organizationId: orgId,
            productId: l.productId,
            variantId: l.variantId,
            branchId: bid,
            quantityDelta: -l.quantity,
            reason: "SALE",
            userId: req.user.sub,
          },
        });
      }

      if (amountDueNum > 0 && customerIdFinal && pm !== "ON_DELIVERY") {
        const dueDec = amountDueNum;
        await tx.customerAccountLedger.create({
          data: {
            organizationId: orgId,
            customerId: customerIdFinal,
            branchId: bid,
            entryType: "SALE_CREDIT",
            amount: dueDec,
            saleId: created.id,
            createdByUserId: req.user.sub,
          },
        });
        await tx.customer.update({
          where: { id: customerIdFinal },
          data: { accountBalance: { increment: dueDec } },
        });
      }

      if (anyFree) {
        const freeLines = lineData.filter((l) => l.isFree);
        await writeAudit({
          userId: req.user.sub,
          action: "SALE_COMPLIMENTARY",
          entityType: "Sale",
          entityId: created.id,
          branchId: bid,
          summary: `Free goods: ${freeLines.length} line(s) at cost ${fmt(freeLines.reduce((s, l) => s + d(l.costAmount), 0))}. Reason: ${freeReason}`,
          meta: { freeReason, lines: freeLines.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity, costAmount: l.costAmount })) },
        }, tx);
      }
      return created;
    }, { maxWait: 10000, timeout: 60000 });

    await writeAudit({
      userId: req.user.sub,
      action: "SALE_CHECKOUT",
      entityType: "Sale",
      entityId: sale.id,
      branchId: bid,
      summary: `Total ${fmt(sale.total)} ${sale.paymentMethod}`,
      meta: {
        paymentMethod: sale.paymentMethod,
        lines: items.length,
        split: sale.paymentMethod === "SPLIT",
      },
    });

    const lowNames = [];
    for (const line of lineData) {
      const row = line.variantId
        ? await prisma.variantStock.findUnique({ where: { variantId_branchId: { variantId: line.variantId, branchId: bid } } })
        : await prisma.inventory.findUnique({ where: { productId_branchId: { productId: line.productId, branchId: bid } } });
      if (row && row.minStockLevel > 0 && row.quantity <= row.minStockLevel) lowNames.push(line.productId);
    }
    if (lowNames.length) {
      // Queued only; an email problem never fails the saved sale.
      await mailStaff(orgId, "alertLowStock", { count: lowNames.length });
    }

    return res.status(201).json(toApi("Sale", sale));
  } catch (e) {
    if (res.headersSent) {
      console.error("[checkout] error after response", e);
      return;
    }
    if (isDbUnavailableError(e)) {
      return res.status(503).json({ error: dbUnavailableMessage });
    }
    if (isDeadlockError(e)) {
      // Nothing was saved (the transaction rolled back): the cashier just presses again.
      return res.status(409).json(BUSY_RETRY);
    }
    if (
      clientMutationId &&
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === "P2002"
    ) {
      try {
        const replay = await prisma.sale.findFirst({
          where: {
            clientMutationId,
            branch: { organizationId: req.user.organizationId },
          },
          include: {
            items: { include: { product: true } },
            branch: true,
            customer: true,
            user: { select: { id: true, name: true } },
          },
        });
        if (replay) {
          return res.status(200).json(toApi("Sale", replay));
        }
      } catch (replayErr) {
        console.error("[checkout] idempotency replay failed", replayErr);
      }
    }
    let msg = e instanceof Error ? e.message : "فشل إتمام البيع";
    if (
      e instanceof Prisma.PrismaClientKnownRequestError &&
      (e.code === "P2022" || e.code === "P2010")
    ) {
      msg =
        "مخطط قاعدة البيانات غير متوافق (عمود أو جدول ناقص). نفّذ ترحيلات Prisma على الخادم: prisma migrate deploy";
    }
    return res.status(400).json({ error: msg });
  }
});

router.get("/", async (req, res) => {
  const { branchId, from, to, limit = "50", paymentMethod, q } = req.query;
  const where = {
    branch: { organizationId: req.user.organizationId },
  };
  const bid = branchId || (req.user.role === "ADMIN" ? undefined : req.user.branchId);
  if (bid) where.branchId = String(bid);
  if (from || to) {
    where.createdAt = {};
    if (from) where.createdAt.gte = new Date(String(from));
    if (to) where.createdAt.lte = new Date(String(to));
  }
  const channel = String(req.query.channel || req.query.orderChannel || "").trim().toUpperCase();
  if (["IN_STORE", "VAN", "WEBSITE"].includes(channel)) where.orderChannel = channel;
  const pm = paymentMethod != null ? String(paymentMethod).trim().toUpperCase() : "";
  if (pm && SALE_FILTER_PAY.has(pm)) {
    where.paymentMethod = pm;
  }
  const query = q != null ? String(q).trim() : "";
  if (query) {
    where.AND = [
      ...(where.AND || []),
      {
        OR: [
          { invoiceNumber: { contains: query, mode: "insensitive" } },
          { id: { contains: query, mode: "insensitive" } },
          { customer: { name: { contains: query, mode: "insensitive" } } },
          { customer: { phone: { contains: query, mode: "insensitive" } } },
        ],
      },
    ];
  }
  const sales = await prisma.sale.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: Math.min(200, Math.max(1, parseInt(String(limit), 10) || 50)),
    include: {
      items: { include: { product: { select: { name: true, nameEn: true, sku: true } } } },
      branch: { select: { name: true } },
      customer: { select: { id: true, name: true, phone: true } },
      user: { select: { id: true, name: true, nameEn: true, role: true, email: true } },
    },
  });
  res.json(toApi("Sale", sales));
});

router.get("/:id", async (req, res) => {
  // Staff can type the receipt (invoice) number or the order reference printed for the customer.
  const key = String(req.params.id || "").trim();
  const sale = await prisma.sale.findFirst({
    where: {
      OR: [{ id: key }, { invoiceNumber: key }, { reference: key.toUpperCase() }],
      branch: { organizationId: req.user.organizationId },
    },
    include: {
      items: { include: { product: true, variant: { select: { id: true, label: true, labelEn: true } } } },
      branch: true,
      customer: true,
      user: { select: { id: true, name: true, nameEn: true, role: true, email: true } },
    },
  });
  if (!sale) return res.status(404).json({ error: "الفاتورة غير موجودة" });
  if (req.user.role !== "ADMIN" && req.user.branchId && sale.branchId !== req.user.branchId) {
    return res.status(403).json({ error: "غير مصرح" });
  }
  res.json(toApi("Sale", sale));
});

export default router;
