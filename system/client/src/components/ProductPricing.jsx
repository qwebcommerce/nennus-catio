import React from "react";
import { divRound, money2, toDirhams } from "../utils/money.js";
import { branchDisplayName } from "../utils/displayLabels.js";
import "./ProductPricing.css";

/**
 * fix-pp: purchase price vs selling prices on the product form (docs/testing/product-pricing.md).
 * Money math in whole dirhams (NFR-03). Staff without Costs → view never get here with a cost:
 * the server leaves cost fields out, and the cost parts are not rendered for them.
 */

const filled = (v) => v != null && String(v).trim() !== "" && Number.isFinite(Number(String(v).replace(",", ".")));

/** { profit, marginPct, markupPct } in dirhams / percent (1 decimal), or null without both prices. */
export function marginFigures(price, cost) {
  if (!filled(price) || !filled(cost)) return null;
  const p = toDirhams(price);
  const c = toDirhams(cost);
  const profit = p - c;
  return {
    profit,
    marginPct: p > 0 ? divRound(profit * 1000, p) / 10 : null,
    markupPct: c > 0 ? divRound(profit * 1000, c) / 10 : null,
  };
}

const pctText = (v) => (v == null ? "—" : `${v.toFixed(1)}%`);

/** One line of the live calculation: retail or wholesale. */
function MarginLine({ label, price, cost, unit, t, testId }) {
  const m = marginFigures(price, cost);
  if (!m) return null;
  const below = m.profit < 0;
  const zero = m.profit === 0;
  return (
    <div className={`pp-calc__row${below ? " is-bad" : zero ? " is-warn" : ""}`} data-testid={testId}>
      <span className="pp-calc__label">{label}</span>
      <span className="pp-calc__fig">
        <small>{t("pp.profitPer", { unit })}</small>
        <b data-testid={`${testId}-profit`}>{money2(m.profit)}</b>
      </span>
      <span className="pp-calc__fig">
        <small>{t("pp.margin")}</small>
        <b data-testid={`${testId}-margin`}>{pctText(m.marginPct)}</b>
      </span>
      <span className="pp-calc__fig">
        <small>{t("pp.markup")}</small>
        <b data-testid={`${testId}-markup`}>{pctText(m.markupPct)}</b>
      </span>
      {below ? (
        <span className="pp-calc__alert" role="alert" data-testid={`${testId}-below`}>{t("pp.belowCost", { price: label })}</span>
      ) : zero ? (
        <span className="pp-calc__alert" data-testid={`${testId}-zero`}>{t("pp.noProfit")}</span>
      ) : null}
    </div>
  );
}

/** Live profit / margin / markup for retail and wholesale, or the "no purchase price" note. */
export function MarginPanel({ price, wholesalePrice, cost, sellBy, t }) {
  const unit = sellBy === "WEIGHT" ? t("pp.unitKg") : t("pp.unitPiece");
  if (!filled(cost)) {
    return (
      <p className="pp-note" data-testid="pp-no-cost">{t("pp.noCostNote")}</p>
    );
  }
  return (
    <div className="pp-calc" data-testid="pp-calc">
      <MarginLine label={t("pp.retail")} price={price} cost={cost} unit={unit} t={t} testId="pp-retail" />
      {filled(wholesalePrice) ? <MarginLine label={t("pp.wholesale")} price={wholesalePrice} cost={cost} unit={unit} t={t} testId="pp-wholesale-line" /> : null}
      <p className="pp-calc__help">{t("pp.formulaHelp")}</p>
    </div>
  );
}

/**
 * Current average cost per location (from stock) where it differs from the purchase price entered,
 * and locations holding stock without any cost yet.
 */
export function AverageCosts({ locations, cost, sellBy, t, locale, testId = "pp-avg" }) {
  const entered = filled(cost) ? toDirhams(cost) : null;
  const rows = (locations || []).filter((r) => {
    if (r.unitCost == null || r.unitCost === "") return Number(r.quantity) > 0;
    return entered == null || toDirhams(r.unitCost) !== entered;
  });
  if (!rows.length) return null;
  const qty = (q) => (sellBy === "WEIGHT" ? `${(Number(q) / 1000).toFixed(3)} kg` : String(q));
  const name = (r) => branchDisplayName({ name: r.location, nameEn: r.locationEn }, locale) || r.location;
  return (
    <div className="pp-avg" data-testid={testId}>
      <b>{t("pp.avgTitle")}</b>
      <ul>
        {rows.map((r) => (
          <li key={r.branchId} data-testid={`${testId}-row`}>
            <span>{name(r)}</span>
            <span className="pp-avg__qty">{t("pp.onHand", { qty: qty(r.quantity) })}</span>
            {r.unitCost == null || r.unitCost === "" ? (
              <span className="pp-avg__none">{entered != null ? t("pp.avgWillFill") : t("pp.avgNone")}</span>
            ) : (
              <b>{t("pp.avgValue", { cost: Number(r.unitCost).toFixed(2) })}</b>
            )}
          </li>
        ))}
      </ul>
      <p className="pp-calc__help">{t("pp.avgHelp")}</p>
    </div>
  );
}

/**
 * The three price fields of the product form, with the live calculation and the average costs.
 * `values`: { cost, price, wholesalePrice }; `onChange(patch)`.
 */
export function PricingFields({ values, onChange, sellBy, piecesPerCarton, canSeeCosts, canEditCosts, avgLocations, t, locale, inputStyle }) {
  const perKg = sellBy === "WEIGHT";
  const carton = !perKg && Number(piecesPerCarton) >= 2 ? Math.trunc(Number(piecesPerCarton)) : 0;
  const cartonOf = (v) => (filled(v) && carton ? money2(toDirhams(v) * carton) : null);
  return (
    <fieldset className="pp-prices" data-testid="pp-prices">
      <legend>{t("pp.pricesTitle")}</legend>
      <div className="pp-grid">
        {canSeeCosts ? (
          <label className="pp-field">
            <span>{perKg ? t("pp.costPerKg") : t("pp.costPerPiece")}</span>
            <input
              style={inputStyle}
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              value={values.cost ?? ""}
              disabled={!canEditCosts}
              onChange={(e) => onChange({ cost: e.target.value })}
              data-testid="pp-cost"
            />
            <small>{t("pp.costHint")}</small>
            {cartonOf(values.cost) ? <small data-testid="pp-cost-carton">{t("pp.perCarton", { n: carton, amount: cartonOf(values.cost) })}</small> : null}
          </label>
        ) : null}
        <label className="pp-field">
          <span>{perKg ? t("pp.sellingPerKg") : t("pp.sellingPrice")} *</span>
          <input
            style={inputStyle}
            type="number"
            min={0}
            step="0.01"
            inputMode="decimal"
            required
            value={values.price ?? ""}
            onChange={(e) => onChange({ price: e.target.value })}
            data-testid="pp-price"
          />
          <small>{t("pp.sellingHint")}</small>
          {cartonOf(values.price) ? <small>{t("pp.perCarton", { n: carton, amount: cartonOf(values.price) })}</small> : null}
        </label>
        <label className="pp-field">
          <span>{t("pp.wholesalePrice")}</span>
          <input
            style={inputStyle}
            type="number"
            min={0}
            step="0.01"
            inputMode="decimal"
            value={values.wholesalePrice ?? ""}
            onChange={(e) => onChange({ wholesalePrice: e.target.value })}
            data-testid="pp-wholesale"
          />
          <small>{t("pp.wholesaleHint")}</small>
        </label>
      </div>
      {canSeeCosts ? (
        <>
          <MarginPanel price={values.price} wholesalePrice={values.wholesalePrice} cost={values.cost} sellBy={sellBy} t={t} />
          <AverageCosts locations={avgLocations} cost={values.cost} sellBy={sellBy} t={t} locale={locale} />
        </>
      ) : null}
    </fieldset>
  );
}

/** Compact margin text for a variant row (and the products list). */
export function MarginBadge({ price, cost, t, testId }) {
  const m = marginFigures(price, cost);
  if (!m) return <span className="pp-badge pp-badge--none" data-testid={testId}>{t("pp.noCostShort")}</span>;
  const tone = m.profit < 0 ? "bad" : m.profit === 0 ? "warn" : "ok";
  return (
    <span className={`pp-badge pp-badge--${tone}`} data-testid={testId}>
      {t("pp.marginShort", { pct: pctText(m.marginPct), profit: money2(m.profit) })}
    </span>
  );
}
