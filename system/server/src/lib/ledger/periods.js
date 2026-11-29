/**
 * fix-gl: accounting periods. Calendar financial year, one period per Qatar calendar month,
 * created when first needed. OPEN → CLOSED (month-end close) → LOCKED (year closed).
 *
 * Rule for late events (owner decision documented in docs/testing/accounting-core.md): an
 * automatic journal whose event date falls in a CLOSED or LOCKED month is posted on the first
 * day of the first OPEN period after it, and keeps its event date (`eventDate`) for reference.
 * Operations themselves are never refused because of a period. Manual journals are refused for a
 * closed period (the user picks another date).
 */
const OFFSET_MS = 3 * 60 * 60 * 1000;

/** { year, month } of the Qatar calendar month that holds this instant. */
export function qatarMonthOf(date) {
  const q = new Date(new Date(date).getTime() + OFFSET_MS);
  return { year: q.getUTCFullYear(), month: q.getUTCMonth() + 1 };
}

/** [startsAt, endsAt) of a Qatar month as instants. */
export function monthBounds(year, month) {
  const startsAt = new Date(Date.UTC(year, month - 1, 1) - OFFSET_MS);
  const endsAt = new Date(Date.UTC(month === 12 ? year + 1 : year, month === 12 ? 0 : month, 1) - OFFSET_MS);
  return { startsAt, endsAt };
}

export function nextMonth({ year, month }) {
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

export function periodKey(year, month) {
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** The period row for a month, created OPEN when missing (create, so the demo loader records it). */
export async function ensurePeriod(db, orgId, year, month) {
  const found = await db.accountingPeriod.findUnique({ where: { organizationId_year_month: { organizationId: orgId, year, month } } });
  if (found) return found;
  const { startsAt, endsAt } = monthBounds(year, month);
  try {
    return await db.accountingPeriod.create({ data: { organizationId: orgId, year, month, startsAt, endsAt } });
  } catch (e) {
    if (e?.code !== "P2002") throw e;
    return db.accountingPeriod.findUnique({ where: { organizationId_year_month: { organizationId: orgId, year, month } } });
  }
}

/**
 * Period cache for one posting batch: resolves an event date to { period, entryDate }.
 * A closed / locked month moves the posting to the start of the first open month after it.
 */
export function periodResolver(db, orgId) {
  const cache = new Map();
  const get = async (year, month) => {
    const key = periodKey(year, month);
    if (!cache.has(key)) cache.set(key, await ensurePeriod(db, orgId, year, month));
    return cache.get(key);
  };
  return {
    async resolve(eventDate) {
      let ym = qatarMonthOf(eventDate);
      let period = await get(ym.year, ym.month);
      if (period.status === "OPEN") return { period, entryDate: new Date(eventDate), redirected: false };
      for (let i = 0; i < 240; i += 1) {
        ym = nextMonth(ym);
        period = await get(ym.year, ym.month);
        if (period.status === "OPEN") return { period, entryDate: new Date(period.startsAt), redirected: true };
      }
      throw new Error("No open accounting period found");
    },
    /** Strict: the period of this date must be open (manual journals). */
    async strict(date) {
      const ym = qatarMonthOf(date);
      return get(ym.year, ym.month);
    },
  };
}
