/**
 * fix-loc: grooming hours (GroomingSchedule) rules.
 *
 * - One business-hours slot can exist only once per weekday: an ACTIVE row may not overlap
 *   another active row of the same weekday (startA < endB && startB < endA). Rows that only
 *   touch (09:00-12:00 and 12:00-15:00) are fine, so a day can still have several slots.
 *   More grooming tables at the same time = a bigger capacity, not a second row.
 * - Writes take a per-organisation advisory lock inside the transaction, so two requests
 *   that would overlap each other are checked one after the other (the second sees the first).
 * - A slot that future bookings fall into is not deleted (it can be deactivated).
 *
 * Rows saved before this rule may already overlap; they are left as they are (nothing is
 * deleted automatically). The screen marks them so the owner can fix them.
 */
import { qatarParts } from "./groomingSlots.js";

export const DAYS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const DAYS_AR = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

/** A time range kept left-to-right inside Arabic text (Unicode isolate), so "09:00-12:00" is not reversed. */
const ltr = (s) => `\u2066${s}\u2069`;

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** "9:05" / "09:05" → "09:05"; anything else → null. */
export function normTime(v) {
  const m = TIME_RE.exec(String(v ?? "").trim());
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
}

export const minutesOfTime = (hhmm) => {
  const t = normTime(hhmm);
  return t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : null;
};

export function overlaps(a, b) {
  const as = minutesOfTime(a.startTime);
  const ae = minutesOfTime(a.endTime);
  const bs = minutesOfTime(b.startTime);
  const be = minutesOfTime(b.endTime);
  if ([as, ae, bs, be].some((x) => x == null)) return false;
  return as < be && bs < ae;
}

function apiErr(status, code, ar, en, extra = {}) {
  const err = new Error(ar);
  err.status = status;
  err.code = code;
  err.errorAr = ar;
  err.errorEn = en;
  err.extra = extra;
  return err;
}

/** Sends an error thrown by this module (or rethrows anything else). */
export function sendHoursError(res, e) {
  if (e?.code && e.errorAr && e.errorEn && e.status) {
    return res.status(e.status).json({ error: e.errorAr, errorAr: e.errorAr, errorEn: e.errorEn, code: e.code, ...(e.extra || {}) });
  }
  throw e;
}

/**
 * Reads and checks the fields of a create (all required) or an edit (only what is sent,
 * merged over `existing`). Returns { data, merged } or throws 400 SCHEDULE_INVALID.
 */
export function readHours(body = {}, existing = null) {
  const data = {};
  const invalid = (ar, en) => apiErr(400, "SCHEDULE_INVALID", ar, en);
  if (body.weekday !== undefined || !existing) {
    const wd = Number(body.weekday);
    if (body.weekday === null || body.weekday === "" || !Number.isInteger(wd) || wd < 0 || wd > 6) {
      throw invalid("اختر يوماً صحيحاً من الأحد إلى السبت", "Choose a day from Sunday to Saturday");
    }
    data.weekday = wd;
  }
  for (const key of ["startTime", "endTime"]) {
    if (body[key] !== undefined || !existing) {
      const t = normTime(body[key]);
      if (!t) throw invalid("أدخل الأوقات بصيغة HH:MM (مثل 09:00)", "Enter the times as HH:MM (such as 09:00)");
      data[key] = t;
    }
  }
  if (body.capacity !== undefined || !existing) {
    const c = Number(body.capacity);
    if (!Number.isInteger(c) || c < 1 || c > 1000) {
      throw invalid("السعة رقم صحيح من 1 إلى 1000", "The capacity must be a whole number from 1 to 1000");
    }
    data.capacity = c;
  }
  if (body.isActive !== undefined) data.isActive = Boolean(body.isActive);
  const merged = { ...(existing || { isActive: true }), ...data };
  if (minutesOfTime(merged.startTime) == null || minutesOfTime(merged.endTime) == null) {
    throw invalid("أدخل الأوقات بصيغة HH:MM (مثل 09:00)", "Enter the times as HH:MM (such as 09:00)");
  }
  if (minutesOfTime(merged.endTime) <= minutesOfTime(merged.startTime)) {
    throw invalid("يجب أن يكون وقت النهاية بعد وقت البداية", "The end time must be after the start time");
  }
  return { data, merged };
}

/** Serialises hours writes of one organisation until the transaction ends. */
export async function lockHours(tx, organizationId) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`grooming-schedule:${organizationId}`}))`;
}

/**
 * Throws 409 SCHEDULE_OVERLAP when `row` (active) overlaps another active row of its weekday.
 * Call with the hours lock held.
 */
export async function assertNoOverlap(tx, organizationId, row, excludeId = null) {
  if (row.isActive === false) return;
  const others = await tx.groomingSchedule.findMany({
    where: { organizationId, weekday: row.weekday, isActive: true, ...(excludeId ? { NOT: { id: excludeId } } : {}) },
    orderBy: [{ startTime: "asc" }],
  });
  const hit = others.find((o) => overlaps(o, row));
  if (!hit) return;
  const dayAr = DAYS_AR[row.weekday];
  const dayEn = DAYS_EN[row.weekday];
  throw apiErr(
    409,
    "SCHEDULE_OVERLAP",
    `ساعات ${dayAr} ${ltr(`${row.startTime}-${row.endTime}`)} تتداخل مع الساعات الموجودة ${ltr(`${hit.startTime}-${hit.endTime}`)}. يمكن أن يكون لليوم عدة فترات لكن دون تداخل؛ لزيادة الحجوزات في نفس الوقت عدّل السعة.`,
    `${dayEn} ${`${row.startTime}-${row.endTime}`} overlaps the existing hours ${`${hit.startTime}-${hit.endTime}`}. A day can have several slots, but they can't overlap; to take more bookings at once, change the capacity.`,
    { conflict: { id: hit.id, weekday: hit.weekday, startTime: hit.startTime, endTime: hit.endTime, capacity: hit.capacity } },
  );
}

const BLOCKING = ["BOOKED", "CONFIRMED", "CHECKED_IN", "IN_PROGRESS"];

/**
 * Future bookings (not cancelled / finished; unpaid holds still running) whose start falls in
 * this row's weekday and hours, and that no OTHER active row of that day also covers.
 * Appointments do not reference a schedule row (no FK); this is the dependency by time.
 */
/** Upcoming bookings that still hold a place (not cancelled / finished; unpaid holds still running). */
async function upcomingBookings(db, organizationId, now) {
  const rows = await db.appointment.findMany({
    where: {
      organizationId,
      startAt: { gte: now },
      OR: [{ status: { in: BLOCKING } }, { status: "PENDING_PAYMENT", holdExpiresAt: { gt: now } }],
    },
    select: { id: true, startAt: true, endAt: true },
    take: 5000,
  });
  return rows.map((a) => {
    const p = qatarParts(a.startAt);
    const len = Math.round(((a.endAt?.getTime?.() ?? a.startAt.getTime()) - a.startAt.getTime()) / 60000);
    return { id: a.id, startAt: a.startAt, weekday: p.weekday, start: p.minutes, end: p.minutes + len, day: Math.floor((a.startAt.getTime() + 3 * 3600000) / 86400000) }; // Qatar date (UTC+3, no DST)
  });
}

const spanOf = (row) => ({ open: minutesOfTime(row.startTime), close: minutesOfTime(row.endTime) });
const fits = (b, s) => s.open != null && s.close != null && b.start >= s.open && b.end <= s.close;

/**
 * Bookings that depend on `row`: their start falls in its weekday and hours, and no OTHER
 * active row of that day also covers them. Appointments do not reference a schedule row
 * (no FK); this is the dependency by time.
 */
async function dependentBookings(db, organizationId, row, now) {
  const own = spanOf(row);
  if (own.open == null || own.close == null) return [];
  const all = await upcomingBookings(db, organizationId, now);
  const others = (await db.groomingSchedule.findMany({
    where: { organizationId, weekday: row.weekday, isActive: true, NOT: { id: row.id } },
  })).map(spanOf);
  return all.filter((b) => b.weekday === row.weekday && b.start >= own.open && b.start < own.close && !others.some((o) => fits(b, o)));
}

export async function futureBookingsIn(db, organizationId, row, now = new Date()) {
  return (await dependentBookings(db, organizationId, row, now)).length;
}

/** Largest number of the given bookings running at the same moment on one date. */
function peakAtOnce(bookings) {
  const byDay = new Map();
  for (const b of bookings) {
    const list = byDay.get(b.day) || [];
    list.push([b.start, 1], [b.end, -1]);
    byDay.set(b.day, list);
  }
  let peak = 0;
  for (const events of byDay.values()) {
    events.sort((x, y) => x[0] - y[0] || x[1] - y[1]); // an end at 12:00 frees the place before a 12:00 start
    let cur = 0;
    for (const [, d] of events) { cur += d; if (cur > peak) peak = cur; }
  }
  return peak;
}

/**
 * fix-loc: an edit may not strand upcoming bookings. Bookings that depend on the row today must
 * still fit (start and end) inside the edited hours of an active row, and the edited capacity
 * must hold the most of them that run at the same time. Closing the row (isActive=false) is
 * the way to stop new bookings while keeping existing ones, so it is not checked here.
 * Throws 409 SCHEDULE_EDIT_STRANDS with { usage: { outside, peak } }.
 */
export async function assertEditKeepsBookings(db, organizationId, existing, merged, now = new Date()) {
  if (merged.isActive === false) return;
  const deps = await dependentBookings(db, organizationId, existing, now);
  if (!deps.length) return;
  const span = spanOf(merged);
  const before = spanOf(existing);
  // Stranded: the start leaves the hours (or the day changes), or a booking that fitted before no
  // longer fits. A legacy booking that already ran past the old close does not block an edit that
  // keeps its start inside the hours.
  const outside = deps.filter((b) => b.weekday !== merged.weekday || b.start < span.open || b.start >= span.close || (fits(b, before) && !fits(b, span)));
  const dayAr = DAYS_AR[existing.weekday];
  const dayEn = DAYS_EN[existing.weekday];
  const range = `${existing.startTime}-${existing.endTime}`;
  if (outside.length) {
    throw apiErr(
      409,
      "SCHEDULE_EDIT_STRANDS",
      `لا يمكن تعديل ساعات ${dayAr} ${ltr(range)} بهذا الشكل: ${outside.length} حجز قادم سيصبح خارج الساعات. انقل الحجوزات أو ألغها أولاً، أو أضف فترة جديدة بدلاً من التعديل.`,
      `${dayEn} ${range} can't be changed like this: ${outside.length} upcoming booking(s) would fall outside the hours. Move or cancel those bookings first, or add a new slot instead.`,
      { usage: { outside: outside.length, bookings: deps.length } },
    );
  }
  const peak = peakAtOnce(deps);
  if (peak > Number(merged.capacity)) {
    throw apiErr(
      409,
      "SCHEDULE_EDIT_STRANDS",
      `لا يمكن خفض السعة إلى ${merged.capacity}: يوجد ${peak} حجز قادم في نفس الوقت ضمن ساعات ${dayAr} ${ltr(range)}.`,
      `The capacity can't go down to ${merged.capacity}: ${peak} upcoming bookings run at the same time in ${dayEn} ${range}.`,
      { usage: { peak, bookings: deps.length } },
    );
  }
}

export function inUseError(row, n) {
  const dayAr = DAYS_AR[row.weekday];
  const dayEn = DAYS_EN[row.weekday];
  return apiErr(
    409,
    "SCHEDULE_IN_USE",
    `لا يمكن حذف ساعات ${dayAr} ${ltr(`${row.startTime}-${row.endTime}`)}: ${n} حجز قادم يقع فيها. عطّلها لإيقاف الحجوزات الجديدة.`,
    `${dayEn} ${`${row.startTime}-${row.endTime}`} can't be deleted: ${n} upcoming booking(s) fall in these hours. Deactivate it to stop new bookings.`,
    { usage: { bookings: n } },
  );
}

export const hoursSummary = (row) => `${DAYS_EN[row.weekday]} ${row.startTime}-${row.endTime} x${row.capacity} ${row.isActive === false ? "inactive" : "active"}`;

/** Rows by weekday, then start time, then end time. */
export function sortHours(rows) {
  return [...rows].sort((a, b) => a.weekday - b.weekday
    || (minutesOfTime(a.startTime) ?? 0) - (minutesOfTime(b.startTime) ?? 0)
    || (minutesOfTime(a.endTime) ?? 0) - (minutesOfTime(b.endTime) ?? 0));
}

/** Other active rows of the same day that an active row overlaps (legacy data). */
export function overlapsOf(rows, row) {
  if (row.isActive === false) return [];
  return rows
    .filter((o) => o.id !== row.id && o.isActive !== false && o.weekday === row.weekday && overlaps(o, row))
    .map((o) => ({ id: o.id, startTime: o.startTime, endTime: o.endTime }));
}
