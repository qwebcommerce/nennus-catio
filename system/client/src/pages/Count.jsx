import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import { useActiveBranchId, useBranchContext } from "../context/BranchContext.jsx";
import { scanBeep, useBarcodeScanner } from "../hooks/useBarcodeScanner.js";
import { normalizeBarcode, sameCode } from "../utils/barcode.js";
import { formatDateTime } from "../utils/qatarDate.js";
import { printDocument } from "../utils/printDocument.js";
import { downloadExport } from "../components/BizShared.jsx";
import { CompanyHeader } from "../components/docs/CompanyHeader.jsx";
// fix-wo: the "Write off" action (the report itself stays read-only)
import StockWriteOffDialog from "../components/StockWriteOffDialog.jsx";
import "./Ops.css";

/**
 * fix-ops: "Stock report" (AR «تقرير المخزون»), read-only. It replaces "Stock count & adjustment":
 * stock is no longer counted or adjusted by hand here (the server refuses it with
 * MANUAL_STOCK_DISABLED). Quantities change only through purchases, transfers, damaged stock,
 * sales and returns. Per location or all locations; average cost and value only with Costs → view.
 * docs/testing/stock-report-toasts.md
 */
const ALL = "__all__";

const rowHay = (r) =>
  [r.name, r.nameEn, r.variantLabel, r.variantLabelEn, r.sku, r.barcode].filter(Boolean).join(" ").toLowerCase();

export default function Count() {
  const { t, locale } = useI18n();
  const { canModule } = useAuth();
  const { showToast } = useToast();
  const activeBranchId = useActiveBranchId();
  const { branches } = useBranchContext();
  const [location, setLocation] = useState(activeBranchId || ALL);
  const [categoryId, setCategoryId] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [filter, setFilter] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(null);
  const [exporting, setExporting] = useState("");
  const canExport = canModule("warehouses", "export");
  // fix-wo: write-off dialog ({ item } or {} for the page button) and a reload after a write-off.
  const canWriteOff = canModule("stockWriteOff", "create");
  const [writeOff, setWriteOff] = useState(null);
  const [reload, setReload] = useState(0);
  const en = locale === "en";
  const nm = (ar, e) => (en ? e || ar : ar || e) || "";

  // The location picked at the top of the app is the default; changing it there follows here.
  useEffect(() => {
    if (activeBranchId) setLocation(activeBranchId);
  }, [activeBranchId]);

  const query = useCallback(
    (extra = {}) => {
      const q = new URLSearchParams();
      if (location && location !== ALL) q.set("branchId", location);
      if (categoryId) q.set("categoryId", categoryId);
      if (lowOnly) q.set("lowOnly", "1");
      for (const [k, v] of Object.entries(extra)) if (v) q.set(k, v);
      return q.toString();
    },
    [location, categoryId, lowOnly],
  );

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    api(`/api/stock-report?${query()}`)
      .then((d) => { if (live) setData(d); })
      .catch((e) => { if (live) { setData(null); setError(e.message || t("errors.generic")); } })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [query, reload]);

  const rows = useMemo(() => {
    const list = data?.rows || [];
    const needle = normalizeBarcode(filter).toLowerCase().trim();
    return needle ? list.filter((r) => rowHay(r).includes(needle)) : list;
  }, [data, filter]);
  const withCosts = Boolean(data?.withCosts);
  const shownValue = useMemo(() => {
    if (!withCosts) return null;
    return rows.reduce((s, r) => s + Math.round(Number(r.lineValue || 0) * 100), 0) / 100;
  }, [rows, withCosts]);

  // A scan finds the item, filters the list to it and puts the focus on its row (nothing is changed).
  useBarcodeScanner((code) => {
    const hit = (data?.rows || []).find((r) => sameCode(r.barcode, code) || sameCode(r.sku, code));
    if (!hit) {
      scanBeep(false);
      showToast(t("pos.barcodeMiss", { code }), "error");
      return;
    }
    scanBeep(true);
    setFilter(code);
    setTimeout(() => {
      const el = document.querySelector(`[data-count-key="${CSS.escape(hit.key)}"]`);
      el?.focus();
    }, 50);
  }, !writeOff);

  const doExport = async (format) => {
    setExporting(format);
    try {
      const msg = await downloadExport("stockreport", format, locale, query({ q: normalizeBarcode(filter).trim() }));
      if (msg) showToast(msg, "error");
      else showToast(t("ops.sr.exported"), "success");
    } finally {
      setExporting("");
    }
  };

  const here = branches.find((b) => b.id === location);
  const locName = location === ALL ? t("ops.sr.allLocations") : nm(here?.name, here?.nameEn);
  const unitText = (r) => (r.sellBy === "WEIGHT" ? t("ops.sr.kg") : nm(r.unitName, r.unitNameEn) || t("ops.sr.pc"));
  const cols = 6 + (withCosts ? 2 : 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }} data-testid="stock-report">
      <div className="dashboard-print-hide" style={{ display: "grid", gap: 10, minWidth: 0 }}>
        <h1 style={{ margin: 0 }}>{t("count.title")}</h1>
        <p style={{ margin: 0, color: "var(--muted)", fontSize: 14 }} data-testid="sr-intro">{t("ops.sr.intro")}</p>
        {canModule("returns", "view") ? (
          <p style={{ margin: 0, fontSize: 14 }}>
            <Link to="/damaged-stock" data-testid="damaged-link">{t("vr.damagedTitle")}</Link> — {t("vr.damagedCountHint")}
          </p>
        ) : null}
        <div className="card ops-sr-filters">
          <label className="ux-field">
            <span>{t("ops.sr.location")}</span>
            <select value={location} onChange={(e) => { setLocation(e.target.value); setOpen(null); }} data-testid="sr-location">
              <option value={ALL}>{t("ops.sr.allLocations")}</option>
              {branches.filter((b) => b.isActive !== false || b.id === location).map((b) => (
                <option key={b.id} value={b.id}>{nm(b.name, b.nameEn)}</option>
              ))}
            </select>
          </label>
          <label className="ux-field ops-sr-filters__wide">
            <span>{t("ops.sr.search")}</span>
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t("products.searchPlaceholder")}
              data-testid="sr-search"
            />
          </label>
          <label className="ux-field">
            <span>{t("ops.sr.category")}</span>
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} data-testid="sr-category">
              <option value="">{t("ops.sr.allCategories")}</option>
              {(data?.categories || []).map((c) => <option key={c.id} value={c.id}>{nm(c.name, c.nameEn)}</option>)}
            </select>
          </label>
          <label className="ops-sr-check">
            <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} data-testid="sr-low-only" />
            <span>{t("ops.sr.lowOnly")}</span>
          </label>
          <div className="ops-sr-actions">
            {canExport ? (
              <>
                <button type="button" className="btn-touch ux-btn" onClick={() => doExport("csv")} disabled={Boolean(exporting)} data-testid="sr-export-csv">{t("ops.sr.csv")}</button>
                <button type="button" className="btn-touch ux-btn" onClick={() => doExport("xlsx")} disabled={Boolean(exporting)} data-testid="sr-export-xlsx">{t("ops.sr.excel")}</button>
              </>
            ) : null}
            <button type="button" className="btn-touch ux-btn ux-btn--primary" onClick={() => printDocument({ delayMs: 100 })} data-testid="sr-print">{t("ops.sr.print")}</button>
            {canWriteOff ? (
              <button type="button" className="btn-touch ux-btn ux-btn--danger" onClick={() => setWriteOff({})} data-testid="sr-writeoff">{t("wo.actionLong")}</button>
            ) : null}
            {canModule("stockWriteOff", "view") ? (
              <Link to="/stock-writeoffs" className="btn-touch ux-btn ops-sr-linkbtn" data-testid="sr-writeoff-history">{t("wo.historyLink")}</Link>
            ) : null}
          </div>
        </div>
        {error ? <div role="alert" className="vr-alert" data-testid="sr-error">{error}</div> : null}
      </div>

      <div className="dashboard-print-area card" style={{ minWidth: 0 }}>
        <div className="ops-sr-print-head">
          <CompanyHeader />
          <h2 style={{ margin: "4px 0", fontSize: 18 }}>{t("count.title")} — {locName}</h2>
          <p className="vr-muted">{formatDateTime(new Date(), locale)}</p>
        </div>
        <div className="ops-sr-summary" data-testid="sr-summary">
          <span data-testid="sr-count">{t("ops.sr.items", { n: String(rows.length) })}</span>
          <span data-testid="sr-low-count">{t("ops.sr.lowCount", { n: String(rows.filter((r) => r.low).length) })}</span>
          {withCosts ? <span data-testid="sr-total-value">{t("ops.sr.totalValue", { v: shownValue.toFixed(2) })}</span> : null}
          {loading ? <span className="vr-muted">{t("common.loading")}</span> : null}
        </div>
        <div className="ops-sr-table-wrap">
          <table className="ops-sr-table">
            <thead>
              <tr>
                <th>{t("ops.sr.colProduct")}</th>
                <th>{t("ops.sr.colCode")}</th>
                <th className="num">{t("ops.sr.colOnHand")}</th>
                <th>{t("ops.sr.colUnit")}</th>
                <th className="num">{location === ALL ? t("ops.sr.colLowAt") : t("ops.sr.colLowLevel")}</th>
                {withCosts ? <th className="num" data-testid="sr-col-cost">{t("ops.sr.colAvgCost")}</th> : null}
                {withCosts ? <th className="num" data-testid="sr-col-value">{t("ops.sr.colValue")}</th> : null}
                <th className="dashboard-print-hide">{t("ops.sr.colHistory")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <React.Fragment key={r.key}>
                  <tr
                    data-testid="sr-row"
                    data-key={r.key}
                    data-count-key={r.key}
                    data-qty={r.onHand}
                    data-low={r.low ? "1" : "0"}
                    tabIndex={-1}
                    className={r.low ? "ops-sr-row--low" : undefined}
                  >
                    <td>{nm(r.name, r.nameEn)}{r.variantLabel ? ` — ${nm(r.variantLabel, r.variantLabelEn)}` : ""}{r.isActive ? "" : ` · ${t("setup.inactive")}`}</td>
                    <td dir="ltr" className="ops-sr-code">{[r.sku, r.barcode].filter(Boolean).join(" · ") || "—"}</td>
                    <td className="num" data-testid="sr-qty">{r.shown}</td>
                    <td>{unitText(r)}</td>
                    <td className="num">
                      {location === ALL ? (r.lowAt ? t("ops.sr.lowAtN", { n: String(r.lowAt) }) : "—") : r.minShown ?? "—"}
                      {r.low ? <span className="ops-sr-low" data-testid="sr-low-badge">{t("ops.sr.low")}</span> : null}
                    </td>
                    {withCosts ? <td className="num" data-testid="sr-cost">{r.avgCost ?? "—"}</td> : null}
                    {withCosts ? <td className="num" data-testid="sr-value">{r.lineValue}</td> : null}
                    <td className="dashboard-print-hide">
                      <button
                        type="button"
                        className="btn-touch ux-btn"
                        aria-expanded={open === r.key}
                        onClick={() => setOpen(open === r.key ? null : r.key)}
                        data-testid="sr-history-btn"
                      >
                        {open === r.key ? t("ops.sr.hide") : t("ops.sr.history")}
                      </button>
                      {canWriteOff && location !== ALL && r.onHand > 0 && r.isActive ? (
                        <button
                          type="button"
                          className="btn-touch ux-btn ops-sr-wo"
                          onClick={() => setWriteOff({ item: r })}
                          aria-label={t("wo.rowAction", { name: nm(r.name, r.nameEn) })}
                          data-testid="sr-row-writeoff"
                        >
                          {t("wo.action")}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                  {open === r.key ? (
                    <tr className="dashboard-print-hide">
                      <td colSpan={cols}>
                        <Movements row={r} branchId={location === ALL ? "" : location} key={reload} />
                      </td>
                    </tr>
                  ) : null}
                </React.Fragment>
              ))}
            </tbody>
          </table>
          {!loading && !rows.length ? <p className="vr-muted" data-testid="sr-empty">{t("ops.sr.empty")}</p> : null}
        </div>
      </div>
      {canWriteOff ? (
        <StockWriteOffDialog
          open={Boolean(writeOff)}
          branchId={location === ALL ? "" : location}
          item={writeOff?.item || null}
          onClose={() => setWriteOff(null)}
          onSaved={() => setReload((n) => n + 1)}
        />
      ) : null}
    </div>
  );
}

/** The latest ledger movements of one item (read-only). */
function Movements({ row, branchId }) {
  const { t, locale } = useI18n();
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const q = new URLSearchParams({ productId: row.productId, limit: "15" });
    if (row.variantId) q.set("variantId", row.variantId);
    if (branchId) q.set("branchId", branchId);
    api(`/api/stock-report/movements?${q}`).then(setList).catch((e) => setError(e.message));
  }, [row.productId, row.variantId, branchId]);
  if (error) return <div role="alert" className="vr-alert">{error}</div>;
  if (!list) return <p className="vr-muted">{t("common.loading")}</p>;
  if (!list.length) return <p className="vr-muted" data-testid="sr-moves-empty">{t("ops.sr.noMoves")}</p>;
  const en = locale === "en";
  return (
    <ul className="ops-sr-moves" data-testid="sr-moves">
      {list.map((m) => (
        <li key={m.id} data-testid="sr-move" data-reason={m.reason} data-kind={m.kind || m.reason}>
          <span className="ops-sr-moves__when">{formatDateTime(m.createdAt, locale)}</span>
          <span className="ops-sr-moves__what">
            {m.writeOff ? t("wo.move", { reason: t(`wo.reason.${m.writeOff.reasonCode}`) }) : t(`ops.sr.reason.${m.reason}`)}
            {m.writeOff?.note ? ` · ${m.writeOff.note}` : ""}
            {m.reference ? ` · ${m.reference}` : ""}
          </span>
          <strong dir="ltr" className={m.quantityDelta < 0 ? "ops-sr-out" : "ops-sr-in"}>{m.shown}</strong>
          <span className="vr-muted">{en ? m.branchNameEn : m.branchName}{m.userName ? ` · ${en ? m.userNameEn : m.userName}` : ""}</span>
        </li>
      ))}
    </ul>
  );
}
