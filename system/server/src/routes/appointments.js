import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { authMiddleware, requireModule, requirePermission } from "../middleware/auth.js";
import { findBranchInOrg } from "../lib/orgScope.js";
import { claimSlot, qatarDateTime, qatarDayBounds, qatarParts, qatarToday, slotTaken } from "../lib/groomingSlots.js";
import { d, fmt, toDirhams } from "../lib/money.js";
import { toApi } from "../lib/moneyFields.js";
import { LOCK_TX, acceptReviewPayments, lockParent, paymentTotals, refundParent, rejectReviewPayments, statusError } from "../lib/payments.js";
import { writeAudit } from "../lib/auditLog.js";
import { checkGatewayPayment } from "../lib/paymentLookup.js";
import { assertVersion, clientVersion, isStaleEditError, requireVersion, staleEditError, versionedUpdate } from "../lib/recordVersion.js";
import { mailCustomer } from "../lib/mailer.js";
import { assertEditKeepsBookings, assertNoOverlap, futureBookingsIn, hoursSummary, inUseError, lockHours, overlapsOf, readHours, sendHoursError, sortHours } from "../lib/groomingHours.js";
import { claimCoupon, commitCoupon, couponErrorBody, isCouponError, releaseCouponFor } from "../lib/coupons.js";
import { priceGrooming, priceBody } from "../lib/groomingPrice.js";

const router = Router();
router.use(authMiddleware);

/**
 * FR-29: the till's "today's grooming" panel. Read-only, for anyone with till access,
 * limited to the till's location and today's date in Qatar.
 */
router.get("/today", requirePermission("pos"), async (req, res) => {
  try {
    const branchId = String(req.query.branchId || req.user.branchId || "");
    if (!branchId) return res.status(400).json({ error: "يجب اختيار الفرع", errorEn: "Choose the till location" });
    if (req.user.role !== "ADMIN" && req.user.branchId && req.user.branchId !== branchId) {
      return res.status(403).json({ error: "لا يمكن الوصول لفرع آخر", errorEn: "This is another location" });
    }
    const br = await findBranchInOrg(prisma, req.user.organizationId, branchId);
    if (!br) return res.status(400).json({ error: "فرع غير صالح" });
    const today = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const from = qatarDateTime(today, 0);
    const to = new Date(qatarDateTime(today, 24 * 60).getTime() - 1);
    const rows = await prisma.appointment.findMany({
      where: {
        organizationId: req.user.organizationId,
        branchId,
        startAt: { gte: from, lte: to },
        status: { notIn: ["CANCELLED", "PENDING_PAYMENT"] },
      },
      select: {
        id: true,
        startAt: true,
        endAt: true,
        status: true,
        petName: true,
        visitKind: true,
        customer: { select: { id: true, name: true } },
        service: { select: { id: true, name: true } },
      },
      orderBy: [{ startAt: "asc" }],
      take: 200,
    });
    res.json(rows);
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "تعذر جلب المواعيد" });
  }
});

router.use(requireModule("grooming", "view"));

const STATUSES = ["BOOKED", "PENDING_PAYMENT", "CONFIRMED", "CHECKED_IN", "IN_PROGRESS", "DONE", "NO_SHOW", "CANCELLED"];

/**
 * FR-53 / FR-54: allowed staff status changes. CONFIRMED is reached only through a payment
 * (gateway or a resolved review), never set by hand; nothing goes back to PENDING_PAYMENT
 * or BOOKED, and DONE / NO_SHOW / CANCELLED are final.
 */
const NEXT = {
  PENDING_PAYMENT: ["CANCELLED"],
  BOOKED: ["CHECKED_IN", "IN_PROGRESS", "NO_SHOW", "CANCELLED"],
  CONFIRMED: ["CHECKED_IN", "IN_PROGRESS", "NO_SHOW", "CANCELLED"],
  CHECKED_IN: ["IN_PROGRESS", "NO_SHOW", "CANCELLED"],
  IN_PROGRESS: ["DONE", "CANCELLED"],
  DONE: [],
  NO_SHOW: [],
  CANCELLED: [],
};
const MOVABLE = ["PENDING_PAYMENT", "BOOKED", "CONFIRMED"];
/** fix-rb: grooming-van staff close bookings through the same steps (routes/driver.js). */
export { NEXT as APPOINTMENT_NEXT };

function parseDateTime(value) {
  const d = new Date(String(value || ""));
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

/** Calendar day in Qatar time (NFR-04), not the server's time zone. */
function parseDayBounds(dayRaw) {
  const raw = String(dayRaw || "").trim() || qatarToday();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return qatarDayBounds(raw);
  const day = new Date(raw);
  if (Number.isNaN(day.getTime())) return null;
  return qatarDayBounds(qatarToday(day));
}

async function assertBranchAllowed(req, branchId) {
  const bid = branchId || req.user.branchId || null;
  if (!bid) return null;
  if (req.user.role !== "ADMIN" && req.user.branchId && req.user.branchId !== bid) {
    throw new Error("لا يمكن الوصول لفرع آخر");
  }
  const br = await findBranchInOrg(prisma, req.user.organizationId, bid);
  if (!br) throw new Error("فرع غير صالح");
  return br.id;
}

router.get("/services", async (req, res) => {
  const branchId = req.query.branchId ? String(req.query.branchId) : null;
  const rows = await prisma.groomingService.findMany({
    where: {
      organizationId: req.user.organizationId,
      // The grooming desk lists paused packages too (?all=1) so they can be switched back on.
      ...(req.query.all === "1" ? {} : { active: true }),
      ...(branchId ? { OR: [{ branchId: null }, { branchId }] } : {}),
    },
    orderBy: [{ name: "asc" }],
  });
  res.json(toApi("GroomingService", rows));
});

router.post("/services", requireModule("grooming", "create"), async (req, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || "").trim();
    if (!name) return res.status(400).json({ error: "اسم الخدمة مطلوب" });
    const durationMin = Math.max(10, Math.min(360, Number(b.durationMin) || 60));
    const price = toDirhams(b.price);
    if (price == null) {
      return res.status(400).json({ error: "سعر غير صالح", errorAr: "سعر غير صالح", errorEn: "Enter a valid price (at most 2 decimals)" });
    }
    const branchId = b.branchId ? await assertBranchAllowed(req, String(b.branchId)) : null;
    const petTypeIds = Array.isArray(b.petTypeIds) ? [...new Set(b.petTypeIds.map(String))] : [];
    const petTypes = petTypeIds.length
      ? await prisma.catalogPetType.findMany({ where: { organizationId: req.user.organizationId, id: { in: petTypeIds } } })
      : [];
    const row = await prisma.groomingService.create({
      data: {
        organizationId: req.user.organizationId,
        branchId,
        name,
        nameEn: b.nameEn ? String(b.nameEn).trim() : null,
        included: b.included ? String(b.included).trim() : null,
        includedEn: b.includedEn ? String(b.includedEn).trim() : null,
        durationMin,
        price,
        active: true,
        petLinks: { create: petTypes.map((pet) => ({ petTypeId: pet.id })) },
      },
    });
    res.status(201).json(toApi("GroomingService", row));
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "فشل إنشاء الخدمة" });
  }
});

/** Edit a package (price, names, duration) or take it off the website (active=false). NFR-13 versioned. */
router.patch("/services/:id", requireModule("grooming", "edit"), async (req, res) => {
  const version = requireVersion(req);
  const existing = await prisma.groomingService.findFirst({ where: { id: req.params.id, organizationId: req.user.organizationId } });
  if (!existing) return res.status(404).json({ error: "Package not found", errorAr: "الباقة غير موجودة", errorEn: "Package not found" });
  assertVersion(existing, version);
  const b = req.body || {};
  const data = {};
  if (b.name !== undefined) {
    const name = String(b.name || "").trim();
    if (!name) return res.status(400).json({ error: "اسم الخدمة مطلوب", errorAr: "اسم الخدمة مطلوب", errorEn: "The package name is required" });
    data.name = name;
  }
  if (b.nameEn !== undefined) data.nameEn = b.nameEn ? String(b.nameEn).trim() : null;
  if (b.price !== undefined) {
    const price = toDirhams(b.price);
    if (price == null) return res.status(400).json({ error: "سعر غير صالح", errorAr: "سعر غير صالح", errorEn: "Enter a valid price (at most 2 decimals)" });
    data.price = price;
  }
  if (b.durationMin !== undefined) data.durationMin = Math.max(10, Math.min(360, Number(b.durationMin) || 60));
  if (b.active !== undefined) data.active = Boolean(b.active);
  const row = await versionedUpdate(prisma, "groomingService", { id: existing.id, version, data });
  await writeAudit({ userId: req.user.sub, action: "GROOMING_SERVICE_UPDATE", entityType: "GroomingService", entityId: row.id, summary: `${row.name} ${fmt(row.price)} ${row.active ? "active" : "inactive"}` });
  res.json(toApi("GroomingService", row));
});

/**
 * Change or close a grooming hours row (isActive=false stops new bookings in it). NFR-13 versioned.
 * fix-loc: day, times and capacity can be edited; the result may not overlap another active row
 * of its day (409 SCHEDULE_OVERLAP), checked under the organisation's hours lock.
 */
router.patch("/schedule/:id", requireModule("grooming", "edit"), async (req, res) => {
  const version = requireVersion(req);
  const orgId = req.user.organizationId;
  try {
    const row = await prisma.$transaction(async (tx) => {
      await lockHours(tx, orgId);
      const existing = await tx.groomingSchedule.findFirst({ where: { id: req.params.id, organizationId: orgId } });
      if (!existing) throw Object.assign(new Error("غير موجود"), { status: 404, code: "NOT_FOUND", errorAr: "غير موجود", errorEn: "Not found" });
      assertVersion(existing, version);
      const { data, merged } = readHours(req.body || {}, existing);
      await assertNoOverlap(tx, orgId, merged, existing.id);
      // Lock the day's rows the way bookings do (claimSlot), so no booking lands while we check.
      await tx.$queryRaw`SELECT id FROM "GroomingSchedule" WHERE "organizationId" = ${orgId} AND weekday IN (${existing.weekday}, ${merged.weekday}) ORDER BY id FOR UPDATE`;
      await assertEditKeepsBookings(tx, orgId, existing, merged);
      const saved = await versionedUpdate(tx, "groomingSchedule", { id: existing.id, version, data });
      await writeAudit({ userId: req.user.sub, action: "GROOMING_SCHEDULE_UPDATE", entityType: "GroomingSchedule", entityId: saved.id, summary: `${hoursSummary(existing)} -> ${hoursSummary(saved)}` }, tx);
      return saved;
    }, LOCK_TX);
    res.json(row);
  } catch (e) {
    return sendHoursError(res, e);
  }
});

/** fix-loc: how many upcoming bookings fall in a grooming hours row (for the delete dialog). */
router.get("/schedule/:id/usage", requireModule("grooming", "view"), async (req, res) => {
  const row = await prisma.groomingSchedule.findFirst({ where: { id: req.params.id, organizationId: req.user.organizationId } });
  if (!row) return res.status(404).json({ error: "غير موجود", errorAr: "غير موجود", errorEn: "Not found" });
  res.json({ id: row.id, bookings: await futureBookingsIn(prisma, req.user.organizationId, row) });
});

/**
 * fix-loc: deletes a grooming hours row. Bookings do not reference the row (no FK), but an
 * upcoming booking whose time falls in it (and in no other active row) depends on it: then the
 * delete is refused (409 SCHEDULE_IN_USE with the count) and the row can be deactivated instead.
 */
router.delete("/schedule/:id", requireModule("grooming", "delete"), async (req, res) => {
  const orgId = req.user.organizationId;
  try {
    const out = await prisma.$transaction(async (tx) => {
      await lockHours(tx, orgId);
      const existing = await tx.groomingSchedule.findFirst({ where: { id: req.params.id, organizationId: orgId } });
      if (!existing) throw Object.assign(new Error("غير موجود"), { status: 404, code: "NOT_FOUND", errorAr: "غير موجود", errorEn: "Not found" });
      const version = clientVersion(req);
      if (version != null) assertVersion(existing, version);
      // Lock the day's rows the way bookings do (claimSlot), so no booking lands in it meanwhile.
      await tx.$queryRaw`SELECT id FROM "GroomingSchedule" WHERE "organizationId" = ${orgId} AND weekday = ${existing.weekday} ORDER BY id FOR UPDATE`;
      const n = await futureBookingsIn(tx, orgId, existing);
      if (n > 0) throw inUseError(existing, n);
      await tx.groomingSchedule.delete({ where: { id: existing.id } });
      await writeAudit({ userId: req.user.sub, action: "GROOMING_SCHEDULE_DELETE", entityType: "GroomingSchedule", entityId: existing.id, summary: hoursSummary(existing) }, tx);
      return { ok: true, id: existing.id };
    }, LOCK_TX);
    res.json(out);
  } catch (e) {
    return sendHoursError(res, e);
  }
});

router.get("/", async (req, res) => {
  try {
    const branchId = req.query.branchId ? String(req.query.branchId) : req.user.branchId || null;
    const bounds = parseDayBounds(req.query.day || qatarToday());
    if (!bounds) return res.status(400).json({ error: "تاريخ غير صالح" });
    const { from, to } = bounds;

    if (branchId) await assertBranchAllowed(req, branchId);

    const rows = await prisma.appointment.findMany({
      where: {
        organizationId: req.user.organizationId,
        ...(branchId ? { OR: [{ branchId }, { branchId: null }] } : {}),
        startAt: { gte: from, lte: to },
      },
      include: {
        payments: { select: { id: true, kind: true, method: true, status: true, amount: true, reviewReason: true, createdAt: true } },
        customer: { select: { id: true, name: true, phone: true } },
        service: { select: { id: true, name: true, nameEn: true, durationMin: true, price: true } },
        branch: { select: { id: true, name: true } },
      },
      orderBy: [{ startAt: "asc" }],
      take: 500,
    });
    res.json(toApi("Appointment", rows));
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "تعذر جلب المواعيد" });
  }
});

router.get("/schedule", async (req, res) => {
  const rows = await prisma.groomingSchedule.findMany({
    where: { organizationId: req.user.organizationId },
    orderBy: [{ weekday: "asc" }, { startTime: "asc" }],
  });
  // fix-loc: by day, then start time (as minutes, so a legacy "9:00" sorts right); active rows that
  // overlap another active row of their day (saved before the no-overlap rule) are flagged.
  res.json(sortHours(rows).map((r) => ({ ...r, overlapsWith: overlapsOf(rows, r) })));
});

/**
 * fix-loc: adds a grooming hours row. HH:MM times, start before end, capacity 1-1000, and no
 * overlap with another active row of the same day (409 SCHEDULE_OVERLAP naming the slot).
 * Touching rows (09:00-12:00, 12:00-15:00) are allowed. Two requests at once are serialised.
 */
router.post("/schedule", requireModule("grooming", "edit"), async (req, res) => {
  const orgId = req.user.organizationId;
  try {
    const row = await prisma.$transaction(async (tx) => {
      const { data } = readHours(req.body || {}, null);
      await lockHours(tx, orgId);
      await assertNoOverlap(tx, orgId, { ...data, isActive: true });
      const created = await tx.groomingSchedule.create({ data: { organizationId: orgId, weekday: data.weekday, startTime: data.startTime, endTime: data.endTime, capacity: data.capacity } });
      await writeAudit({ userId: req.user.sub, action: "GROOMING_SCHEDULE_CREATE", entityType: "GroomingSchedule", entityId: created.id, summary: hoursSummary(created) }, tx);
      return created;
    }, LOCK_TX);
    res.status(201).json(row);
  } catch (e) {
    return sendHoursError(res, e);
  }
});

/** fix-re: desk price check — package price, a generated coupon's discount and the total. Takes no use. */
router.post("/coupon-quote", requireModule("grooming", "create"), async (req, res) => {
  try {
    const b = req.body || {};
    const service = await prisma.groomingService.findFirst({ where: { id: String(b.serviceId || ""), organizationId: req.user.organizationId, active: true } });
    if (!service) return res.status(400).json(couponErrorBody({ code: "COUPON_NEEDS_PACKAGE", errorAr: "اختر الباقة لاستخدام القسيمة", errorEn: "Choose a package to use a coupon" }));
    const customerId = b.customerId ? String(b.customerId) : null;
    if (customerId && !(await prisma.customer.count({ where: { id: customerId, organizationId: req.user.organizationId } }))) {
      return res.status(400).json({ error: "العميل غير صالح" });
    }
    const priced = await priceGrooming(prisma, { organizationId: req.user.organizationId, service, code: b.couponCode, channel: "DESK", customerId });
    res.json(priceBody(priced, (v) => Number((v / 100).toFixed(2))));
  } catch (e) {
    if (isCouponError(e)) return res.status(e.status || 400).json(couponErrorBody(e));
    res.status(e.status || 400).json({ error: e.message });
  }
});

router.post("/", requireModule("grooming", "create"), async (req, res) => {
  try {
    const b = req.body || {};
    const startAt = parseDateTime(b.startAt);
    let endAt = parseDateTime(b.endAt);
    if (!startAt) {
      return res.status(400).json({ error: "وقت الموعد غير صالح", errorEn: "Invalid booking time" });
    }
    if (startAt.getTime() < Date.now() - 60 * 60 * 1000) {
      return res.status(400).json({ error: "لا يمكن الحجز في وقت مضى", errorEn: "That time has already passed" });
    }
    const branchId = await assertBranchAllowed(req, b.branchId ? String(b.branchId) : null);
    if (!branchId) {
      return res.status(400).json({ error: "يجب اختيار الفرع" });
    }
    const serviceId = b.serviceId ? String(b.serviceId) : null;
    const customerId = b.customerId ? String(b.customerId) : null;

    let service = null;
    if (serviceId) {
      service = await prisma.groomingService.findFirst({
        where: { id: serviceId, organizationId: req.user.organizationId, active: true },
      });
      if (!service) return res.status(400).json({ error: "الخدمة غير صالحة" });
      // The package sets the length of the booking.
      endAt = new Date(startAt.getTime() + Math.max(10, service.durationMin || 60) * 60 * 1000);
    }
    if (!endAt || endAt <= startAt) {
      return res.status(400).json({ error: "وقت الموعد غير صالح", errorEn: "Invalid booking time" });
    }
    if (customerId) {
      const c = await prisma.customer.findFirst({
        where: { id: customerId, organizationId: req.user.organizationId },
      });
      if (!c) return res.status(400).json({ error: "العميل غير صالح" });
    }
    // fix-rb: staff can book a home visit (address + area); it is assigned to a grooming van on the dispatch screen.
    const home = String(b.visitKind || "").toUpperCase() === "HOME";
    const homeAddress = home && b.address ? String(b.address).trim().slice(0, 500) : null;
    let homeAreaId = null;
    if (home) {
      if (!homeAddress) return res.status(400).json({ error: "أدخل عنوان التوصيل", errorEn: "Enter the delivery address" });
      if (b.areaId) {
        const area = await prisma.deliveryArea.findFirst({ where: { id: String(b.areaId), organizationId: req.user.organizationId, isActive: true }, select: { id: true } });
        if (!area) return res.status(400).json({ error: "منطقة التوصيل غير صالحة", errorEn: "Choose a valid delivery area" });
        homeAreaId = area.id;
      }
    }

    // fix-re: the desk booking carries its price (package price, less a generated coupon); a
    // coupon needs a package, and its use is committed with the booking (docs/testing/coupons.md).
    const typedCoupon = String(b.couponCode || "").trim();
    let priced = null;
    if (service) {
      priced = await priceGrooming(prisma, { organizationId: req.user.organizationId, service, code: typedCoupon, channel: "DESK", customerId });
    } else if (typedCoupon) {
      return res.status(400).json(couponErrorBody({ code: "COUPON_NEEDS_PACKAGE", errorAr: "اختر الباقة لاستخدام القسيمة", errorEn: "Choose a package to use a coupon" }));
    }
    const coupon = priced?.coupon || null;

    const reminder24hAt = new Date(startAt.getTime() - 24 * 60 * 60 * 1000);
    const reminder2hAt = new Date(startAt.getTime() - 2 * 60 * 60 * 1000);
    // Email is the only notification channel (FR-87): one email reminder the day before.
    const reminders = [];
    if (reminder24hAt > new Date()) {
      reminders.push({ channel: "EMAIL", scheduledAt: reminder24hAt });
    }

    const row = await prisma.$transaction(async (tx) => {
      // Staff bookings respect grooming hours and capacity too (FR-48, NFR-06).
      await claimSlot(tx, { organizationId: req.user.organizationId, startAt, endAt, grid: null });
      const created = await tx.appointment.create({
      data: {
        organizationId: req.user.organizationId,
        branchId,
        customerId,
        serviceId,
        petName: b.petName ? String(b.petName).trim() : null,
        petType: ["CAT", "DOG", "OTHER"].includes(String(b.petType || "").toUpperCase())
          ? String(b.petType).toUpperCase()
          : "OTHER",
        notes: b.notes ? String(b.notes).trim() : null,
        ...(home ? { visitKind: "HOME", address: homeAddress, areaId: homeAreaId } : {}),
        status: "BOOKED",
        startAt,
        endAt,
        reminder24hAt,
        reminder2hAt,
        createdByUserId: req.user.sub,
        reminders: { create: reminders },
        ...(priced ? { amount: priced.amount } : {}),
        ...(coupon ? { couponCodeId: coupon.codeRow.id, couponCode: coupon.codeRow.code, couponDiscount: priced.discount } : {}),
      },
      include: {
        customer: { select: { id: true, name: true, phone: true } },
        service: { select: { id: true, name: true, nameEn: true, durationMin: true, price: true } },
      },
      });
      if (coupon) {
        await claimCoupon(tx, { checked: coupon, appointmentId: created.id, customerId, channel: "DESK", status: "COMMITTED", gross: priced.gross, userId: req.user.sub });
        await writeAudit({ userId: req.user.sub, action: "COUPON_REDEEM", entityType: "Appointment", entityId: created.id, branchId, summary: `${coupon.codeRow.code} on ${created.reference || created.id} (desk) -${(priced.discount / 100).toFixed(2)}` }, tx);
      }
      return created;
    }, LOCK_TX);
    res.status(201).json(toApi("Appointment", row));
  } catch (e) {
    if (isCouponError(e)) return res.status(e.status || 400).json(couponErrorBody(e));
    res.status(e.status || 400).json({
      error: e.errorAr || (e instanceof Error ? e.message : "فشل إنشاء الموعد"),
      ...(e.errorEn ? { errorEn: e.errorEn, errorAr: e.errorAr } : {}),
    });
  }
});

router.patch("/:id", requireModule("grooming", "edit"), async (req, res) => {
  try {
    const existing = await prisma.appointment.findFirst({
      where: { id: req.params.id, organizationId: req.user.organizationId },
    });
    if (!existing) return res.status(404).json({ error: "الموعد غير موجود" });
    if (existing.branchId) await assertBranchAllowed(req, existing.branchId);

    const b = req.body || {};
    const data = {};
    let next = null;
    if (b.status != null) {
      next = String(b.status).toUpperCase();
      if (!STATUSES.includes(next)) {
        return res.status(400).json({ error: "حالة غير صالحة", errorEn: "Invalid status" });
      }
      if (next === existing.status) next = null;
      else if (!(NEXT[existing.status] || []).includes(next)) {
        const why =
          next === "CONFIRMED"
            ? "A booking is confirmed only by its payment"
            : `A ${existing.status} booking cannot become ${next}`;
        return res.status(400).json({ error: "تغيير الحالة غير مسموح", errorEn: why, errorAr: "تغيير الحالة غير مسموح" });
      }
      if (next) data.status = next;
      // A paid booking cancelled by staff is flagged so the refund is decided (FR-55).
      if (next === "CANCELLED" && d(existing.amountPaid) > 0) {
        data.paymentReview = true;
        data.paymentReviewReason = "REFUND_DUE";
      }
    }
    let move = null;
    if (b.startAt != null || b.endAt != null) {
      if (!MOVABLE.includes(existing.status) || next) {
        return res.status(400).json({ error: "لا يمكن نقل هذا الموعد", errorEn: "Only an upcoming booking can be moved, without a status change" });
      }
      const startAt = parseDateTime(b.startAt || existing.startAt);
      const length = new Date(existing.endAt).getTime() - new Date(existing.startAt).getTime();
      const endAt = b.endAt && !b.startAt ? parseDateTime(b.endAt) : startAt ? new Date(startAt.getTime() + length) : null;
      if (!startAt || !endAt || endAt <= startAt) return res.status(400).json({ error: "وقت الموعد غير صالح", errorEn: "Invalid booking time" });
      if (startAt.getTime() < Date.now()) return res.status(400).json({ error: "لا يمكن النقل إلى وقت مضى", errorEn: "Cannot move a booking into the past" });
      move = { startAt, endAt };
      data.startAt = startAt;
      data.endAt = endAt;
    }
    if (b.notes !== undefined) data.notes = b.notes ? String(b.notes).trim() : null;
    // NFR-13: moving or editing notes is a form edit and must name the version it was loaded at;
    // a bare status step keeps its status guard (the version is still checked when sent).
    const version = move || b.notes !== undefined ? requireVersion(req) : clientVersion(req);
    assertVersion(existing, version);
    const row = await prisma.$transaction(async (tx) => {
      // Moves respect hours and capacity, checked under the schedule lock (FR-53, NFR-06).
      if (move) await claimSlot(tx, { organizationId: req.user.organizationId, ...move, excludeId: existing.id, grid: null });
      // Guarded: the change applies only if nobody changed the status in between.
      const updated = await tx.appointment.updateMany({
        where: { id: existing.id, status: existing.status, ...(version != null ? { version } : {}) },
        data: { ...data, version: { increment: 1 } },
      });
      if (!updated.count) {
        if (version != null) {
          const cur = await tx.appointment.findUnique({ where: { id: existing.id }, select: { version: true } });
          throw staleEditError(cur?.version);
        }
        throw statusError("The booking changed. Refresh and try again.", 409);
      }
      return tx.appointment.findUnique({ where: { id: existing.id } });
    }, LOCK_TX);
    // fix-re: a cancelled booking gives its coupon use back when nothing was paid (exactly once).
    if (next === "CANCELLED") await releaseCouponFor(prisma, row.id, "STAFF_CANCEL");
    if (next || move) {
      await writeAudit({
        userId: req.user.sub,
        action: "BOOKING_UPDATE",
        entityType: "Appointment",
        entityId: row.id,
        branchId: row.branchId,
        summary: `${row.reference || row.id}: ${existing.status}${next ? ` -> ${next}` : ""}${move ? ` moved to ${move.startAt.toISOString()}` : ""}`,
      });
    }
    // Booking update email (FR-85): cancellation, other status changes and a new time.
    if ((next || move) && row.customerId) {
      const customer = await prisma.customer.findUnique({ where: { id: row.customerId } });
      await mailCustomer(customer, "booking", {
        reference: row.reference || row.id.slice(-8).toUpperCase(),
        status: next ? row.status : "RESCHEDULED",
        startAt: row.startAt,
      });
    }
    res.json(toApi("Appointment", row));
  } catch (e) {
    if (isStaleEditError(e)) throw e;
    res.status(e.status || 400).json({
      error: e.errorAr || (e instanceof Error ? e.message : "تعذر تعديل الموعد"),
      ...(e.errorEn ? { errorEn: e.errorEn } : { errorEn: e.message }),
    });
  }
});

/**
 * FR-79: staff resolve a booking payment that could not confirm automatically
 * (late, wrong amount, duplicate) or a refund that is due after a cancel.
 * accept=true keeps the money (and confirms the booking if the slot is still free);
 * accept=false refunds it.
 */
/** FR-76: staff ask the gateway for a pending or reviewed booking's payment; a paid result confirms through the webhook's path. */
router.post("/:id/check-payment", requireModule("grooming", "edit"), async (req, res) => {
  const existing = await prisma.appointment.findFirst({
    where: { id: req.params.id, organizationId: req.user.organizationId },
    select: { id: true, reference: true, branchId: true },
  });
  if (!existing) return res.status(404).json({ error: "الموعد غير موجود", errorEn: "Booking not found" });
  try {
    const result = await checkGatewayPayment({ parentKind: "appointment", parentId: existing.id, source: "staff", req, allowReview: true });
    if (!result.checked) return res.status(400).json({ error: "لا يوجد دفع إلكتروني للتحقق منه", errorEn: "There is no gateway payment to check", ...result });
    await writeAudit({
      userId: req.user.sub,
      action: "PAYMENT_LOOKUP",
      entityType: "Appointment",
      entityId: existing.id,
      branchId: existing.branchId,
      summary: `${existing.reference || existing.id} gateway ${result.gatewayStatus}: ${result.outcome}`,
    });
    res.json(result);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, errorEn: e.message });
  }
});

router.post("/:id/resolve-payment", requireModule("grooming", "edit"), async (req, res) => {
  const existing = await prisma.appointment.findFirst({
    where: { id: req.params.id, organizationId: req.user.organizationId, paymentReview: true },
  });
  if (!existing) return res.status(404).json({ error: "لا يوجد دفع بانتظار المراجعة", errorEn: "No payment is waiting for review" });
  const accept = Boolean(req.body?.accept);
  try {
    if (existing.paymentReviewReason === "REFUND_DUE") {
      if (!accept) await refundRemaining(existing, req.user.sub);
      await prisma.appointment.update({ where: { id: existing.id }, data: { paymentReview: false, paymentReviewReason: null } });
    } else if (accept) {
      await prisma.$transaction(async (tx) => {
        await lockParent(tx, "appointment", existing.id);
        const current = await tx.appointment.findUnique({ where: { id: existing.id } });
        if (!["PENDING_PAYMENT", "CANCELLED"].includes(current.status)) {
          throw statusError("This booking is already paid. Refund the extra payment instead.", 400);
        }
        // The slot may have been taken since the hold lapsed; staff refund instead if it is full.
        await claimSlot(tx, { organizationId: current.organizationId, startAt: current.startAt, endAt: current.endAt, excludeId: current.id, grid: null });
        const accepted = await acceptReviewPayments(tx, "appointment", current.id);
        if (accepted <= 0) throw statusError("No payment is waiting for review", 404);
        await tx.appointment.update({
          where: { id: current.id },
          data: { status: "CONFIRMED", amountPaid: accepted, paidAt: new Date(), paymentReview: false, paymentReviewReason: null },
        });
        // fix-re: the coupon use is committed with the accepted payment (taken again if its hold had ended).
        if (current.couponCodeId) {
          await commitCoupon(tx, current.id);
          await tx.payment.updateMany({ where: { appointmentId: current.id, kind: "PAYMENT" }, data: { couponCode: current.couponCode, couponDiscount: current.couponDiscount || 0 } });
        }
      }, LOCK_TX);
    } else {
      await rejectReviewPayments({ parentKind: "appointment", parentId: existing.id, userId: req.user.sub });
      await prisma.appointment.updateMany({ where: { id: existing.id, status: "PENDING_PAYMENT" }, data: { status: "CANCELLED" } });
      await prisma.appointment.update({ where: { id: existing.id }, data: { paymentReview: false, paymentReviewReason: null } });
      await releaseCouponFor(prisma, existing.id, "PAYMENT_REFUNDED");
    }
  } catch (e) {
    return res.status(e.status || 400).json({ error: e.errorAr || e.message, errorEn: e.errorEn || e.message });
  }
  await writeAudit({
    userId: req.user.sub,
    action: "PAYMENT_REVIEW",
    entityType: "Appointment",
    entityId: existing.id,
    summary: `${existing.reference || existing.id} ${existing.paymentReviewReason}: ${accept ? "kept" : "refunded"}`,
  });
  res.json({ id: existing.id, reference: existing.reference, accepted: accept });
});

async function refundRemaining(existing, userId) {
  const totals = await paymentTotals(prisma, "appointment", existing.id);
  if (totals.remaining <= 0) return 0;
  await refundParent({
    parentKind: "appointment",
    parentId: existing.id,
    organizationId: existing.organizationId,
    amount: totals.remaining,
    userId,
    note: "Refund after cancel",
  });
  return totals.remaining;
}

/**
 * FR-55 / FR-77: refund a booking payment in full or in part. Online payments go back
 * through the gateway; cash or bank refunds are recorded by staff. No stock is touched.
 */
router.post("/:id/refund", requireModule("grooming", "refund"), async (req, res) => {
  const existing = await prisma.appointment.findFirst({
    where: { id: req.params.id, organizationId: req.user.organizationId },
    include: { customer: true },
  });
  if (!existing) return res.status(404).json({ error: "الموعد غير موجود", errorEn: "Booking not found" });
  try {
    const refund = await refundParent({
      parentKind: "appointment",
      parentId: existing.id,
      organizationId: existing.organizationId,
      amount: toDirhams(req.body?.amount, { allowZero: false }) ?? 0,
      userId: req.user.sub,
      method: req.body?.method,
      note: req.body?.note,
    });
    await writeAudit({
      userId: req.user.sub,
      action: "BOOKING_REFUND",
      entityType: "Payment",
      entityId: refund.id,
      branchId: existing.branchId,
      summary: `${existing.reference || existing.id} ${fmt(refund.amount)} ${refund.method}`,
    });
    await mailCustomer(existing.customer, "refund", { reference: existing.reference || existing.id.slice(-8).toUpperCase(), amount: fmt(refund.amount) });
    res.status(201).json(toApi("Payment", refund));
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, errorEn: e.message });
  }
});

/** Queues due reminder emails. Only email is sent (FR-87); other channels are never marked sent. */
router.post("/reminders/mark-due", requireModule("grooming", "edit"), async (req, res) => {
  const now = new Date();
  const due = await prisma.appointmentReminder.findMany({
    where: {
      status: "PENDING",
      scheduledAt: { lte: now },
      appointment: { organizationId: req.user.organizationId },
    },
    include: {
      appointment: {
        select: {
          id: true,
          reference: true,
          startAt: true,
          status: true,
          customer: { select: { name: true, email: true, locale: true, organizationId: true } },
        },
      },
    },
    take: 200,
  });
  let queued = 0;
  for (const reminder of due) {
    const appointment = reminder.appointment;
    const live = appointment && !["CANCELLED", "NO_SHOW", "DONE", "PENDING_PAYMENT"].includes(appointment.status);
    const row = reminder.channel === "EMAIL" && live && appointment.customer?.email
      ? await mailCustomer(appointment.customer, "booking", {
          reference: appointment.reference || appointment.id.slice(-8).toUpperCase(),
          status: appointment.status,
          startAt: appointment.startAt,
        })
      : null;
    if (row) queued += 1;
    await prisma.appointmentReminder.update({
      where: { id: reminder.id },
      data: row
        ? { status: "SENT", sentAt: now, error: null }
        : { status: "FAILED", error: reminder.channel !== "EMAIL" ? "Only email reminders are sent" : !live ? "Booking is not active" : "Customer has no email" },
    });
  }
  res.json({ processed: due.length, queued });
});

export default router;
