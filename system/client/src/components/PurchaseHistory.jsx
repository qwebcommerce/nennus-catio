import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, editErrorMessage, resolveApiErrorMessage } from "../api/client.js";
import { useI18n } from "../context/LanguageContext.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import { formatDate } from "../utils/qatarDate.js";
import { branchDisplayName } from "../utils/displayLabels.js";
import "./PurchaseHistory.css";

/**
 * fix-ph: purchase history (docs/testing/purchase-history.md). Every purchase — the quick receive and
 * purchase orders — with supplier, contact, location, items, total, paid, payment status, due and
 * received status. Search (number, supplier name, phone) and filters run on the server; the export
 * has the same columns. Actions open the purchase's own page (/purchases/:id) where the full
 * details, edit, delete and return live.
 */
export const PAYMENT_FILTERS = ["", "PAID", "PARTIAL", "DUE", "RETURNED", "DELETED"];

export function PayBadge({ row }) {
  const { t } = useI18n();
  const cls = row.paymentState === "PAID" ? "biz-badge--ok" : row.paymentState === "PARTIAL" ? "biz-badge--warn" : "biz-badge--bad";
  return (
    <span className="ph-badges">
      {row.voidedAt ? <span className="biz-badge biz-badge--bad" data-testid="ph-deleted">{t("ph.st.DELETED")}</span> : <span className={`biz-badge ${cls}`} data-testid="ph-pay" data-state={row.paymentState}>{t(`ph.st.${row.paymentState}`)}</span>}
      {row.recordState === "RETURNED" || row.recordState === "PART_RETURNED" ? <span className="biz-badge biz-badge--warn" data-testid="ph-ret" data-state={row.recordState}>{t(`ph.st.${row.recordState}`)}</span> : null}
    </span>
  );
}

export function receivedText(row, t) {
  if (row.status === "DRAFT") return t("ph.draft");
  if (row.status === "CANCELLED") return t("ph.cancelled");
  return t(`ph.rc.${row.receivedState}`);
}

/** Debounced value (search box). */
function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

export default function PurchaseHistory({ branchId = "", refreshKey = null, compact = false }) {
  const { t, locale } = useI18n();
  const { canModule } = useAuth();
  const { showToast } = useToast();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [payment, setPayment] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const dq = useDebounced(q);
  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (dq.trim()) p.set("q", dq.trim());
    if (payment) p.set("payment", payment);
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    if (branchId) p.set("branchId", branchId);
    return p.toString();
  }, [dq, payment, from, to, branchId]);
  const gen = useRef(0);
  useEffect(() => setPage(1), [query]);
  useEffect(() => {
    const my = ++gen.current;
    setErr("");
    api(`/api/purchase-orders/history?${query}&page=${page}&limit=${compact ? 20 : 50}`)
      .then((d) => my === gen.current && setData(d))
      .catch((e) => my === gen.current && setErr(editErrorMessage(e, t) || e.message));
  }, [query, page, refreshKey]);

  const exportCsv = async () => {
    setBusy(true);
    try {
      const res = await fetch(`${import.meta.env.VITE_API_URL || ""}/api/purchase-orders/history.csv?${query}&lang=${locale === "en" ? "en" : "ar"}`, { credentials: "include" });
      if (!res.ok) {
        const msg = resolveApiErrorMessage(await res.json().catch(() => null), t("ph.export"));
        showToast(msg, "error");
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `purchases-${locale === "en" ? "en" : "ar"}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } finally {
      setBusy(false);
    }
  };

  const go = (row, action) => nav(`/purchases/${row.id}${action ? `?action=${action}` : ""}`);
  const rows = data?.rows || [];
  const canEdit = canModule("purchasing", "edit");
  const canDelete = canModule("purchasing", "delete");
  const actions = (row) => (
    <div className="ph-actions">
      <button type="button" className="btn-touch" onClick={() => go(row)} data-testid="ph-view">{t("ph.view")}</button>
      {!row.voidedAt && canEdit && row.status !== "CANCELLED" ? <button type="button" className="btn-touch" onClick={() => go(row, "edit")} data-testid="ph-edit">{t("ph.edit")}</button> : null}
      {!row.voidedAt && canEdit && row.receivedState !== "NOT_RECEIVED" ? <button type="button" className="btn-touch" onClick={() => go(row, "return")} data-testid="ph-return">{t("ph.return")}</button> : null}
      {!row.voidedAt && canDelete ? <button type="button" className="btn-touch ph-danger" onClick={() => go(row, "delete")} data-testid="ph-delete">{t("ph.delete")}</button> : null}
    </div>
  );

  return (
    <section className="card ph-history" data-testid="purchase-history">
      <div className="ph-head">
        <strong>{t("ph.history")}</strong>
        {!compact ? <p className="fd-muted ph-intro">{t("ph.historyIntro")}</p> : null}
      </div>
      <div className="ph-filters">
        <label className="ph-search">
          <span>{t("ph.search")}</span>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("ph.searchPh")} data-testid="ph-search" />
        </label>
        <label>
          <span>{t("ph.payment")}</span>
          <select value={payment} onChange={(e) => setPayment(e.target.value)} data-testid="ph-payment">
            {PAYMENT_FILTERS.map((f) => <option key={f} value={f}>{f ? t(`ph.st.${f}`) : t("ph.all")}</option>)}
          </select>
        </label>
        <label>
          <span>{t("an.from")}</span>
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} data-testid="ph-from" />
        </label>
        <label>
          <span>{t("an.to")}</span>
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} data-testid="ph-to" />
        </label>
        {canModule("purchasing", "export") ? (
          <button type="button" className="btn-touch ph-export" onClick={exportCsv} disabled={busy} data-testid="ph-export">{t("ph.export")}</button>
        ) : null}
      </div>
      {err ? <div role="alert" className="vr-alert">{err}</div> : null}
      {data ? <div className="fd-muted ph-count" data-testid="ph-count">{t("ph.count", { n: data.totals.count, due: data.totals.due })}</div> : null}
      <div className="ph-table-wrap">
        <table className="ph-table" data-testid="ph-table">
          <thead>
            <tr>
              <th>{t("ph.colNo")}</th>
              <th>{t("ph.colDate")}</th>
              <th>{t("ph.colSupplier")}</th>
              <th>{t("ph.colContact")}</th>
              <th>{t("ph.colLocation")}</th>
              <th className="num">{t("ph.colItems")}</th>
              <th className="num">{t("ph.colTotal")}</th>
              <th className="num">{t("ph.colPaid")}</th>
              <th>{t("ph.colStatus")}</th>
              <th className="num">{t("ph.colDue")}</th>
              <th>{t("ph.colReceived")}</th>
              <th>{t("ph.colActions")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={r.voidedAt ? "ph-row--deleted" : ""} data-testid="ph-row" data-id={r.id}>
                <td data-label={t("ph.colNo")}><Link to={`/purchases/${r.id}`} className="ph-no">{r.number}</Link></td>
                <td data-label={t("ph.colDate")}>{formatDate(r.createdAt, locale)}</td>
                <td data-label={t("ph.colSupplier")}>{r.supplier?.name || "—"}</td>
                <td data-label={t("ph.colContact")}>{r.supplier?.phone ? <bdi dir="ltr">{r.supplier.phone}</bdi> : "—"}</td>
                <td data-label={t("ph.colLocation")}>{r.branch ? branchDisplayName(r.branch, locale) : "—"}</td>
                <td data-label={t("ph.colItems")} className="num">{r.itemsCount}</td>
                <td data-label={t("ph.colTotal")} className="num">{r.total}</td>
                <td data-label={t("ph.colPaid")} className="num">{r.paid}</td>
                <td data-label={t("ph.colStatus")}><PayBadge row={r} /></td>
                <td data-label={t("ph.colDue")} className="num" data-testid="ph-due">{r.due}</td>
                <td data-label={t("ph.colReceived")}>{receivedText(r, t)}</td>
                <td className="ph-actions-cell">{actions(r)}</td>
              </tr>
            ))}
            {data && !rows.length ? (
              <tr><td colSpan={12} className="fd-muted">{t("ph.none")}</td></tr>
            ) : null}
            {!data && !err ? <tr><td colSpan={12} className="fd-muted">{t("ph.loading")}</td></tr> : null}
          </tbody>
        </table>
      </div>
      {data && data.pages > 1 ? (
        <div className="ph-pager">
          <button type="button" className="btn-touch" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>{t("ph.prev")}</button>
          <span data-testid="ph-page">{t("ph.pageOf", { page: data.page, pages: data.pages })}</span>
          <button type="button" className="btn-touch" disabled={page >= data.pages} onClick={() => setPage((p) => p + 1)} data-testid="ph-next">{t("ph.next")}</button>
        </div>
      ) : null}
    </section>
  );
}
