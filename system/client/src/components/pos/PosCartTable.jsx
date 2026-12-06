import React from "react";
import { DraftNumberInput } from "../NumberInput.jsx";
import { ShoppingCart, X } from "lucide-react";
import { productDisplayName } from "../../utils/productName.js";
import { isUnitPriceAtOrBelowCost } from "../../utils/saleCostWarning.js";
import { lineAmount } from "../../store/cartStore.js";

/** Quantity as the person reads it: kilograms (3 decimals) for weight lines, whole pieces otherwise. */
export function shownQty(line) {
  return line.sellBy === "WEIGHT" ? Number((line.quantity / 1000).toFixed(3)) : line.quantity;
}

export function lineUnitLabel(line, t, locale) {
  const named = locale === "en" ? line.unitNameEn || line.unitName : line.unitName || line.unitNameEn;
  if (named) return named;
  return line.sellBy === "WEIGHT" ? t("pui.unit.kg") : t("pui.unit.pc");
}

const money = (n) => Number(n || 0).toFixed(2);

/**
 * fix-pui: the till's cart as a table (ITEM NAME | UNIT | STOCK | QUANTITY | PRICE | DISCOUNT | TAX |
 * SUBTOTAL | ×). Each row keeps the class names the till had (.pos-cart-line, .pos-cart-line__name,
 * .pos-qty__input, the "Free" toggle for managers). Weight lines step by 100 g and take 3 decimals.
 * The till has no per-line discount: a line given free (managers tick "Free" in the discount column)
 * shows its full amount as the discount; tax is the sale's VAT (0 % today).
 */
export default function PosCartTable({ lines, onChangeQty, onRemove, canGiveFree = false, isFree = () => false, onToggleFree, currencyLabel, t, locale }) {
  return (
    <div className="pui-cart" data-testid="pos-cart">
      <table className="pui-cart__table">
        <thead>
          <tr>
            <th className="pui-col-name" scope="col">{t("pui.col.item")}</th>
            <th className="pui-col-unit" scope="col">{t("pui.col.unit")}</th>
            <th className="pui-col-stock" scope="col">{t("pui.col.stock")}</th>
            <th className="pui-col-qty" scope="col">{t("pui.col.qty")}</th>
            <th className="pui-col-price" scope="col">{t("pui.col.price")}</th>
            <th className="pui-col-disc" scope="col">{t("pui.col.discount", { cur: currencyLabel })}</th>
            <th className="pui-col-tax" scope="col">{t("pui.col.tax")}</th>
            <th className="pui-col-sub" scope="col">{t("pui.col.subtotal")}</th>
            <th className="pui-col-x" scope="col" aria-label={t("common.delete")}>
              <X size={16} strokeWidth={3} aria-hidden />
            </th>
          </tr>
        </thead>
        {lines.length ? (
          <tbody>
            {lines.map((line) => {
              const key = line.lineKey || line.productId;
              const weight = line.sellBy === "WEIGHT";
              const free = isFree(line);
              const amount = lineAmount(line);
              const belowCost = isUnitPriceAtOrBelowCost(line.unitPrice, line.cost);
              const step = weight ? 100 : 1;
              const stockShown = weight ? Number(((line.maxStock ?? 0) / 1000).toFixed(3)) : line.maxStock ?? 0;
              return (
                <tr key={key} className={`pos-cart-line${free ? " is-free" : ""}`} data-testid="pos-cart-row" data-key={key}>
                  <td className="pui-col-name">
                    <div className="pos-cart-line__name">{productDisplayName({ name: line.name, nameEn: line.nameEn }, locale)}</div>
                    {belowCost ? (
                      <div className="pos-cart-line__warn" role="status">
                        {t("pos.belowCostLine")}
                      </div>
                    ) : null}
                  </td>
                  <td className="pui-col-unit" data-label={t("pui.col.unit")}>{lineUnitLabel(line, t, locale)}</td>
                  <td className="pui-col-stock" data-label={t("pui.col.stock")}>{stockShown}</td>
                  <td className="pui-col-qty">
                    <div className="pos-qty">
                      <button
                        type="button"
                        className="pos-qty__btn"
                        disabled={line.quantity <= step}
                        onClick={() => onChangeQty(key, line.quantity - step)}
                        aria-label="−"
                      >
                        −
                      </button>
                      {/* fix-rx: keeps what is typed ("1." / ".5" kg, an emptied box) until it is a quantity */}
                      <DraftNumberInput
                        className="pos-qty__input"
                        decimals={weight ? 3 : 0}
                        value={line.quantity}
                        toText={(q) => String(weight ? Number((q / 1000).toFixed(3)) : q)}
                        fromText={(n) => (weight ? Math.round(n * 1000) : Math.round(n))}
                        aria-label={t("pui.col.qty")}
                        onValue={(q) => onChangeQty(key, q)}
                      />
                      <button
                        type="button"
                        className="pos-qty__btn"
                        disabled={line.quantity + step > (line.maxStock ?? Infinity)}
                        onClick={() => onChangeQty(key, line.quantity + step)}
                        aria-label="+"
                      >
                        +
                      </button>
                    </div>
                  </td>
                  <td className="pui-col-price" data-label={t("pui.col.price")}>
                    {money(line.unitPrice)}
                    {weight ? <span className="pui-cart__per"> / {t("pui.unit.kg")}</span> : null}
                  </td>
                  <td className="pui-col-disc" data-label={t("pui.col.discount", { cur: currencyLabel })}>
                    <span className="pui-cart__disc">
                      {canGiveFree && onToggleFree ? (
                        <label className="pos-free-toggle" title={t("so.freeLine")}>
                          <input type="checkbox" checked={free} onChange={() => onToggleFree(key)} aria-label={t("so.freeLine")} />
                          <span>{t("so.freeLine")}</span>
                        </label>
                      ) : null}
                      <span>{free ? money(amount) : money(0)}</span>
                    </span>
                  </td>
                  <td className="pui-col-tax" data-label={t("pui.col.tax")}>{money(0)}</td>
                  <td className={`pui-col-sub pos-cart-line__line-total${free ? " pos-cart-line__free" : ""}`}>
                    {free ? t("so.free") : money(amount)}
                  </td>
                  <td className="pui-col-x">
                    <button type="button" className="pos-cart-line__remove" onClick={() => onRemove(key)} aria-label={t("common.delete")}>
                      <X size={18} strokeWidth={2.5} aria-hidden />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        ) : null}
      </table>
      {!lines.length ? (
        <div className="pui-cart__empty" data-testid="pos-cart-empty">
          <span className="pui-cart__empty-icon" aria-hidden>
            <ShoppingCart size={34} strokeWidth={1.8} />
          </span>
          <strong className="pui-cart__empty-title">{t("pui.empty.title")}</strong>
          <span className="pui-cart__empty-hint">{t("pui.empty.hint")}</span>
        </div>
      ) : null}
    </div>
  );
}
