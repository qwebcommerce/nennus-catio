import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, resolveApiErrorMessage } from "../api/client.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import { useActiveBranchId, useBranchContext } from "../context/BranchContext.jsx";
import { formatDateTime } from "../utils/qatarDate.js";
import StockWriteOffDialog, { WRITE_OFF_REASONS } from "../components/StockWriteOffDialog.jsx";
import "../components/StockWriteOff.css";

/**
 * fix-wo: "Stock write-offs" — every write-off (date, location, product, quantity, reason, user;
 * value only with Costs → view), with filters and a CSV export, and the "New write-off" dialog.
 * docs/testing/stock-write-off.md
 */
export default function StockWriteOffs() {
  const { t, locale } = useI18n();
  const { canModule, user } = useAuth();
  const { showToast } = useToast();
  const { branches } = useBranchContext();
  const activeBranchId = useActiveBranchId();
  const en = locale === "en";
  const nm = (ar, e) => (en ? e || ar : ar || e) || "";
  const tied = user?.role !== "ADMIN" && user?.branchId ? user.branchId : "";
  const [filters, setFilters] = useState({ branchId: tied, reason: "", from: "", to: "", q: "" });
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [reload, setReload] = useState(0);
  const canCreate = canModule("stockWriteOff", "create");

  const query = useCallback(() => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) q.set(k, String(v).trim());
    return q.toString();
  }, [filters]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    const timer = setTimeout(() => {
      api(`/api/stock-writeoffs?${query()}`)
        .then((d) => live && setData(d))
        .catch((e) => live && (setData(null), setError(e.message)))
        .finally(() => live && setLoading(false));
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, reload]);

  const set = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.value }));
  const rows = data?.rows || [];
  const withCosts = Boolean(data?.costs);

  const exportCsv = async () => {
    const res = await fetch(`${import.meta.env.VITE_API_URL || ""}/api/stock-writeoffs?format=csv&lang=${en ? "en" : "ar"}&${query()}`, { credentials: "include" });
    if (!res.ok) {
      showToast(resolveApiErrorMessage(await res.json().catch(() => null), "Download failed"), "error");
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = `stock-writeoffs-${en ? "en" : "ar"}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast(t("wo.exported"), "success");
  };

  const openPhoto = async (id) => {
    try {
      const link = await api(`/api/stock-writeoffs/${id}/photo`);
      window.open(link.url, "_blank", "noopener");
    } catch (e) {
      showToast(e.message, "error");
    }
  };

  const unit = (r) => (r.sellBy === "WEIGHT" ? t("ops.sr.kg") : t("ops.sr.pc"));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }} data-testid="wo-page">
      <div style={{ display: "grid", gap: 10, minWidth: 0 }}>
        <h1 style={{ margin: 0 }}>{t("wo.listTitle")}</h1>
        <p style={{ margin: 0, color: "var(--muted)", fontSize: 14 }}>{t("wo.listIntro")}</p>
        {canModule("warehouses", "edit") ? (
          <p style={{ margin: 0, fontSize: 14 }}><Link to="/count" data-testid="wo-report-link">{t("count.title")}</Link></p>
        ) : null}
        <div className="card wo-filters">
          <label className="ux-field">
            <span>{t("wo.colLocation")}</span>
            <select value={filters.branchId} onChange={set("branchId")} disabled={Boolean(tied)} data-testid="wo-f-location">
              {!tied ? <option value="">{t("wo.allLocations")}</option> : null}
              {branches.filter((b) => !tied || b.id === tied).map((b) => <option key={b.id} value={b.id}>{nm(b.name, b.nameEn)}</option>)}
            </select>
          </label>
          <label className="ux-field">
            <span>{t("wo.colReason")}</span>
            <select value={filters.reason} onChange={set("reason")} data-testid="wo-f-reason">
              <option value="">{t("wo.allReasons")}</option>
              {WRITE_OFF_REASONS.map((c) => <option key={c} value={c}>{t(`wo.reason.${c}`)}</option>)}
            </select>
          </label>
          <label className="ux-field">
            <span>{t("wo.from")}</span>
            <input type="date" value={filters.from} onChange={set("from")} data-testid="wo-f-from" />
          </label>
          <label className="ux-field">
            <span>{t("wo.to")}</span>
            <input type="date" value={filters.to} onChange={set("to")} data-testid="wo-f-to" />
          </label>
          <label className="ux-field">
            <span>{t("wo.search")}</span>
            <input type="search" value={filters.q} onChange={set("q")} placeholder={t("products.searchPlaceholder")} data-testid="wo-f-q" />
          </label>
          <div className="wo-actions">
            {canCreate ? (
              <button type="button" className="btn-touch ux-btn ux-btn--primary" onClick={() => setDialog(true)} data-testid="wo-new">{t("wo.new")}</button>
            ) : null}
            <button type="button" className="btn-touch ux-btn" onClick={exportCsv} data-testid="wo-csv">{t("wo.csv")}</button>
          </div>
        </div>
        {error ? <div role="alert" className="vr-alert" data-testid="wo-error">{error}</div> : null}
      </div>

      <div className="card" style={{ minWidth: 0 }}>
        <div className="wo-summary">
          <span data-testid="wo-count">{t("wo.count", { n: String(rows.length) })}</span>
          {withCosts ? <span data-testid="wo-total">{t("wo.total", { v: data.costs.totalValue })}</span> : null}
          {loading ? <span className="vr-muted">{t("common.loading")}</span> : null}
        </div>
        <div className="wo-table-wrap">
          <table className="wo-table">
            <thead>
              <tr>
                <th>{t("wo.colDate")}</th>
                <th>{t("wo.colLocation")}</th>
                <th>{t("wo.colProduct")}</th>
                <th className="num">{t("wo.colQty")}</th>
                <th>{t("wo.colReason")}</th>
                <th>{t("wo.colUser")}</th>
                {withCosts ? <th className="num" data-testid="wo-col-value">{t("wo.colValue")}</th> : null}
                <th>{t("wo.colPhoto")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} data-testid="wo-row" data-id={r.id} data-reason={r.reasonCode}>
                  <td data-label={t("wo.colDate")}>{formatDateTime(r.createdAt, locale)}</td>
                  <td data-label={t("wo.colLocation")}>{en ? r.branchNameEn : r.branchName}</td>
                  <td data-label={t("wo.colProduct")}>{en ? r.productNameEn : r.productName}</td>
                  <td className="num" data-label={t("wo.colQty")} data-testid="wo-row-qty"><span dir="ltr">{r.shown} {unit(r)}</span></td>
                  <td data-label={t("wo.colReason")} data-testid="wo-row-reason">
                    {t(`wo.reason.${r.reasonCode}`)}
                    {r.note ? <span className="wo-note-text">{r.note}</span> : null}
                  </td>
                  <td data-label={t("wo.colUser")}>{en ? r.userNameEn : r.userName}</td>
                  {withCosts ? <td className="num" data-label={t("wo.colValue")} data-testid="wo-row-value">{r.lineValue ?? "—"}</td> : null}
                  <td data-label={t("wo.colPhoto")}>
                    {r.hasPhoto ? <button type="button" className="btn-touch ux-btn" onClick={() => openPhoto(r.id)} data-testid="wo-row-photo">{t("wo.viewPhoto")}</button> : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && !rows.length ? <p className="vr-muted" data-testid="wo-empty">{t("wo.empty")}</p> : null}
        </div>
      </div>
      <StockWriteOffDialog
        open={dialog}
        branchId={filters.branchId || tied || activeBranchId || ""}
        onClose={() => setDialog(false)}
        onSaved={() => setReload((n) => n + 1)}
      />
    </div>
  );
}
