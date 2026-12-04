import crypto from "crypto";

/**
 * fix-inv: "Sold by" units, a managed list per organisation (docs/testing/units-images-stock-adjust.md).
 *
 * Product.sellBy stays the stock behaviour every till, ledger and report already uses:
 *   PIECE  — whole numbers of pieces;
 *   WEIGHT — kg with up to 3 decimals, stock kept in grams, prices per kg.
 * A unit has one of these kinds, and saving a product with a unit copies the unit's kind into
 * sellBy. A product with no unit (made before units, by the Excel import or the demo) shows the
 * first unit of its kind.
 */

export const UNIT_KINDS = ["PIECE", "WEIGHT"];

/** The two units every organisation starts with (the old fixed options). */
export const DEFAULT_UNITS = [
  { kind: "PIECE", name: "بالقطعة", nameEn: "Piece", sortOrder: 1 },
  { kind: "WEIGHT", name: "بالوزن (كغ)", nameEn: "Weight (kg)", sortOrder: 2 },
];

/** Same id as the migration gives the default unit of a kind ('su' + 23 hex of md5(org:kind)). */
export function defaultUnitId(orgId, kind) {
  return `su${crypto.createHash("md5").update(`${orgId}:${kind}`).digest("hex").slice(0, 23)}`;
}

export function unitError(errorAr, errorEn, status = 400, code) {
  const err = new Error(errorAr);
  err.status = status;
  err.errorAr = errorAr;
  err.errorEn = errorEn;
  if (code) err.code = code;
  return err;
}

/**
 * An organisation with no units at all (created after the migration) gets the two defaults.
 * Fixed ids + skipDuplicates make parallel calls safe.
 */
export async function ensureSaleUnits(db, orgId) {
  const n = await db.saleUnit.count({ where: { organizationId: orgId } });
  if (n) return;
  await db.saleUnit.createMany({
    data: DEFAULT_UNITS.map((u) => ({ id: defaultUnitId(orgId, u.kind), organizationId: orgId, ...u })),
    skipDuplicates: true,
  });
}

/**
 * The unit and sellBy a product save writes.
 *  - saleUnitId given: that unit of the organisation (an inactive one only if the product already
 *    has it); sellBy becomes its kind.
 *  - only sellBy given: the first active unit of that kind (none: the product keeps no unit).
 * Returns {} when the body says neither.
 */
export async function productUnitData(db, { orgId, body, currentUnitId = null }) {
  const hasUnit = body && Object.prototype.hasOwnProperty.call(body, "saleUnitId") && body.saleUnitId != null && String(body.saleUnitId).trim() !== "";
  if (hasUnit) {
    const id = String(body.saleUnitId).trim();
    const unit = await db.saleUnit.findFirst({ where: { id, organizationId: orgId } });
    if (!unit) throw unitError("وحدة البيع غير موجودة", "This sale unit was not found", 400, "UNIT_NOT_FOUND");
    if (!unit.isActive && unit.id !== currentUnitId) {
      throw unitError("وحدة البيع معطّلة، اختر وحدة أخرى", "This sale unit is turned off. Choose another unit.", 400, "UNIT_INACTIVE");
    }
    return { saleUnitId: unit.id, sellBy: unit.kind };
  }
  if (body?.sellBy === undefined) return {};
  const kind = String(body.sellBy || "").toUpperCase() === "WEIGHT" ? "WEIGHT" : "PIECE";
  await ensureSaleUnits(db, orgId);
  if (currentUnitId) {
    const cur = await db.saleUnit.findFirst({ where: { id: currentUnitId, organizationId: orgId }, select: { kind: true } });
    if (cur?.kind === kind) return { sellBy: kind };
  }
  const unit = await db.saleUnit.findFirst({
    where: { organizationId: orgId, kind, isActive: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true },
  });
  return { sellBy: kind, saleUnitId: unit?.id ?? null };
}

/** Name of a unit in the language of the request (Arabic unless "en"). */
export function unitLabel(unit, lang = "en") {
  if (!unit) return "";
  return lang === "en" ? unit.nameEn || unit.name : unit.name || unit.nameEn;
}
