/**
 * fix-gl phase 2: stock valuation tied to the general ledger, as of a Qatar day.
 * Quantity at the date = quantity now − stock movements after the date (every stock change is a
 * StockMovement, lib/stockLedger.js). Value = quantity × the location's unit cost (grams × cost per
 * kg / 1000 for weight goods, rounded per row, exactly as Finance's stock value). The unit cost is
 * today's weighted cost (costs are not kept per day), so a past date is quantity-exact and
 * value-approximate; today it equals Finance's stock value. Damaged stock held is valued the same
 * way (held at the date: created by then and not resolved by then).
 * Per location: stock value, inventory + damaged-stock account balances at the date, difference,
 * and (today) the amount the stock valuation entry would post (runner.valuationDifferences).
 */
import { prisma } from "../prisma.js";
import { d, lineAmount } from "../money.js";
import { qatarDayKey, qatarDayStart } from "../qatarTime.js";
import { valuationDifferences } from "./runner.js";

const DAY = 86400000;

export async function inventoryValuation(orgId, { asOfDay = qatarDayKey(), branchId = null } = {}, db = prisma) {
  const end = new Date(qatarDayStart(asOfDay).getTime() + DAY);
  const isToday = asOfDay >= qatarDayKey();
  const bw = branchId ? { branchId } : {};
  const [branches, inventory, variants, damaged, moves] = await Promise.all([
    db.branch.findMany({ where: { organizationId: orgId }, select: { id: true, name: true, nameEn: true } }),
    db.inventory.findMany({ where: { branch: { organizationId: orgId }, ...bw }, select: { productId: true, branchId: true, quantity: true, unitCost: true, product: { select: { name: true, nameEn: true, sku: true, sellBy: true } } } }),
    db.variantStock.findMany({ where: { branch: { organizationId: orgId }, ...bw }, select: { variantId: true, branchId: true, quantity: true, unitCost: true, variant: { select: { label: true, labelEn: true, sku: true, productId: true, product: { select: { name: true, nameEn: true, sku: true, sellBy: true } } } } } }),
    db.damagedStock.findMany({
      where: { organizationId: orgId, ...bw, createdAt: { lt: end }, OR: [{ status: "HELD" }, { resolvedAt: { gte: end } }] },
      select: { branchId: true, quantity: true, unitCost: true, product: { select: { name: true, nameEn: true, sku: true, sellBy: true } }, variant: { select: { label: true, labelEn: true } } },
    }),
    isToday
      ? []
      : db.$queryRawUnsafe(
          `SELECT "productId" AS p, "variantId" AS v, "branchId" AS b, COALESCE(SUM("quantityDelta"), 0)::bigint AS q
           FROM "StockMovement" WHERE "organizationId" = $1 AND "createdAt" >= $2 ${branchId ? `AND "branchId" = $3` : ""} GROUP BY 1, 2, 3`,
          orgId,
          end,
          ...(branchId ? [branchId] : []),
        ),
  ]);
  const later = new Map(moves.map((m) => [`${m.v ? `v:${m.v}` : `p:${m.p}`}|${m.b}`, Number(m.q)]));
  const bMap = new Map(branches.map((b) => [b.id, b]));
  const rows = [];
  const loc = new Map();
  const L = (b) => {
    if (!loc.has(b)) loc.set(b, { branchId: b, name: bMap.get(b)?.name || "", nameEn: bMap.get(b)?.nameEn || bMap.get(b)?.name || "", goods: 0, damaged: 0 });
    return loc.get(b);
  };
  const push = (r) => {
    if (!r.quantity) return;
    rows.push(r);
    L(r.branchId)[r.damaged ? "damaged" : "goods"] += r.value;
  };
  for (const r of inventory) {
    const qty = r.quantity - (later.get(`p:${r.productId}|${r.branchId}`) || 0);
    const cost = d(r.unitCost);
    push({ branchId: r.branchId, product: r.product.name, productEn: r.product.nameEn || r.product.name, sku: r.product.sku || "", sellBy: r.product.sellBy, quantity: qty, unitCost: cost, value: lineAmount(cost, qty, r.product.sellBy), costMissing: r.unitCost == null });
  }
  for (const r of variants) {
    const qty = r.quantity - (later.get(`v:${r.variantId}|${r.branchId}`) || 0);
    const cost = d(r.unitCost);
    const p = r.variant.product;
    push({ branchId: r.branchId, product: `${p.name} — ${r.variant.label}`, productEn: `${p.nameEn || p.name} — ${r.variant.labelEn || r.variant.label}`, sku: r.variant.sku || p.sku || "", sellBy: p.sellBy, quantity: qty, unitCost: cost, value: lineAmount(cost, qty, p.sellBy), costMissing: r.unitCost == null });
  }
  for (const r of damaged) {
    const cost = d(r.unitCost);
    const label = r.variant ? ` — ${r.variant.label}` : "";
    const labelEn = r.variant ? ` — ${r.variant.labelEn || r.variant.label}` : "";
    push({ branchId: r.branchId, product: `${r.product.name}${label}`, productEn: `${r.product.nameEn || r.product.name}${labelEn}`, sku: r.product.sku || "", sellBy: r.product.sellBy, quantity: r.quantity, unitCost: cost, value: lineAmount(cost, r.quantity, r.product.sellBy), damaged: true, costMissing: r.unitCost == null });
  }
  const gl = await db.$queryRawUnsafe(
    `SELECT l."branchId" AS b, a."systemKey" AS k, (COALESCE(SUM(l.debit), 0) - COALESCE(SUM(l.credit), 0))::bigint AS bal
     FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId" JOIN "Account" a ON a.id = l."accountId"
     WHERE l."organizationId" = $1 AND a."systemKey" IN ('INVENTORY', 'DAMAGED_STOCK') AND j.status = 'POSTED' AND j."entryDate" < $2 ${branchId ? `AND l."branchId" = $3` : ""}
     GROUP BY 1, 2`,
    orgId,
    end,
    ...(branchId ? [branchId] : []),
  );
  for (const g of gl) {
    const x = L(g.b || "");
    x[g.k === "INVENTORY" ? "glGoods" : "glDamaged"] = (x[g.k === "INVENTORY" ? "glGoods" : "glDamaged"] || 0) + Number(g.bal);
  }
  const pending = isToday ? await valuationDifferences(db, orgId) : [];
  const locations = [...loc.values()].map((x) => {
    const stock = x.goods + x.damaged;
    const ledger = (x.glGoods || 0) + (x.glDamaged || 0);
    const pend = pending.filter((p) => (p.branchId || "") === x.branchId).reduce((s, p) => s + p.diff, 0);
    return { branchId: x.branchId || null, name: x.name, nameEn: x.nameEn, goods: x.goods, damaged: x.damaged, stockValue: stock, glInventory: x.glGoods || 0, glDamaged: x.glDamaged || 0, ledger, difference: stock - ledger, pendingValuation: isToday ? pend : null };
  }).filter((x) => x.stockValue || x.ledger).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  rows.sort((a, b) => String(bMap.get(a.branchId)?.name || "").localeCompare(String(bMap.get(b.branchId)?.name || "")) || Number(Boolean(a.damaged)) - Number(Boolean(b.damaged)) || a.product.localeCompare(b.product));
  for (const r of rows) {
    r.location = bMap.get(r.branchId)?.name || "";
    r.locationEn = bMap.get(r.branchId)?.nameEn || r.location;
  }
  const total = locations.reduce((t, x) => ({ stockValue: t.stockValue + x.stockValue, ledger: t.ledger + x.ledger, difference: t.difference + x.difference }), { stockValue: 0, ledger: 0, difference: 0 });
  return { asOf: asOfDay, isToday, costBasis: isToday ? "current" : "current-cost-approximation", branchId, rows, locations, total };
}
