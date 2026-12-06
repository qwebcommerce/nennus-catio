import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { authMiddleware, hasModule, requireModule, requireOwner } from "../middleware/auth.js";
import { writeAudit } from "../lib/auditLog.js";
import { fmt, lineAmount, requireDirhams } from "../lib/money.js";
import { lockStockRow, moveStock } from "../lib/stockLedger.js";
import { stockRowKey, isDeadlockError, BUSY_RETRY } from "../lib/dbErrors.js";
import { readStockLines } from "../lib/inventoryTransfer.js";
import { requireActiveStaff, requireVehicle, staffAndVehicles, vehicleForBranch } from "../lib/staffPick.js";
import { normalizeImage } from "../lib/imageNormalize.js";
import { contentDisposition, sniffFileType } from "../lib/fileCheck.js";
import {
  VAN_RETURN_PHOTOS_BUCKET,
  VAN_RETURN_PROOFS_BUCKET,
  downloadObject,
  objectKey,
  removeObjects,
  storageEnabled,
  uploadObject,
} from "../lib/storage.js";
import { assertVersion, requireVersion, versionedUpdate } from "../lib/recordVersion.js";
import { qatarDayKey, qatarDayStart, qatarRange } from "../lib/qatarTime.js";

/**
 * Van returns: goods a van driver collects back from a customer. Not a till refund.
 *  - Recorded into the van (status IN_VAN): nothing is added to sellable stock.
 *  - Received at a warehouse (RECEIVED): GOOD lines go into that location's stock with a
 *    RETURN movement at the location's unit cost (else the product cost); DAMAGED lines become
 *    DamagedStock rows, never sellable, that only the owner can write off or sell cheaply.
 *  - Paid back to the customer (cash or bank), when recorded or later. Cash paid while the van's
 *    till session is open is linked to it, so the van cash-up expects less cash.
 * Accounting: see docs/testing/van-returns.md and lib/financeData.js.
 */
const router = Router();
router.use(authMiddleware);
router.use(requireModule("returns", "view"));

const PERSON = { select: { id: true, name: true, nameEn: true } };
const PLACE = { select: { id: true, name: true, nameEn: true, kind: true } };
const PHOTO_MAX_BYTES = 6 * 1024 * 1024;
const PAY_METHODS = ["CASH", "BANK"];
const SALE_METHODS = ["CASH", "CARD", "BANK"];

function vrError(errorAr, errorEn, status = 400, code) {
  const err = new Error(errorAr);
  err.status = status;
  err.errorAr = errorAr;
  err.errorEn = errorEn;
  if (code) err.code = code;
  return err;
}

const NOT_FOUND = () => vrError("المرتجع غير موجود", "Van return not found", 404);
const VOIDED_ERR = () => vrError("هذا المرتجع محذوف", "This return was deleted", 409, "VAN_RETURN_VOIDED");

/**
 * Staff whose own location is a van only work with that van (record, see, pay).
 * Returns the van id they are tied to, or null for everyone else.
 */
async function ownVan(req) {
  if (req.user.role === "ADMIN" || !req.user.branchId) return null;
  if (req._ownVan !== undefined) return req._ownVan;
  const branch = await prisma.branch.findFirst({ where: { id: req.user.branchId, organizationId: req.user.organizationId }, select: { id: true, kind: true } });
  req._ownVan = branch?.kind === "VAN" ? branch.id : null;
  return req._ownVan;
}

async function assertVanAllowed(req, vanBranchId) {
  const own = await ownVan(req);
  if (own && own !== vanBranchId) throw vrError("هذا المرتجع لسيارة أخرى", "This return belongs to another van", 403, "FORBIDDEN");
}

async function scopedWhere(req, extra = {}) {
  const own = await ownVan(req);
  return { organizationId: req.user.organizationId, ...(own ? { vanBranchId: own } : {}), ...extra };
}

/** Photo from the request (base64 or data URL) → checked and re-encoded WebP (no metadata). */
async function readPhoto(raw) {
  const text = String(raw?.dataBase64 || raw?.data || raw || "");
  const b64 = text.includes(",") && text.startsWith("data:") ? text.slice(text.indexOf(",") + 1) : text;
  const bytes = Buffer.from(b64, "base64");
  if (!bytes.length) return null;
  if (bytes.length > PHOTO_MAX_BYTES) throw vrError("الصورة أكبر من 6 ميغابايت", "The photo must be 6 MB or smaller");
  return normalizeImage(bytes);
}

/**
 * Payment proof from the request ({ dataBase64, fileName }): JPEG / PNG / WebP (re-encoded to WebP,
 * metadata dropped) or PDF, decided by the bytes. Null when nothing was sent.
 */
async function readProof(raw) {
  if (!raw) return null;
  const text = String(raw?.dataBase64 || raw?.data || "");
  const b64 = text.startsWith("data:") && text.includes(",") ? text.slice(text.indexOf(",") + 1) : text;
  const bytes = Buffer.from(b64, "base64");
  if (!bytes.length) return null;
  if (bytes.length > PHOTO_MAX_BYTES) throw vrError("ملف الإثبات أكبر من 6 ميغابايت", "The proof file must be 6 MB or smaller");
  const kind = sniffFileType(bytes);
  const base = String(raw?.fileName || "payment-proof").replace(/[\r\n"\\/]/g, "_").replace(/\.[^.]*$/, "").slice(0, 100) || "payment-proof";
  if (kind?.mime === "application/pdf") return { buffer: bytes, mime: "application/pdf", ext: "pdf", fileName: `${base}.pdf` };
  if (!kind) throw vrError("الإثبات يجب أن يكون صورة JPEG أو PNG أو WebP أو ملف PDF", "The proof must be a JPEG, PNG or WebP image or a PDF");
  const img = await normalizeImage(bytes);
  return { buffer: img.buffer, mime: "image/webp", ext: "webp", fileName: `${base}.webp` };
}

/** Stores the proof bytes (private bucket when storage is on); returns the row data and the written key. */
async function storeProof(orgId, proof) {
  if (!proof) return { data: null, key: null };
  const data = { organizationId: orgId, fileName: proof.fileName, mime: proof.mime, size: proof.buffer.length };
  if (storageEnabled()) {
    const key = objectKey(orgId, proof.ext);
    await uploadObject(VAN_RETURN_PROOFS_BUCKET, key, proof.buffer, proof.mime);
    return { data: { ...data, storagePath: key }, key };
  }
  return { data: { ...data, content: proof.buffer }, key: null };
}

function proofRequired(payment, proof) {
  if (payment?.method === "BANK" && !proof) {
    throw vrError("أرفق إثبات التحويل البنكي (صورة أو PDF)", "Attach the bank transfer proof (an image or a PDF)", 400, "PROOF_REQUIRED");
  }
}

function moneyOut(row) {
  return row == null ? null : fmt(row);
}

function returnSummary(row) {
  return {
    id: row.id,
    version: row.version,
    reference: row.reference,
    status: row.status,
    vanBranch: row.vanBranch,
    vehicleId: row.vehicleId,
    vehicleName: row.vehicleName,
    vehiclePlate: row.vehiclePlate,
    customerId: row.customerId,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    collectedBy: row.collectedBy,
    createdBy: row.createdBy,
    collectedAt: row.collectedAt,
    amountOwed: moneyOut(row.amountOwed),
    note: row.note,
    paymentStatus: row.paymentStatus,
    paidMethod: row.paidMethod,
    paidReference: row.paidReference,
    paidBy: row.paidBy,
    paidAt: row.paidAt,
    cashSessionId: row.cashSessionId,
    proofUrl: row.paymentProof ? `/api/van-returns/${row.id}/proof` : null,
    proofName: row.paymentProof?.fileName || null,
    receivedBranch: row.receivedBranch,
    receivedAt: row.receivedAt,
    broughtBackBy: row.broughtBackBy,
    receivedBy: row.receivedBy,
    // fix-rx: edit / delete (void) with a reason
    voidedAt: row.voidedAt || null,
    voidedBy: row.voidedBy || null,
    voidReason: row.voidReason || null,
    voidedFromStatus: row.voidedFromStatus || null,
    editedAt: row.editedAt || null,
    editCount: row.editCount || 0,
    createdByUserId: row.createdByUserId,
    collectedByUserId: row.collectedByUserId,
    createdAt: row.createdAt,
    // fix-rx: lines removed after receipt are kept at quantity 0 (their damaged stock is cancelled)
    lineCount: row.lines ? row.lines.filter((l) => l.baseQty == null || l.baseQty > 0).length : row._count?.lines ?? 0,
    damagedCount: row.lines ? row.lines.filter((l) => l.condition === "DAMAGED" && (l.baseQty == null || l.baseQty > 0)).length : undefined,
  };
}

const SUMMARY_INCLUDE = {
  vanBranch: PLACE,
  receivedBranch: PLACE,
  collectedBy: PERSON,
  createdBy: PERSON,
  paidBy: PERSON,
  broughtBackBy: PERSON,
  receivedBy: PERSON,
  voidedBy: PERSON,
  paymentProof: { select: { id: true, fileName: true, mime: true } },
  lines: { select: { condition: true, baseQty: true } },
};

const DETAIL_INCLUDE = {
  ...SUMMARY_INCLUDE,
  lines: {
    include: {
      product: { select: { id: true, name: true, nameEn: true, sellBy: true } },
      variant: { select: { id: true, label: true, labelEn: true } },
      damagedStock: { select: { id: true, status: true } },
    },
    orderBy: { id: "asc" },
  },
};

function lineOut(line, { withCost = false } = {}) {
  return {
    id: line.id,
    product: line.product,
    variant: line.variant,
    unit: line.unit,
    enteredQty: Number(line.enteredQty),
    piecesPerCarton: line.piecesPerCarton,
    baseQty: line.baseQty,
    condition: line.condition,
    photoId: line.photoId,
    photoUrl: line.photoId ? `/api/van-returns/photos/${line.photoId}` : null,
    damagedStock: line.damagedStock || null,
    ...(withCost ? { unitCost: moneyOut(line.unitCost), costAmount: moneyOut(line.costAmount) } : {}),
  };
}

/** Staff, vehicles, vans and receiving locations for the forms. */
router.get("/options", async (req, res) => {
  const orgId = req.user.organizationId;
  const own = await ownVan(req);
  const [{ staff, vehicles }, branches] = await Promise.all([
    staffAndVehicles(orgId),
    prisma.branch.findMany({ where: { organizationId: orgId, isActive: true }, select: { id: true, name: true, nameEn: true, kind: true }, orderBy: { createdAt: "asc" } }),
  ]);
  const main = await prisma.branch.findFirst({ where: { organizationId: orgId, isMain: true, isActive: true }, select: { id: true, kind: true } });
  res.json({
    staff,
    vehicles: own ? vehicles.filter((v) => v.branchId === own) : vehicles,
    // fix-rd: each van with its driver (the default "collected by" when sales record a return).
    vans: branches.filter((b) => b.kind === "VAN" && (!own || b.id === own)).map((b) => ({ ...b, driverId: vanDriverOf(staff, b.id)?.id || null })),
    locations: branches.filter((b) => b.kind !== "VAN"),
    // fix-rd: where returns are received by default: the first warehouse, else the main location.
    defaultLocationId: defaultReceivingId(branches, main),
    ownVanId: own,
  });
});

/** fix-rd: the van's driver: an active DRIVER at that van location, else any active staff there. */
function vanDriverOf(staff, vanBranchId) {
  const at = staff.filter((u) => u.branchId === vanBranchId);
  return at.find((u) => u.role === "DRIVER") || at[0] || null;
}

function defaultReceivingId(branches, main) {
  const wh = branches.find((b) => b.kind === "WAREHOUSE");
  if (wh) return wh.id;
  if (main && main.kind !== "VAN") return main.id;
  return branches.find((b) => b.kind !== "VAN")?.id || null;
}

/** Customer search for the return form (name or phone). */
router.get("/customers", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const rows = await prisma.customer.findMany({
    where: {
      organizationId: req.user.organizationId,
      ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }] } : {}),
    },
    select: { id: true, name: true, phone: true },
    orderBy: { name: "asc" },
    take: 20,
  });
  res.json(rows);
});

/** Vehicles this user may open a dashboard for (staff of a van: that van only). */
router.get("/vehicles", async (req, res) => {
  const own = await ownVan(req);
  const rows = await prisma.vehicle.findMany({
    where: { organizationId: req.user.organizationId, ...(own ? { branchId: own } : {}) },
    include: { branch: PLACE },
    orderBy: { name: "asc" },
  });
  res.json(rows.map((v) => ({ id: v.id, name: v.name, plate: v.plate, isActive: v.isActive, branchId: v.branchId, branch: v.branch })));
});

/** Vehicle dashboard: van, stock in the van, recent transfers, returns, payments, damaged stock. */
router.get("/vehicles/:id/dashboard", async (req, res) => {
  const orgId = req.user.organizationId;
  const vehicle = await prisma.vehicle.findFirst({ where: { id: String(req.params.id), organizationId: orgId }, include: { branch: PLACE } });
  if (!vehicle) throw vrError("المركبة غير موجودة", "Vehicle not found", 404);
  const own = await ownVan(req);
  if (own && vehicle.branchId !== own) throw vrError("هذه المركبة لسيارة أخرى", "This vehicle belongs to another van", 403, "FORBIDDEN");
  const vanId = vehicle.branchId;
  const canSeeTransfers = await hasModule(req, "warehouses", "view");

  const [inv, vstock, transfers, returns, damaged] = await Promise.all([
    vanId
      ? prisma.inventory.findMany({ where: { branchId: vanId, quantity: { gt: 0 } }, select: { quantity: true, product: { select: { id: true, name: true, nameEn: true, sellBy: true } } } })
      : [],
    vanId
      ? prisma.variantStock.findMany({ where: { branchId: vanId, quantity: { gt: 0 } }, select: { quantity: true, variant: { select: { id: true, label: true, labelEn: true, product: { select: { id: true, name: true, nameEn: true, sellBy: true } } } } } })
      : [],
    canSeeTransfers
      ? prisma.stockTransfer.findMany({
        where: { organizationId: orgId, OR: [{ vehicleId: vehicle.id }, ...(vanId ? [{ fromBranchId: vanId }, { toBranchId: vanId }] : [])] },
        include: { fromBranch: PLACE, toBranch: PLACE, transferredBy: PERSON, _count: { select: { lines: true } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 10,
      })
      : [],
    prisma.vanReturn.findMany({
      where: { organizationId: orgId, OR: [{ vehicleId: vehicle.id }, ...(vanId ? [{ vanBranchId: vanId }] : [])] },
      include: SUMMARY_INCLUDE,
      orderBy: [{ collectedAt: "desc" }, { id: "desc" }],
      take: 200,
    }),
    prisma.damagedStock.findMany({
      where: { organizationId: orgId, status: { not: "VOIDED" }, vanReturn: { OR: [{ vehicleId: vehicle.id }, ...(vanId ? [{ vanBranchId: vanId }] : [])] } },
      include: DAMAGED_INCLUDE,
      orderBy: [{ createdAt: "desc" }],
      take: 100,
    }),
  ]);
  const stock = [
    ...inv.map((r) => ({ productId: r.product.id, variantId: null, name: r.product.name, nameEn: r.product.nameEn, sellBy: r.product.sellBy, quantity: r.quantity })),
    ...vstock.map((r) => ({
      productId: r.variant.product.id, variantId: r.variant.id,
      name: `${r.variant.product.name} (${r.variant.label})`, nameEn: `${r.variant.product.nameEn || r.variant.product.name} (${r.variant.labelEn || r.variant.label})`,
      sellBy: r.variant.product.sellBy, quantity: r.quantity,
    })),
  ].sort((a, b) => String(a.nameEn).localeCompare(String(b.nameEn)));
  // fix-rx: deleted (voided) returns are listed but owe / count nothing
  const live = returns.filter((r) => r.status !== "VOIDED");
  const unpaid = live.filter((r) => r.paymentStatus === "UNPAID" && r.amountOwed > 0);
  const paid = live.filter((r) => r.paymentStatus === "PAID");
  const sumOwed = (list) => list.reduce((a, r) => a + r.amountOwed, 0);
  res.json({
    vehicle: { id: vehicle.id, name: vehicle.name, plate: vehicle.plate, isActive: vehicle.isActive, version: vehicle.version, branch: vehicle.branch },
    stock: {
      lines: stock.length,
      pieces: stock.filter((s) => s.sellBy !== "WEIGHT").reduce((a, s) => a + s.quantity, 0),
      grams: stock.filter((s) => s.sellBy === "WEIGHT").reduce((a, s) => a + s.quantity, 0),
      items: stock,
    },
    transfers: canSeeTransfers
      ? transfers.map((t) => ({ id: t.id, reference: t.reference, createdAt: t.createdAt, fromBranch: t.fromBranch, toBranch: t.toBranch, transferredBy: t.transferredBy, vehiclePlate: t.vehiclePlate, itemCount: t._count.lines, direction: vanId && t.toBranchId === vanId ? "IN" : vanId && t.fromBranchId === vanId ? "OUT" : "" }))
      : null,
    returns: returns.map(returnSummary),
    counts: {
      inVan: returns.filter((r) => r.status === "IN_VAN").length,
      received: returns.filter((r) => r.status === "RECEIVED").length,
      all: returns.length,
      voided: returns.length - live.length,
    },
    payments: {
      unpaidCount: unpaid.length,
      unpaidTotal: fmt(sumOwed(unpaid)),
      paidCount: paid.length,
      paidTotal: fmt(sumOwed(paid)),
      paidCash: fmt(sumOwed(paid.filter((r) => r.paidMethod === "CASH"))),
      paidBank: fmt(sumOwed(paid.filter((r) => r.paidMethod === "BANK"))),
    },
    damaged: damaged.map(damagedOut),
  });
});

// ------------------------------------------------------------------ damaged stock

const DAMAGED_INCLUDE = {
  branch: PLACE,
  product: { select: { id: true, name: true, nameEn: true, sellBy: true } },
  variant: { select: { id: true, label: true, labelEn: true } },
  resolvedBy: PERSON,
  vanReturn: { select: { id: true, reference: true, vanBranchId: true, vehiclePlate: true, customerName: true } },
};

function damagedOut(row) {
  return {
    id: row.id,
    version: row.version,
    status: row.status,
    branch: row.branch,
    product: row.product,
    variant: row.variant,
    quantity: row.quantity,
    unitCost: moneyOut(row.unitCost),
    costAmount: moneyOut(row.costAmount),
    saleAmount: moneyOut(row.saleAmount),
    saleMethod: row.saleMethod,
    resolvedAt: row.resolvedAt,
    resolvedBy: row.resolvedBy,
    resolveNote: row.resolveNote,
    photoUrl: row.photoId ? `/api/van-returns/photos/${row.photoId}` : null,
    vanReturn: row.vanReturn,
    createdAt: row.createdAt,
  };
}

/** Damaged stock (kept out of sale). ?status=HELD|WRITTEN_OFF|SOLD */
router.get("/damaged", async (req, res) => {
  const own = await ownVan(req);
  const status = ["HELD", "WRITTEN_OFF", "SOLD", "VOIDED"].includes(String(req.query.status || "").toUpperCase()) ? String(req.query.status).toUpperCase() : null;
  const rows = await prisma.damagedStock.findMany({
    // fix-rx: cancelled damaged stock (deleted / changed return) only when asked for
    where: { organizationId: req.user.organizationId, ...(status ? { status } : { status: { not: "VOIDED" } }), ...(own ? { vanReturn: { vanBranchId: own } } : {}) },
    include: DAMAGED_INCLUDE,
    orderBy: [{ createdAt: "desc" }],
    take: 500,
  });
  res.json(rows.map(damagedOut));
});

async function loadHeldDamaged(req) {
  const row = await prisma.damagedStock.findFirst({ where: { id: String(req.params.id), organizationId: req.user.organizationId }, include: { vanReturn: { select: { reference: true } } } });
  if (!row) throw vrError("البند التالف غير موجود", "Damaged stock not found", 404);
  return row;
}

/** Owner only: write the damaged goods off (a loss at cost). */
router.post("/damaged/:id/write-off", requireOwner, async (req, res) => {
  const version = requireVersion(req);
  const row = await loadHeldDamaged(req);
  if (row.status !== "HELD") throw vrError("تمت معالجة هذا البند من قبل", "This damaged stock was already dealt with", 409, "ALREADY_RESOLVED");
  const note = req.body?.note ? String(req.body.note).trim().slice(0, 500) : null;
  const saved = await prisma.$transaction(async (tx) => {
    const updated = await versionedUpdate(tx, "damagedStock", {
      id: row.id, version, where: { status: "HELD" },
      data: { status: "WRITTEN_OFF", resolvedAt: new Date(), resolvedByUserId: req.user.sub, resolveNote: note },
      include: DAMAGED_INCLUDE,
    });
    await writeAudit({
      userId: req.user.sub, action: "DAMAGED_STOCK_WRITE_OFF", entityType: "DamagedStock", entityId: row.id, branchId: row.branchId,
      summary: `Write off damaged ${row.quantity} of ${row.productId} from ${row.vanReturn?.reference || row.vanReturnId} at cost ${fmt(row.costAmount)}`,
      meta: { vanReturnId: row.vanReturnId, quantity: row.quantity, costAmount: fmt(row.costAmount), note },
    }, tx);
    return updated;
  });
  res.json(damagedOut(saved));
});

/** Owner only: sell the damaged goods at a reduced price (money in). */
router.post("/damaged/:id/sell", requireOwner, async (req, res) => {
  const version = requireVersion(req);
  const row = await loadHeldDamaged(req);
  if (row.status !== "HELD") throw vrError("تمت معالجة هذا البند من قبل", "This damaged stock was already dealt with", 409, "ALREADY_RESOLVED");
  const amount = requireDirhams(req.body?.amount, { allowZero: false }, "sale amount");
  const method = String(req.body?.method || "").toUpperCase();
  if (!SALE_METHODS.includes(method)) throw vrError("اختر طريقة الدفع: نقداً أو بطاقة أو تحويل بنكي", "Choose how it was paid: cash, card or bank transfer");
  const note = req.body?.note ? String(req.body.note).trim().slice(0, 500) : null;
  const saved = await prisma.$transaction(async (tx) => {
    const updated = await versionedUpdate(tx, "damagedStock", {
      id: row.id, version, where: { status: "HELD" },
      data: { status: "SOLD", saleAmount: amount, saleMethod: method, resolvedAt: new Date(), resolvedByUserId: req.user.sub, resolveNote: note },
      include: DAMAGED_INCLUDE,
    });
    await writeAudit({
      userId: req.user.sub, action: "DAMAGED_STOCK_SELL", entityType: "DamagedStock", entityId: row.id, branchId: row.branchId,
      summary: `Sold damaged ${row.quantity} of ${row.productId} from ${row.vanReturn?.reference || row.vanReturnId} for ${fmt(amount)} (${method})`,
      meta: { vanReturnId: row.vanReturnId, quantity: row.quantity, costAmount: fmt(row.costAmount), saleAmount: fmt(amount), method, note },
    }, tx);
    return updated;
  });
  res.json(damagedOut(saved));
});

// ------------------------------------------------------------------ photos

/** Evidence photo (private): staff who may see van returns; van staff only their van's. */
router.get("/photos/:id", async (req, res) => {
  const photo = await prisma.vanReturnPhoto.findFirst({
    where: { id: String(req.params.id), organizationId: req.user.organizationId },
    include: { vanReturn: { select: { vanBranchId: true } } },
  });
  if (!photo) throw vrError("الصورة غير موجودة", "Photo not found", 404);
  await assertVanAllowed(req, photo.vanReturn.vanBranchId);
  let bytes = photo.content ? Buffer.from(photo.content) : null;
  if (!bytes && photo.storagePath) bytes = await downloadObject(VAN_RETURN_PHOTOS_BUCKET, photo.storagePath);
  if (!bytes) throw vrError("الصورة غير موجودة", "Photo not found", 404);
  res.setHeader("Content-Type", photo.mime || "image/webp");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.send(bytes);
});

// ------------------------------------------------------------------ list / detail

/** GET /api/van-returns?status=&paymentStatus=&vanBranchId=&vehicleId=&from=&to= */
router.get("/", async (req, res) => {
  const q = req.query;
  const extra = {};
  // fix-rx: VOIDED = deleted returns (kept in the history)
  if (["IN_VAN", "RECEIVED", "VOIDED"].includes(String(q.status || "").toUpperCase())) extra.status = String(q.status).toUpperCase();
  if (["UNPAID", "PAID"].includes(String(q.paymentStatus || "").toUpperCase())) extra.paymentStatus = String(q.paymentStatus).toUpperCase();
  if (q.vanBranchId) extra.vanBranchId = String(q.vanBranchId);
  if (q.vehicleId) extra.vehicleId = String(q.vehicleId);
  if (q.from || q.to) {
    const dates = qatarRange(q, { defaultFrom: new Date(0) });
    if (!dates) throw vrError("تاريخ غير صالح", "Invalid dates");
    extra.collectedAt = { gte: dates.from, lt: dates.to };
  }
  const where = await scopedWhere(req, extra);
  if (extra.vanBranchId && where.vanBranchId !== extra.vanBranchId) where.vanBranchId = "__none__";
  const rows = await prisma.vanReturn.findMany({ where, include: SUMMARY_INCLUDE, orderBy: [{ collectedAt: "desc" }, { id: "desc" }], take: 500 });
  res.json(rows.map(returnSummary));
});

/** Payment proof (private): staff who may see the return; PDFs download, images show inline. */
router.get("/:id/proof", async (req, res) => {
  const row = await prisma.vanReturn.findFirst({ where: await scopedWhere(req, { id: String(req.params.id) }), select: { id: true, paymentProof: true } });
  const proof = row?.paymentProof;
  if (!proof) throw vrError("الإثبات غير موجود", "Payment proof not found", 404);
  let bytes = proof.content ? Buffer.from(proof.content) : null;
  if (!bytes && proof.storagePath) bytes = await downloadObject(VAN_RETURN_PROOFS_BUCKET, proof.storagePath);
  if (!bytes) throw vrError("الإثبات غير موجود", "Payment proof not found", 404);
  const pdf = proof.mime === "application/pdf";
  res.setHeader("Content-Type", pdf ? "application/pdf" : "image/webp");
  if (pdf) res.setHeader("Content-Disposition", contentDisposition(proof.fileName, "pdf"));
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.send(bytes);
});

router.get("/:id", async (req, res) => {
  const row = await prisma.vanReturn.findFirst({ where: await scopedWhere(req, { id: String(req.params.id) }), include: DETAIL_INCLUDE });
  if (!row) throw NOT_FOUND();
  const withCost = await hasModule(req, "finance", "view");
  res.json({ ...returnSummary(row), lines: row.lines.filter((l) => l.baseQty > 0).map((l) => lineOut(l, { withCost })) });
});

// ------------------------------------------------------------------ record

function collectedAtFrom(raw) {
  if (raw == null || String(raw).trim() === "") return new Date();
  const text = String(raw).trim();
  let at;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    // A past Qatar day is dated at noon; today keeps the time now.
    at = text === qatarDayKey(new Date()) ? new Date() : new Date(qatarDayStart(text).getTime() + 12 * 3600 * 1000);
  } else at = new Date(text);
  if (Number.isNaN(at.getTime())) throw vrError("تاريخ غير صالح", "Invalid dates");
  if (at.getTime() > Date.now() + 5 * 60 * 1000) throw vrError("لا يمكن أن يكون تاريخ الاستلام في المستقبل", "The return date cannot be in the future");
  return at;
}

/** Cash paid while the van's till session is open goes against that session (cash-up). */
async function openSessionFor(db, vanBranchId) {
  const session = await db.cashSession.findFirst({ where: { branchId: vanBranchId, closedAt: null }, select: { id: true } });
  return session?.id || null;
}

function paymentFields(raw) {
  const method = String(raw?.method || "").toUpperCase();
  if (!PAY_METHODS.includes(method)) throw vrError("اختر طريقة الدفع: نقداً أو تحويل بنكي", "Choose how the customer was paid: cash or bank transfer");
  const reference = raw?.reference != null && String(raw.reference).trim() ? String(raw.reference).trim().slice(0, 120) : null;
  return { method, reference };
}

/**
 * POST /api/van-returns
 * { vanBranchId, vehicleId?, customerId? | customerName?, customerPhone?, collectedByUserId?, collectedAt?,
 *   amountOwed (QAR), note?, lines: [{ productId, variantId?, unit, quantity, condition: GOOD|DAMAGED, photo?: { dataBase64 } }],
 *   payment?: { method: CASH|BANK, reference?, proof?: { dataBase64, fileName } } }
 * A bank payment needs a proof file (JPEG / PNG / WebP / PDF); for cash it is optional.
 * A DAMAGED line needs a photo. Nothing is added to sellable stock until the return is received.
 */
router.post("/", requireModule("returns", "create"), async (req, res) => {
  const orgId = req.user.organizationId;
  const body = req.body || {};
  const vanBranchId = String(body.vanBranchId || "");
  const van = vanBranchId ? await prisma.branch.findFirst({ where: { id: vanBranchId, organizationId: orgId }, select: { id: true, kind: true, isActive: true } }) : null;
  if (!van || van.kind !== "VAN" || van.isActive === false) throw vrError("اختر سيارة بيع نشطة", "Choose an active van");
  await assertVanAllowed(req, van.id);

  let vehicle = null;
  if (body.vehicleId === undefined) vehicle = await vehicleForBranch(prisma, orgId, van.id);
  else if (body.vehicleId) vehicle = await requireVehicle(prisma, orgId, body.vehicleId);

  let customer = null;
  if (body.customerId) {
    customer = await prisma.customer.findFirst({ where: { id: String(body.customerId), organizationId: orgId }, select: { id: true, name: true, phone: true } });
    if (!customer) throw vrError("العميل غير موجود", "Customer not found", 404);
  }
  const customerName = String(body.customerName || customer?.name || "").trim().slice(0, 160) || null;
  const customerPhone = String(body.customerPhone || customer?.phone || "").trim().slice(0, 40) || null;
  if (!customer && !customerName && !customerPhone) throw vrError("اختر العميل أو اكتب اسمه أو هاتفه", "Choose the customer or type a name or phone");

  // fix-rd: sales record the return; "collected by" defaults to the van's driver (else the recorder).
  let defaultCollector = req.user.sub;
  if (!body.collectedByUserId) {
    const vanStaff = await prisma.user.findMany({ where: { organizationId: orgId, active: true, branchId: van.id }, select: { id: true, role: true, branchId: true }, orderBy: { name: "asc" } });
    defaultCollector = vanDriverOf(vanStaff, van.id)?.id || req.user.sub;
  }
  const collector = await requireActiveStaff(prisma, orgId, body.collectedByUserId || defaultCollector);
  const collectedAt = collectedAtFrom(body.collectedAt);
  const amountOwed = body.amountOwed == null || String(body.amountOwed).trim() === "" ? 0 : requireDirhams(body.amountOwed, { allowZero: true }, "amount owed");
  const note = body.note != null && String(body.note).trim() ? String(body.note).trim().slice(0, 500) : null;
  const payment = body.payment && body.payment.method ? paymentFields(body.payment) : null;
  if (payment && amountOwed <= 0) throw vrError("لا يوجد مبلغ مستحق للعميل", "Nothing is owed to the customer");
  const proof = payment ? await readProof(body.payment.proof) : null;
  proofRequired(payment, proof);

  const rawLines = Array.isArray(body.lines) ? body.lines : [];
  const lines = await readStockLines(prisma, orgId, rawLines, {
    mergeKey: () => null,
    extra: (raw) => ({ condition: String(raw?.condition || "").toUpperCase(), photoRaw: raw?.photo || null }),
  });
  for (const line of lines) {
    if (!["GOOD", "DAMAGED"].includes(line.condition)) throw vrError(`اختر الحالة (سليم أو تالف): ${line.names.ar}`, `Choose the condition (good or damaged): ${line.names.en}`);
    if (line.product.takesStock === false) throw vrError(`هذا المنتج لا يُحفظ في المخزون: ${line.names.ar}`, `This product does not keep stock: ${line.names.en}`);
    if (line.condition === "DAMAGED" && !line.photoRaw) throw vrError(`البند التالف يحتاج صورة: ${line.names.ar}`, `A damaged line needs a photo: ${line.names.en}`, 400, "PHOTO_REQUIRED");
  }
  // Photos: checked and re-encoded before anything is saved.
  for (const line of lines) {
    line.photo = line.photoRaw ? await readPhoto(line.photoRaw) : null;
    if (line.condition === "DAMAGED" && !line.photo) throw vrError(`البند التالف يحتاج صورة: ${line.names.ar}`, `A damaged line needs a photo: ${line.names.en}`, 400, "PHOTO_REQUIRED");
  }
  const written = [];
  try {
    if (storageEnabled()) {
      for (const line of lines) {
        if (!line.photo) continue;
        const key = objectKey(orgId, "webp");
        await uploadObject(VAN_RETURN_PHOTOS_BUCKET, key, line.photo.buffer, "image/webp");
        written.push(key);
        line.photo.storagePath = key;
      }
    }
    const storedProof = await storeProof(orgId, proof);
    if (storedProof.key) written.push(["proof", storedProof.key]);
    const created = await prisma.$transaction(async (tx) => {
      const cashSessionId = payment?.method === "CASH" ? await openSessionFor(tx, van.id) : null;
      const row = await tx.vanReturn.create({
        data: {
          organizationId: orgId,
          vanBranchId: van.id,
          vehicleId: vehicle?.id || null,
          vehicleName: vehicle?.name || null,
          vehiclePlate: vehicle?.plate || null,
          customerId: customer?.id || null,
          customerName,
          customerPhone,
          collectedByUserId: collector.id,
          createdByUserId: req.user.sub,
          collectedAt,
          amountOwed,
          note,
          ...(payment
            ? { paymentStatus: "PAID", paidMethod: payment.method, paidReference: payment.reference, paidByUserId: req.user.sub, paidAt: new Date(), cashSessionId }
            : {}),
        },
      });
      if (storedProof.data) await tx.vanReturnPaymentProof.create({ data: { ...storedProof.data, vanReturnId: row.id } });
      for (const line of lines) {
        let photoId = null;
        if (line.photo) {
          const photo = await tx.vanReturnPhoto.create({
            data: {
              organizationId: orgId,
              vanReturnId: row.id,
              mime: "image/webp",
              size: line.photo.buffer.length,
              width: line.photo.width,
              height: line.photo.height,
              ...(line.photo.storagePath ? { storagePath: line.photo.storagePath } : { content: line.photo.buffer }),
            },
          });
          photoId = photo.id;
        }
        await tx.vanReturnLine.create({
          data: {
            vanReturnId: row.id,
            productId: line.productId,
            variantId: line.variantId,
            unit: line.unit,
            enteredQty: line.enteredQty,
            piecesPerCarton: line.piecesPerCarton,
            baseQty: line.baseQty,
            condition: line.condition,
            photoId,
          },
        });
      }
      await writeAudit({
        userId: req.user.sub, action: "VAN_RETURN_CREATE", entityType: "VanReturn", entityId: row.id, branchId: van.id,
        summary: `Van return ${row.reference}: ${lines.length} lines, owed ${fmt(amountOwed)}${payment ? `, paid ${payment.method}` : ""}`,
        meta: {
          customerId: customer?.id || null, customerName, collectedByUserId: collector.id, vehiclePlate: vehicle?.plate || null,
          lines: lines.map((l) => ({ productId: l.productId, variantId: l.variantId, unit: l.unit, enteredQty: l.enteredQty, baseQty: l.baseQty, condition: l.condition })),
          payment: payment ? { ...payment, cashSessionId } : null,
        },
      }, tx);
      return row;
    });
    const full = await prisma.vanReturn.findUnique({ where: { id: created.id }, include: DETAIL_INCLUDE });
    res.status(201).json({ ...returnSummary(full), lines: full.lines.map((l) => lineOut(l)) });
  } catch (e) {
    await removeObjects(VAN_RETURN_PHOTOS_BUCKET, written.filter((k) => typeof k === "string"));
    await removeObjects(VAN_RETURN_PROOFS_BUCKET, written.filter((k) => Array.isArray(k)).map((k) => k[1]));
    throw e;
  }
});

// ------------------------------------------------------------------ pay

/** Mark the money owed as paid back. Body: { version, method: CASH|BANK, reference?, proof?: { dataBase64, fileName } } — proof required for BANK. */
// fix-rd: paying the customer back is for sales / the accountant (returns → refund), never the driver.
router.post("/:id/pay", requireModule("returns", "refund"), async (req, res) => {
  const version = requireVersion(req);
  const row = await prisma.vanReturn.findFirst({ where: await scopedWhere(req, { id: String(req.params.id) }) });
  if (!row) throw NOT_FOUND();
  if (row.status === "VOIDED") throw VOIDED_ERR();
  if (row.paymentStatus === "PAID") throw vrError("تم دفع هذا المرتجع من قبل", "This return was already paid", 409, "ALREADY_PAID");
  if (row.amountOwed <= 0) throw vrError("لا يوجد مبلغ مستحق للعميل", "Nothing is owed to the customer");
  const payment = paymentFields(req.body);
  const proof = await readProof(req.body?.proof);
  proofRequired(payment, proof);
  const storedProof = await storeProof(req.user.organizationId, proof);
  let saved;
  try {
    saved = await prisma.$transaction(async (tx) => {
      if (storedProof.data) await tx.vanReturnPaymentProof.create({ data: { ...storedProof.data, vanReturnId: row.id } });
      const cashSessionId = payment.method === "CASH" ? await openSessionFor(tx, row.vanBranchId) : null;
      const updated = await versionedUpdate(tx, "vanReturn", {
        id: row.id, version, where: { paymentStatus: "UNPAID" },
        // fix-rx: once a return was re-posted after an edit, every later change re-posts it (REV:n)
        data: { paymentStatus: "PAID", paidMethod: payment.method, paidReference: payment.reference, paidByUserId: req.user.sub, paidAt: new Date(), cashSessionId, ...(row.glRevision > 0 ? { glRevision: { increment: 1 } } : {}) },
        include: DETAIL_INCLUDE,
      });
      await writeAudit({
        userId: req.user.sub, action: "VAN_RETURN_PAY", entityType: "VanReturn", entityId: row.id, branchId: row.vanBranchId,
        summary: `Van return ${row.reference} paid ${fmt(row.amountOwed)} by ${payment.method}`,
        meta: { ...payment, amount: fmt(row.amountOwed), cashSessionId, proof: storedProof.data ? { fileName: storedProof.data.fileName, mime: storedProof.data.mime } : null },
      }, tx);
      return updated;
    });
  } catch (e) {
    if (storedProof.key) await removeObjects(VAN_RETURN_PROOFS_BUCKET, [storedProof.key]);
    throw e;
  }
  res.json({ ...returnSummary(saved), lines: saved.lines.filter((l) => l.baseQty > 0).map((l) => lineOut(l)) });
});

// ------------------------------------------------------------------ receive

/**
 * Convert into a warehouse return ("Move to warehouse" on the driver dashboard).
 * Body: { version, branchId? (default: first warehouse, else the main location), broughtBackByUserId? }
 * fix-rd: staff whose location is a van (drivers) only receive their own van's returns (403 for
 * another van), and they are recorded as both brought back by and received by.
 * GOOD lines → RETURN movement into that location at its unit cost (else product cost).
 * DAMAGED lines → DamagedStock (HELD), never sellable.
 */
router.post("/:id/receive", requireModule("returns", "edit"), async (req, res) => {
  const version = requireVersion(req);
  const orgId = req.user.organizationId;
  const row = await prisma.vanReturn.findFirst({
    where: { organizationId: orgId, id: String(req.params.id) },
    include: { lines: { include: { product: { select: { id: true, name: true, nameEn: true, sellBy: true, cost: true } }, variant: { select: { cost: true } } } } },
  });
  if (!row) throw NOT_FOUND();
  await assertVanAllowed(req, row.vanBranchId);
  const vanBound = Boolean(await ownVan(req));
  if (row.status === "VOIDED") throw VOIDED_ERR();
  if (row.status !== "IN_VAN") throw vrError("تم استلام هذا المرتجع من قبل", "This return was already received", 409, "ALREADY_RECEIVED");
  let branch;
  if (req.body?.branchId) {
    branch = await prisma.branch.findFirst({ where: { id: String(req.body.branchId), organizationId: orgId }, select: { id: true, kind: true, isActive: true } });
  } else {
    branch = await prisma.branch.findFirst({ where: { organizationId: orgId, kind: "WAREHOUSE", isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true, kind: true, isActive: true } });
    if (!branch) branch = await prisma.branch.findFirst({ where: { organizationId: orgId, isMain: true, isActive: true }, select: { id: true, kind: true, isActive: true } });
  }
  if (!branch || branch.isActive === false || branch.kind === "VAN") throw vrError("اختر المستودع أو الموقع المستلم", "Choose the warehouse or location receiving it");
  const broughtBack = await requireActiveStaff(prisma, orgId, vanBound ? req.user.sub : req.body?.broughtBackByUserId || row.collectedByUserId);

  try {
    const saved = await prisma.$transaction(async (tx) => {
      const updated = await versionedUpdate(tx, "vanReturn", {
        id: row.id, version, where: { status: "IN_VAN" },
        data: { status: "RECEIVED", receivedBranchId: branch.id, receivedAt: new Date(), broughtBackByUserId: broughtBack.id, receivedByUserId: req.user.sub, ...(row.glRevision > 0 ? { glRevision: { increment: 1 } } : {}) },
      });
      // Lock the receiving balance rows in the shared fixed order (no deadlock with the till).
      const keys = new Map();
      for (const line of row.lines) {
        const key = stockRowKey({ productId: line.productId, variantId: line.variantId, branchId: branch.id });
        if (!keys.has(key) && line.condition === "GOOD") keys.set(key, { productId: line.productId, variantId: line.variantId, branchId: branch.id });
      }
      const locked = new Map();
      for (const key of [...keys.keys()].sort()) locked.set(key, await lockStockRow(tx, keys.get(key)));
      const costAt = async (line) => {
        const key = stockRowKey({ productId: line.productId, variantId: line.variantId, branchId: branch.id });
        let cost = locked.get(key)?.unitCost;
        if (cost == null && !locked.has(key)) {
          const found = line.variantId
            ? await tx.variantStock.findUnique({ where: { variantId_branchId: { variantId: line.variantId, branchId: branch.id } }, select: { unitCost: true } })
            : await tx.inventory.findUnique({ where: { productId_branchId: { productId: line.productId, branchId: branch.id } }, select: { unitCost: true } });
          cost = found?.unitCost;
        }
        // fix-pp: the variant's purchase price first, then the product's.
        if (cost == null) cost = line.variant?.cost ?? line.product.cost;
        return cost == null ? null : Number(cost);
      };
      const moved = [];
      for (const line of row.lines) {
        const unitCost = await costAt(line);
        // Weight goods: grams × cost per kg / 1000.
        const costAmount = unitCost != null ? lineAmount(unitCost, line.baseQty, line.product.sellBy) : 0;
        await tx.vanReturnLine.update({ where: { id: line.id }, data: { unitCost, costAmount } });
        if (line.condition === "GOOD") {
          const r = await moveStock(tx, {
            orgId, userId: req.user.sub, productId: line.productId, variantId: line.variantId, branchId: branch.id,
            delta: line.baseQty, reason: "RETURN", note: `Van return ${row.reference}`, vanReturnId: row.id, receiptUnitCost: unitCost,
          });
          moved.push({ lineId: line.id, before: r.before, after: r.after });
        } else {
          await tx.damagedStock.create({
            data: {
              organizationId: orgId, vanReturnId: row.id, vanReturnLineId: line.id, branchId: branch.id,
              productId: line.productId, variantId: line.variantId, quantity: line.baseQty, unitCost, costAmount, photoId: line.photoId,
            },
          });
        }
      }
      await writeAudit({
        userId: req.user.sub, action: "VAN_RETURN_RECEIVE", entityType: "VanReturn", entityId: row.id, branchId: branch.id,
        summary: `Van return ${row.reference} received: ${row.lines.filter((l) => l.condition === "GOOD").length} good, ${row.lines.filter((l) => l.condition === "DAMAGED").length} damaged`,
        meta: { vanBranchId: row.vanBranchId, receivedBranchId: branch.id, broughtBackByUserId: broughtBack.id, moved },
      }, tx);
      return updated;
    });
    const full = await prisma.vanReturn.findUnique({ where: { id: saved.id }, include: DETAIL_INCLUDE });
    res.json({ ...returnSummary(full), lines: full.lines.map((l) => lineOut(l)) });
  } catch (e) {
    if (isDeadlockError(e)) return res.status(409).json(BUSY_RETRY);
    throw e;
  }
});

// ------------------------------------------------------------------ fix-rx: edit / delete (void)

const REASON_REQUIRED = () => vrError("اكتب السبب (3 أحرف على الأقل)", "Write the reason (at least 3 characters)", 400, "REASON_REQUIRED");

function readReason(body) {
  const reason = String(body?.reason ?? "").trim().slice(0, 500);
  if (reason.length < 3) throw REASON_REQUIRED();
  return reason;
}

/**
 * Who may change or delete a return:
 *  - still in the van (IN_VAN): returns → create; staff whose location is a van only their own
 *    (recorded or collected by them) and only for their van;
 *  - received at the warehouse: returns → delete ("change or delete after receipt": the owner, the
 *    supervisor, or whoever the owner gives it to), never van staff;
 *  - anything touching the money paid back: also returns → refund.
 */
async function assertCanChange(req, row, { money = false } = {}) {
  if (row.status === "VOIDED") throw VOIDED_ERR();
  const own = await ownVan(req);
  if (own && own !== row.vanBranchId) throw vrError("هذا المرتجع لسيارة أخرى", "This return belongs to another van", 403, "FORBIDDEN");
  if (row.status === "IN_VAN") {
    if (!(await hasModule(req, "returns", "create"))) throw vrError("لا تملك صلاحية تعديل المرتجعات", "You do not have the right to change van returns", 403, "FORBIDDEN");
    if (own && row.createdByUserId !== req.user.sub && row.collectedByUserId !== req.user.sub) {
      throw vrError("يمكنك تعديل أو حذف مرتجعاتك فقط", "You can only change or delete your own returns", 403, "FORBIDDEN");
    }
  } else {
    if (own) throw vrError("تم استلام هذا المرتجع في المستودع: يعدّله المكتب فقط", "This return was already received at the warehouse: only the office can change it now", 403, "FORBIDDEN");
    if (!(await hasModule(req, "returns", "delete"))) {
      throw vrError("تم استلام هذا المرتجع: تعديله أو حذفه يحتاج صلاحية «تعديل أو حذف مرتجع بعد استلامه»", "This return was already received: changing or deleting it needs the right “Change or delete a return after it was received”", 403, "FORBIDDEN");
    }
  }
  if (money && !(await hasModule(req, "returns", "refund"))) {
    throw vrError("تغيير الدفع للعميل يحتاج صلاحية «دفع المبلغ للعميل»", "Changing the payment to the customer needs the right “Pay the customer back”", 403, "FORBIDDEN");
  }
}

/** Cash paid from a till session that is already cashed up cannot be changed or taken back. */
async function assertCashNotClosed(db, row) {
  if (row.paymentStatus !== "PAID" || row.paidMethod !== "CASH" || !row.cashSessionId) return;
  const session = await db.cashSession.findUnique({ where: { id: row.cashSessionId }, select: { closedAt: true } });
  if (session?.closedAt) {
    throw vrError(
      "دُفع هذا المبلغ نقداً من وردية صندوق أُغلقت (تم الجرد): لا يمكن تغيير الدفع أو المبلغ أو حذفه الآن",
      "This money was paid in cash from a till session that is already closed (cashed up): the payment, the amount and the return can no longer be changed or deleted",
      409,
      "CASH_SESSION_CLOSED",
    );
  }
}

const RESOLVED_LINE = (name) =>
  vrError(
    `البضاعة التالفة «${name.ar}» شُطبت أو بيعت من قبل المالك: لا يمكن تغيير هذا البند`,
    `The damaged goods “${name.en}” were already written off or sold by the owner: this line cannot be changed`,
    409,
    "DAMAGED_RESOLVED",
  );

function lineNamesOf(line) {
  const p = line.product || {};
  const v = line.variant;
  const ar = `${p.name || ""}${v ? ` (${v.label || v.labelEn || ""})` : ""}`;
  const en = `${p.nameEn || p.name || ""}${v ? ` (${v.labelEn || v.label || ""})` : ""}`;
  return { ar, en };
}

const EDIT_INCLUDE = {
  paymentProof: { select: { id: true, storagePath: true, fileName: true } },
  lines: {
    include: {
      product: { select: { id: true, name: true, nameEn: true, sellBy: true, cost: true } },
      variant: { select: { id: true, label: true, labelEn: true, cost: true } },
      damagedStock: { select: { id: true, status: true } },
    },
    orderBy: { id: "asc" },
  },
};

/** Takes stock back out of the receiving location; a friendly refusal when it was sold / moved since. */
async function takeBack(tx, { req, row, branchId, line, qty, note, reason }) {
  try {
    return await moveStock(tx, { orgId: req.user.organizationId, userId: req.user.sub, productId: line.productId, variantId: line.variantId, branchId, delta: -qty, reason, note, vanReturnId: row.id });
  } catch (e) {
    if (e?.errorEn === "Not enough stock at this location") {
      const n = lineNamesOf(line);
      throw vrError(
        `لا يكفي مخزون «${n.ar}» في موقع الاستلام لإرجاعه: بيع جزء منه أو نُقل. سجّل تعديل مخزون بدلاً من ذلك`,
        `There is not enough “${n.en}” left at the receiving location to take it back: some of it was sold or moved since. Record a stock adjustment instead`,
        409,
        "STOCK_GONE",
      );
    }
    throw e;
  }
}

/**
 * PATCH /api/van-returns/:id — change a return, with a reason. Body:
 *   { version, reason, customerName?, customerPhone?, note?, amountOwed?,
 *     lines?: [{ id?, productId, variantId?, unit, quantity, condition, photo? }]   (the full new list),
 *     payment?: { method: NONE|CASH|BANK, reference?, proof? } }
 * Still in the van: everything changes freely. Received: good-quantity changes move stock in / out of
 * the receiving location (ledger), damaged lines update their held damaged stock, costs are taken
 * from the receipt; written-off / sold damaged goods, stock already sold, and cash from a closed
 * till session are refused with the reason. Journals are reversed and posted again (REV:n).
 */
router.patch("/:id", async (req, res) => {
  const version = requireVersion(req);
  const orgId = req.user.organizationId;
  const body = req.body || {};
  const reason = readReason(body);
  const row = await prisma.vanReturn.findFirst({ where: { organizationId: orgId, id: String(req.params.id) }, include: EDIT_INCLUDE });
  if (!row) throw NOT_FOUND();
  const amountOwed = body.amountOwed === undefined ? row.amountOwed : String(body.amountOwed).trim() === "" ? 0 : requireDirhams(body.amountOwed, { allowZero: true }, "amount owed");
  const payMethod = body.payment && body.payment.method ? String(body.payment.method).toUpperCase() : null;
  if (payMethod && !["NONE", "CASH", "BANK"].includes(payMethod)) throw vrError("اختر طريقة الدفع: نقداً أو تحويل بنكي", "Choose how the customer was paid: cash or bank transfer");
  const wasPaid = row.paymentStatus === "PAID";
  const willPay = payMethod ? payMethod !== "NONE" : wasPaid;
  const newMethod = payMethod && payMethod !== "NONE" ? payMethod : wasPaid && !payMethod ? row.paidMethod : null;
  const payRef = body.payment && body.payment.reference !== undefined ? (String(body.payment.reference || "").trim().slice(0, 120) || null) : wasPaid ? row.paidReference : null;
  const moneyChanged = amountOwed !== row.amountOwed || (payMethod != null && (payMethod === "NONE" ? wasPaid : !wasPaid || payMethod !== row.paidMethod || payRef !== row.paidReference)) || Boolean(body.payment?.proof);
  await assertCanChange(req, row, { money: moneyChanged && (wasPaid || willPay) });
  assertVersion(row, version);
  if (moneyChanged && wasPaid) await assertCashNotClosed(prisma, row);
  if (willPay && amountOwed <= 0) throw vrError("لا يوجد مبلغ مستحق للعميل: اجعل الدفع «غير مدفوع»", "Nothing is owed to the customer: set the payment to “not paid”", 400, "NOTHING_OWED");
  const proof = body.payment?.proof ? await readProof(body.payment.proof) : null;
  if (willPay && newMethod === "BANK" && !proof && !(row.paymentProof && wasPaid && row.paidMethod === "BANK")) {
    throw vrError("أرفق إثبات التحويل البنكي (صورة أو PDF)", "Attach the bank transfer proof (an image or a PDF)", 400, "PROOF_REQUIRED");
  }

  // ---- new line list (optional)
  let next = null;
  if (body.lines !== undefined) {
    const raw = Array.isArray(body.lines) ? body.lines : [];
    const parsed = await readStockLines(prisma, orgId, raw, {
      mergeKey: () => null,
      extra: (r) => ({ id: r?.id ? String(r.id) : null, condition: String(r?.condition || "").toUpperCase(), photoRaw: r?.photo || null }),
    });
    const byId = new Map(row.lines.map((l) => [l.id, l]));
    const seen = new Set();
    for (const line of parsed) {
      if (!["GOOD", "DAMAGED"].includes(line.condition)) throw vrError(`اختر الحالة (سليم أو تالف): ${line.names.ar}`, `Choose the condition (good or damaged): ${line.names.en}`);
      if (line.product.takesStock === false) throw vrError(`هذا المنتج لا يُحفظ في المخزون: ${line.names.ar}`, `This product does not keep stock: ${line.names.en}`);
      const old = line.id ? byId.get(line.id) : null;
      // A line keeps its id only for the same product / variant; anything else is a new line.
      line.old = old && old.productId === line.productId && (old.variantId || null) === (line.variantId || null) && !seen.has(old.id) ? old : null;
      if (line.old) seen.add(line.old.id);
      line.photo = line.photoRaw ? await readPhoto(line.photoRaw) : null;
      if (line.condition === "DAMAGED" && !line.photo && !line.old?.photoId) {
        throw vrError(`البند التالف يحتاج صورة: ${line.names.ar}`, `A damaged line needs a photo: ${line.names.en}`, 400, "PHOTO_REQUIRED");
      }
    }
    next = { lines: parsed, removed: row.lines.filter((l) => l.baseQty > 0 && !seen.has(l.id)) };
  }

  const received = row.status === "RECEIVED";
  // Lines whose damaged goods the owner already dealt with cannot change.
  if (next && received) {
    for (const l of next.removed) if (l.damagedStock && l.damagedStock.status !== "HELD" && l.damagedStock.status !== "VOIDED") throw RESOLVED_LINE(lineNamesOf(l));
    for (const line of next.lines) {
      const o = line.old;
      if (!o?.damagedStock || ["HELD", "VOIDED"].includes(o.damagedStock.status)) continue;
      if (o.baseQty !== line.baseQty || o.condition !== line.condition) throw RESOLVED_LINE(lineNamesOf(o));
    }
  }

  const customerName = body.customerName !== undefined ? String(body.customerName || "").trim().slice(0, 160) || null : row.customerName;
  const customerPhone = body.customerPhone !== undefined ? String(body.customerPhone || "").trim().slice(0, 40) || null : row.customerPhone;
  if (!row.customerId && !customerName && !customerPhone) throw vrError("اختر العميل أو اكتب اسمه أو هاتفه", "Choose the customer or type a name or phone");
  const note = body.note !== undefined ? (String(body.note || "").trim().slice(0, 500) || null) : row.note;

  const before = {
    amountOwed: fmt(row.amountOwed), customerName: row.customerName, customerPhone: row.customerPhone, note: row.note,
    payment: wasPaid ? { method: row.paidMethod, reference: row.paidReference } : null,
    lines: row.lines.filter((l) => l.baseQty > 0).map((l) => ({ id: l.id, productId: l.productId, variantId: l.variantId, unit: l.unit, enteredQty: Number(l.enteredQty), baseQty: l.baseQty, condition: l.condition })),
  };
  const linesChanged = Boolean(next) && (next.removed.length > 0 || next.lines.some((l) => !l.old || l.old.baseQty !== l.baseQty || l.old.condition !== l.condition || l.old.unit !== l.unit || Boolean(l.photo)));
  const otherChanged = customerName !== row.customerName || customerPhone !== row.customerPhone || note !== row.note;
  if (!linesChanged && !moneyChanged && !otherChanged) throw vrError("لا يوجد تغيير للحفظ", "Nothing was changed", 400, "NO_CHANGE");

  const written = [];
  let oldProofKey = null;
  try {
    // Photos and the proof are stored before the transaction (removed again if it fails).
    if (next && storageEnabled()) {
      for (const line of next.lines) {
        if (!line.photo) continue;
        const key = objectKey(orgId, "webp");
        await uploadObject(VAN_RETURN_PHOTOS_BUCKET, key, line.photo.buffer, "image/webp");
        written.push(["photo", key]);
        line.photo.storagePath = key;
      }
    }
    const storedProof = await storeProof(orgId, proof);
    if (storedProof.key) written.push(["proof", storedProof.key]);

    const moved = [];
    await prisma.$transaction(async (tx) => {
      const branchId = row.receivedBranchId;
      if (next) {
        // Received: lock the receiving balance rows in the shared order first (no deadlock with the till).
        const costOf = new Map();
        if (received) {
          const keys = new Map();
          for (const line of [...next.lines, ...next.removed]) keys.set(stockRowKey({ productId: line.productId, variantId: line.variantId, branchId }), { productId: line.productId, variantId: line.variantId, branchId });
          for (const key of [...keys.keys()].sort()) costOf.set(key, await lockStockRow(tx, keys.get(key)));
        }
        // Cost of a line: the cost taken at receipt; a new line the location's unit cost, else the
        // variant's then the product's purchase price (as at receipt).
        const costAt = async (line) => {
          if (line.old?.unitCost != null) return line.old.unitCost;
          const lockedRow = costOf.get(stockRowKey({ productId: line.productId, variantId: line.variantId, branchId }));
          if (lockedRow?.unitCost != null) return Number(lockedRow.unitCost);
          if (line.variantId) {
            const v = await tx.productVariant.findUnique({ where: { id: line.variantId }, select: { cost: true } });
            if (v?.cost != null) return Number(v.cost);
          }
          return line.product.cost != null ? Number(line.product.cost) : null;
        };
        const photoFor = async (line) => {
          if (!line.photo) return line.old?.photoId || null;
          const ph = await tx.vanReturnPhoto.create({
            data: {
              organizationId: orgId, vanReturnId: row.id, mime: "image/webp", size: line.photo.buffer.length, width: line.photo.width, height: line.photo.height,
              ...(line.photo.storagePath ? { storagePath: line.photo.storagePath } : { content: line.photo.buffer }),
            },
          });
          return ph.id;
        };
        const note2 = `Van return ${row.reference} changed: ${reason}`.slice(0, 500);
        /** Stock and damaged stock for one line going from (oldGood, oldDamaged) to the new state. */
        const settle = async (line, { qty, condition, unitCost, costAmount, photoId, lineId, old }) => {
          if (!received) return;
          const goodOld = old && old.condition === "GOOD" ? old.baseQty : 0;
          const goodNew = condition === "GOOD" ? qty : 0;
          const delta = goodNew - goodOld;
          if (delta > 0) {
            const r = await moveStock(tx, { orgId, userId: req.user.sub, productId: line.productId, variantId: line.variantId, branchId, delta, reason: "RETURN", note: note2, vanReturnId: row.id, receiptUnitCost: unitCost });
            moved.push({ lineId, delta, before: r.before, after: r.after });
          } else if (delta < 0) {
            const r = await takeBack(tx, { req, row, branchId, line: old || line, qty: -delta, note: note2, reason: "CANCEL" });
            moved.push({ lineId, delta, before: r.before, after: r.after });
          }
          const ds = old?.damagedStock || null;
          if (condition === "DAMAGED" && qty > 0) {
            if (ds) await tx.damagedStock.update({ where: { id: ds.id }, data: { status: "HELD", quantity: qty, unitCost, costAmount, photoId } });
            else {
              await tx.damagedStock.create({
                data: { organizationId: orgId, vanReturnId: row.id, vanReturnLineId: lineId, branchId, productId: line.productId, variantId: line.variantId || null, quantity: qty, unitCost, costAmount, photoId },
              });
            }
          } else if (ds && ds.status === "HELD") {
            await tx.damagedStock.update({ where: { id: ds.id }, data: { status: "VOIDED", resolveNote: note2 } });
          }
        };
        for (const old of next.removed) {
          if (received) {
            // Kept at quantity 0 after receipt: its damaged stock and movements point to it.
            await settle(old, { qty: 0, condition: old.condition, unitCost: old.unitCost, costAmount: 0, photoId: old.photoId, lineId: old.id, old });
            await tx.vanReturnLine.update({ where: { id: old.id }, data: { enteredQty: 0, baseQty: 0, costAmount: 0 } });
          } else {
            await tx.vanReturnLine.delete({ where: { id: old.id } });
          }
        }
        for (const line of next.lines) {
          const photoId = line.condition === "DAMAGED" ? await photoFor(line) : line.old?.photoId || null;
          const unitCost = received ? await costAt(line) : null;
          const costAmount = received ? (unitCost != null ? lineAmount(unitCost, line.baseQty, line.product.sellBy) : 0) : null;
          const data = { unit: line.unit, enteredQty: line.enteredQty, piecesPerCarton: line.piecesPerCarton, baseQty: line.baseQty, condition: line.condition, photoId, ...(received ? { unitCost, costAmount } : {}) };
          let lineId;
          if (line.old) {
            await tx.vanReturnLine.update({ where: { id: line.old.id }, data });
            lineId = line.old.id;
          } else {
            const created = await tx.vanReturnLine.create({ data: { vanReturnId: row.id, productId: line.productId, variantId: line.variantId, ...data } });
            lineId = created.id;
          }
          await settle(line, { qty: line.baseQty, condition: line.condition, unitCost, costAmount, photoId, lineId, old: line.old });
        }
      }

      // ---- money
      const pay = {};
      if (payMethod === "NONE" && wasPaid) {
        Object.assign(pay, { paymentStatus: "UNPAID", paidMethod: null, paidReference: null, paidByUserId: null, paidAt: null, cashSessionId: null });
      } else if (willPay) {
        const cashSessionId = newMethod === "CASH" ? (wasPaid && row.paidMethod === "CASH" ? row.cashSessionId : await openSessionFor(tx, row.vanBranchId)) : null;
        Object.assign(pay, {
          paymentStatus: "PAID", paidMethod: newMethod, paidReference: payRef, cashSessionId,
          ...(wasPaid ? {} : { paidByUserId: req.user.sub, paidAt: new Date() }),
        });
      }
      if (storedProof.data) {
        if (row.paymentProof) {
          oldProofKey = row.paymentProof.storagePath || null;
          await tx.vanReturnPaymentProof.update({ where: { id: row.paymentProof.id }, data: { fileName: storedProof.data.fileName, mime: storedProof.data.mime, size: storedProof.data.size, content: storedProof.data.content || null, storagePath: storedProof.data.storagePath || null, createdAt: new Date() } });
        } else await tx.vanReturnPaymentProof.create({ data: { ...storedProof.data, vanReturnId: row.id } });
      }
      // Posted figures changed → reverse the journals and post the return again (REV:n).
      const posted = received || wasPaid || willPay;
      const glBump = posted && (linesChanged || moneyChanged);
      await versionedUpdate(tx, "vanReturn", {
        id: row.id, version, where: { status: row.status },
        data: {
          amountOwed, customerName, customerPhone, note, ...pay,
          editedAt: new Date(), editCount: { increment: 1 },
          ...(glBump ? { glRevision: { increment: 1 } } : {}),
        },
      });
      const after = await tx.vanReturn.findUnique({ where: { id: row.id }, include: { lines: { orderBy: { id: "asc" } } } });
      await writeAudit({
        userId: req.user.sub, action: "VAN_RETURN_EDIT", entityType: "VanReturn", entityId: row.id, branchId: received ? row.receivedBranchId : row.vanBranchId,
        summary: `Van return ${row.reference} changed (${row.status}): ${reason}`.slice(0, 500),
        meta: {
          reason, status: row.status,
          before,
          after: {
            amountOwed: fmt(after.amountOwed), customerName: after.customerName, customerPhone: after.customerPhone, note: after.note,
            payment: after.paymentStatus === "PAID" ? { method: after.paidMethod, reference: after.paidReference, cashSessionId: after.cashSessionId } : null,
            lines: after.lines.filter((l) => l.baseQty > 0).map((l) => ({ id: l.id, productId: l.productId, variantId: l.variantId, unit: l.unit, enteredQty: Number(l.enteredQty), baseQty: l.baseQty, condition: l.condition, costAmount: l.costAmount == null ? null : fmt(l.costAmount) })),
          },
          stock: moved,
          proof: storedProof.data ? { fileName: storedProof.data.fileName, mime: storedProof.data.mime, replaced: Boolean(row.paymentProof) } : null,
          glRevision: glBump ? row.glRevision + 1 : row.glRevision,
        },
      }, tx);
    }, { maxWait: 10000, timeout: 30000 });
    if (oldProofKey) await removeObjects(VAN_RETURN_PROOFS_BUCKET, [oldProofKey]);
  } catch (e) {
    await removeObjects(VAN_RETURN_PHOTOS_BUCKET, written.filter((k) => k[0] === "photo").map((k) => k[1]));
    await removeObjects(VAN_RETURN_PROOFS_BUCKET, written.filter((k) => k[0] === "proof").map((k) => k[1]));
    if (isDeadlockError(e)) return res.status(409).json(BUSY_RETRY);
    throw e;
  }
  const full = await prisma.vanReturn.findUnique({ where: { id: row.id }, include: DETAIL_INCLUDE });
  const withCost = await hasModule(req, "finance", "view");
  res.json({ ...returnSummary(full), lines: full.lines.filter((l) => l.baseQty > 0).map((l) => lineOut(l, { withCost })) });
});

/**
 * POST /api/van-returns/:id/void { version, reason } — delete a return. Never a hard delete: the
 * return stays in the history as "Deleted" (status VOIDED) with who, when and why. Received good
 * lines are taken back out of the receiving location (ledger, CANCEL), held damaged stock is
 * cancelled, the money paid back no longer counts (cash-up and Finance), the payment proof stays
 * attached as evidence, and the journals are reversed (event VOID).
 */
router.post("/:id/void", async (req, res) => {
  const version = requireVersion(req);
  const orgId = req.user.organizationId;
  const reason = readReason(req.body);
  const row = await prisma.vanReturn.findFirst({ where: { organizationId: orgId, id: String(req.params.id) }, include: EDIT_INCLUDE });
  if (!row) throw NOT_FOUND();
  const paid = row.paymentStatus === "PAID";
  await assertCanChange(req, row, { money: paid });
  assertVersion(row, version);
  if (paid) await assertCashNotClosed(prisma, row);
  const received = row.status === "RECEIVED";
  if (received) {
    for (const l of row.lines) if (l.baseQty > 0 && l.damagedStock && !["HELD", "VOIDED"].includes(l.damagedStock.status)) throw RESOLVED_LINE(lineNamesOf(l));
  }
  try {
    const moved = [];
    await prisma.$transaction(async (tx) => {
      const note = `Van return ${row.reference} deleted: ${reason}`.slice(0, 500);
      if (received) {
        const goods = row.lines.filter((l) => l.condition === "GOOD" && l.baseQty > 0);
        const keys = [...new Set(goods.map((l) => stockRowKey({ productId: l.productId, variantId: l.variantId, branchId: row.receivedBranchId })))].sort();
        const byKey = new Map(goods.map((l) => [stockRowKey({ productId: l.productId, variantId: l.variantId, branchId: row.receivedBranchId }), l]));
        for (const key of keys) {
          const l = byKey.get(key);
          await lockStockRow(tx, { productId: l.productId, variantId: l.variantId, branchId: row.receivedBranchId });
        }
        for (const l of goods) {
          const r = await takeBack(tx, { req, row, branchId: row.receivedBranchId, line: l, qty: l.baseQty, note, reason: "CANCEL" });
          moved.push({ lineId: l.id, delta: -l.baseQty, before: r.before, after: r.after });
        }
        for (const l of row.lines) {
          if (l.damagedStock?.status === "HELD") await tx.damagedStock.update({ where: { id: l.damagedStock.id }, data: { status: "VOIDED", resolveNote: note } });
        }
      }
      await versionedUpdate(tx, "vanReturn", {
        id: row.id, version, where: { status: row.status },
        data: { status: "VOIDED", voidedAt: new Date(), voidedByUserId: req.user.sub, voidReason: reason, voidedFromStatus: row.status },
      });
      await writeAudit({
        userId: req.user.sub, action: "VAN_RETURN_VOID", entityType: "VanReturn", entityId: row.id, branchId: received ? row.receivedBranchId : row.vanBranchId,
        summary: `Van return ${row.reference} deleted (${row.status}${paid ? `, paid ${row.paidMethod} ${fmt(row.amountOwed)}` : ""}): ${reason}`.slice(0, 500),
        meta: {
          reason, fromStatus: row.status, amountOwed: fmt(row.amountOwed),
          payment: paid ? { method: row.paidMethod, reference: row.paidReference, cashSessionId: row.cashSessionId, proof: row.paymentProof?.fileName || null } : null,
          stock: moved,
          damagedCancelled: row.lines.filter((l) => l.damagedStock?.status === "HELD").map((l) => l.damagedStock.id),
        },
      }, tx);
    }, { maxWait: 10000, timeout: 30000 });
  } catch (e) {
    if (isDeadlockError(e)) return res.status(409).json(BUSY_RETRY);
    throw e;
  }
  const full = await prisma.vanReturn.findUnique({ where: { id: row.id }, include: DETAIL_INCLUDE });
  res.json({ ...returnSummary(full), lines: full.lines.filter((l) => l.baseQty > 0).map((l) => lineOut(l)) });
});

/** GET /api/van-returns/:id/history — the changes of one return (audit: created, changed, paid, received, deleted). */
router.get("/:id/history", async (req, res) => {
  const row = await prisma.vanReturn.findFirst({ where: await scopedWhere(req, { id: String(req.params.id) }), select: { id: true } });
  if (!row) throw NOT_FOUND();
  const rows = await prisma.auditLog.findMany({
    where: { entityType: "VanReturn", entityId: row.id, action: { in: ["VAN_RETURN_CREATE", "VAN_RETURN_EDIT", "VAN_RETURN_PAY", "VAN_RETURN_RECEIVE", "VAN_RETURN_VOID"] } },
    orderBy: { createdAt: "asc" },
    take: 200,
    select: { id: true, action: true, createdAt: true, meta: true, user: { select: { id: true, name: true, nameEn: true } } },
  });
  const reasonOf = (meta) => {
    try {
      const m = typeof meta === "string" ? JSON.parse(meta) : meta;
      return m?.reason || null;
    } catch {
      return null;
    }
  };
  res.json(rows.map((a) => ({ id: a.id, action: a.action, at: a.createdAt, by: a.user, reason: reasonOf(a.meta) })));
});

export default router;
