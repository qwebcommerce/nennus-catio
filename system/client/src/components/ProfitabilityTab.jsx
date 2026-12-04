import React, { useEffect, useState } from "react";
import { api } from "../api/client.js";
import { CsvButton, Tiles, money2 } from "./AnalyticsShared.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import "./ProductPricing.css";

/**
 * fix-pp: product profitability on the Analytics page (Finance → view and Costs → view): per
 * product and per category for the chosen range and location, with the reconciliation that ties
 * the products' gross profit to Finance's gross profit. CSV like the other analytics lists.
 */
export default function ProfitabilityTab({ qs, setMsg }) {
  const { t, locale } = useI18n();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState("product");
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setMsg("");
    api(`/api/analytics/profitability?${qs}`)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setMsg(e.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [qs]);
  if (!data) return <p className="fd-muted">{loading ? t("an.loading") : ""}</p>;
  const tot = data.totals;
  const pct = (v) => (v == null ? "—" : `${Number(v).toFixed(1)}%`);
  const name = (r) => (locale === "en" ? r.nameEn : r.name);
  const cat = (r) => (locale === "en" ? r.categoryEn : r.category) || t("an.pr.noCategory");
  const qty = (v, unit) => `${v} ${t(`an.unit.${unit}`)}`;
  const rec = data.reconciliation;
  const recRows = [
    ["an.pr.reconProducts", rec.productGrossProfit, "products"],
    ["an.pr.reconCharges", rec.saleCharges, "charges"],
    ["an.pr.reconRefunds", -rec.refundsWithoutLines, "refunds"],
    ["an.pr.reconSo", rec.salesOrderOther, "so"],
    ["an.pr.reconVan", -rec.vanReturnsWithoutLines, "van"],
    ["an.pr.reconServices", rec.services, "services"],
    ["an.pr.reconComplimentary", -rec.complimentary, "complimentary"],
    ["an.pr.reconFreight", -rec.freightOnSold, "freight"],
  ];
  return (
    <>
      <p className="fd-muted" style={{ margin: 0 }}>{t("an.pr.intro")}</p>
      <Tiles items={[
        { label: t("an.pr.revenue"), value: money2(tot.revenue) },
        { label: t("an.pr.cost"), value: money2(tot.cost) },
        { label: t("an.pr.profit"), value: money2(tot.grossProfit), tone: tot.grossProfit < 0 ? "bad" : "ok" },
        { label: t("an.pr.margin"), value: pct(tot.marginPct), tone: "info" },
        { label: t("an.pr.products"), value: tot.products },
      ]} />
      <section className="card fd-card" data-testid="profit-section">
        <div className="fd-head">
          <h2>{view === "product" ? t("an.pr.byProduct") : t("an.pr.byCategory")}</h2>
          <span style={{ display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn-touch" aria-pressed={view === "product"} data-testid="profit-view-product" onClick={() => setView("product")}>{t("an.pr.byProduct")}</button>
            <button type="button" className="btn-touch" aria-pressed={view === "category"} data-testid="profit-view-category" onClick={() => setView("category")}>{t("an.pr.byCategory")}</button>
            <CsvButton list={view === "product" ? "product-profit" : "category-profit"} query={qs} onError={setMsg} />
          </span>
        </div>
        {!data.products.length ? <p className="fd-muted">{t("an.noData")}</p> : view === "product" ? (
          <div className="an-table-wrap">
            <table className="fd-table" data-testid="profit-products">
              <thead>
                <tr>
                  <th>{t("an.pr.product")}</th>
                  <th>{t("an.pr.category")}</th>
                  <th className="num">{t("an.pr.sold")}</th>
                  <th className="num">{t("an.pr.returned")}</th>
                  <th className="num">{t("an.pr.revenue")}</th>
                  <th className="num">{t("an.pr.cost")}</th>
                  <th className="num">{t("an.pr.profit")}</th>
                  <th className="num">{t("an.pr.margin")}</th>
                </tr>
              </thead>
              <tbody>
                {data.products.map((r) => (
                  <tr key={r.productId} data-product={r.productId}>
                    <td>
                      {name(r)}
                      {r.linesWithoutCost ? <div className="pp-badge pp-badge--none">{t("an.pr.noCostLines", { n: r.linesWithoutCost })}</div> : null}
                    </td>
                    <td>{cat(r)}</td>
                    <td className="num">{qty(r.soldQty, r.unit)}</td>
                    <td className="num">{r.returnedQty ? qty(r.returnedQty, r.unit) : "—"}</td>
                    <td className="num">{money2(r.revenue)}</td>
                    <td className="num">{money2(r.cost)}</td>
                    <td className="num">{money2(r.grossProfit)}</td>
                    <td className="num">{pct(r.marginPct)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="an-total">
                  <td colSpan={4}>{t("an.total")}</td>
                  <td className="num">{money2(tot.revenue)}</td>
                  <td className="num">{money2(tot.cost)}</td>
                  <td className="num" data-testid="profit-total">{money2(tot.grossProfit)}</td>
                  <td className="num">{pct(tot.marginPct)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <div className="an-table-wrap">
            <table className="fd-table" data-testid="profit-categories">
              <thead>
                <tr>
                  <th>{t("an.pr.category")}</th>
                  <th className="num">{t("an.pr.products")}</th>
                  <th className="num">{t("an.pr.revenue")}</th>
                  <th className="num">{t("an.pr.cost")}</th>
                  <th className="num">{t("an.pr.profit")}</th>
                  <th className="num">{t("an.pr.margin")}</th>
                </tr>
              </thead>
              <tbody>
                {data.categories.map((c) => (
                  <tr key={c.categoryId || "none"}>
                    <td>{cat(c)}</td>
                    <td className="num">{c.products}</td>
                    <td className="num">{money2(c.revenue)}</td>
                    <td className="num">{money2(c.cost)}</td>
                    <td className="num">{money2(c.grossProfit)}</td>
                    <td className="num">{pct(c.marginPct)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="an-total">
                  <td colSpan={2}>{t("an.total")}</td>
                  <td className="num">{money2(tot.revenue)}</td>
                  <td className="num">{money2(tot.cost)}</td>
                  <td className="num">{money2(tot.grossProfit)}</td>
                  <td className="num">{pct(tot.marginPct)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
      <section className="card fd-card" data-testid="profit-recon">
        <h2>{t("an.pr.reconTitle")}</h2>
        <div className="an-table-wrap">
          <table className="fd-table">
            <tbody>
              {recRows.map(([key, value, id]) => (
                <tr key={id} data-recon={id}>
                  <td>{t(key)}</td>
                  <td className="num">{money2(value)}</td>
                </tr>
              ))}
              <tr className="an-total">
                <td>{t("an.pr.reconFinance")}</td>
                <td className="num" data-testid="recon-finance">{money2(rec.financeGrossProfit)}</td>
              </tr>
              <tr>
                <td>{t("an.pr.reconDiff")}</td>
                <td className="num" data-testid="recon-diff">{Number(rec.difference) === 0 ? `0.00 · ${t("an.pr.reconOk")}` : money2(rec.difference)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
