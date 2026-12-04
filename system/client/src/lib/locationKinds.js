/** Location kinds (keep in sync with server/src/lib/locationKinds.js). */
export const LOCATION_KINDS = ["SHOP", "VAN", "WAREHOUSE", "FACTORY", "OTHER"];
/** Stock-only kinds: no till. */
export const STOCK_ONLY_KINDS = ["WAREHOUSE", "FACTORY"];
export const isTillKind = (kind) => !STOCK_ONLY_KINDS.includes(String(kind || "SHOP"));

/** fix-loc: order of the location groups on the settings / locations screens: shops first, vans last. */
export const LOCATION_GROUP_ORDER = ["SHOP", "WAREHOUSE", "FACTORY", "OTHER", "VAN"];
/** fix-loc: [{ kind, items }] in LOCATION_GROUP_ORDER (unknown kinds before vans), empty groups left out. */
export function groupLocations(list = []) {
  const kinds = [...LOCATION_GROUP_ORDER];
  for (const b of list) {
    const k = String(b.kind || "SHOP");
    if (!kinds.includes(k)) kinds.splice(kinds.length - 1, 0, k);
  }
  return kinds
    .map((kind) => ({ kind, items: list.filter((b) => String(b.kind || "SHOP") === kind) }))
    .filter((g) => g.items.length);
}
/** fix-loc: only an active, non-van location can be the main location. */
export const canBeMain = (b) => b && b.kind !== "VAN" && b.isActive !== false;
