import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, apiBlob } from "../api/client.js";
import { InvoicePrint } from "../components/InvoicePrint.jsx";
import { EmptyState } from "../components/EmptyState.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import { useActiveBranchId, useBranchContext } from "../context/BranchContext.jsx";
import { usePrintSettings } from "../context/PrintSettingsContext.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import useUxDialog from "../components/useUxDialog.jsx";
import { apiErrorMessage } from "../utils/apiError.js";
import { formatDateTime } from "../utils/qatarDate.js";
import { printDocument } from "../utils/printDocument.js";
import { branchDisplayName } from "../utils/displayLabels.js";
import { StatusBadges, payLabel, personName, useNarrow, money, openSaleReturn, voidSaleFlow } from "../components/salesHistory/shared.jsx";
import "../components/salesHistory/SalesHistory.css";

/**
 * fix-sh: Sales history — every sale with customer and contact, location, items, total, paid,
 * payment status, sell due and cashier. Search, filters and paging are done by the server
 * (GET /api/sales-history), so the list stays fast with thousands of sales. A row opens the sale
 * page (/sales/:id); Reprint stays on the row, the other actions are in its "More" menu.
 */
const STATUSES = ["", "PAID", "PARTIAL", "DUE", "DELETED", "RETURNED"];
const PAGE_SIZE = 25;

function RowMenu({ sale, rights, onAction, t }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (e.type === "keydown" ? e.key === "Escape" : !ref.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("touchstart", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("touchstart", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  const active = sale.status !== "DELETED" && sale.status !== "CANCELLED";
  const changeable = active && sale.returnState === "NONE" && sale.orderChannel !== "WEBSITE";
  const items = [
    { id: "view", label: t("sh.view"), show: true },
    { id: "return", label: t("sh.saleReturn"), show: rights.refund && active && sale.returnState !== "FULL" && Number(sale.paid) > 0 },
    { id: "pay", label: t("sh.receivePayment"), show: rights.receivePayment && active && Number(sale.due) > 0 && !sale.walkIn && sale.orderChannel !== "WEBSITE" },
    { id: "edit", label: t("sh.edit"), show: rights.edit && changeable },
    { id: "delete", label: t("sh.delete"), show: rights.delete && changeable, danger: true },
  ].filter((x) => x.show);
  return (
    <div className="sh-menu" ref={ref}>
      <button type="button" className="btn-touch sh-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="sh-more">
        {t("sh.more")} ▾
      </button>
      {open ? (
        <div className="sh-menu__list" role="menu">
          {items.map((it) => (
            <button
              key={it.id}
              type="button"
              role="menuitem"
              className={`sh-menu__item${it.danger ? " sh-menu__item--danger" : ""}`}
              data-testid={`sh-act-${it.id}`}
              onClick={() => {
                setOpen(false);
                onAction(it.id, sale);
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default function SalesHistory() {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const { showToast } = useToast();
  const dlg = useUxDialog();
  const { classFor } = usePrintSettings();
  const activeBranchId = useActiveBranchId();
  const { branches, canChooseBranch } = useBranchContext();
  const navigate = useNavigate();
  const narrow = useNarrow();
  const [form, setForm] = useState({ q: "", status: "", from: "", to: "", branchId: activeBranchId });
  const [applied, setApplied] = useState(form);
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ rows: [], total: 0, totals: null, rights: {} });
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState("");
  const [busyId, setBusyId] = useState("");
  const [printSale, setPrintSale] = useState(null);

  // The active location is the default filter; it follows the location switcher.
  useEffect(() => {
    setForm((f) => ({ ...f, branchId: activeBranchId }));
    setApplied((f) => ({ ...f, branchId: activeBranchId }));
    setPage(1);
  }, [activeBranchId]);

  const query = useCallback((f, extra = {}) => {
    const q = new URLSearchParams();
    if (f.branchId) q.set("branchId", f.branchId);
    if (f.from) q.set("from", f.from);
    if (f.to) q.set("to", f.to);
    if (f.status) q.set("status", f.status);
    if (f.q.trim()) q.set("q", f.q.trim());
    for (const [k, v] of Object.entries(extra)) q.set(k, String(v));
    return q.toString();
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setMsg("");
    try {
      const out = await api(`/api/sales-history?${query(applied, { page, pageSize: PAGE_SIZE })}`);
      setData(out || { rows: [], total: 0 });
    } catch (e) {
      setData({ rows: [], total: 0, totals: null, rights: {} });
      setMsg(apiErrorMessage(e, t, "sales.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [applied, page, query, t]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const submit = (e) => {
    e.preventDefault();
    setPage(1);
    setApplied({ ...form });
  };
  const clear = () => {
    const f = { q: "", status: "", from: "", to: "", branchId: activeBranchId };
    setForm(f);
    setApplied(f);
    setPage(1);
  };

  const reprint = async (saleId) => {
    setBusyId(`print:${saleId}`);
    try {
      const sale = await api(`/api/sales/${encodeURIComponent(saleId)}`);
      setPrintSale(sale);
      printDocument({ delayMs: 200 });
    } catch (e) {
      showToast(apiErrorMessage(e, t, "sales.printFailed"), "error");
    } finally {
      setBusyId("");
    }
  };

  const exportFile = async (format) => {
    try {
      const blob = await apiBlob(`/api/sales-history/export?${query(applied, { format, lang: locale === "en" ? "en" : "ar" })}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `sales-history.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      showToast(t("sh.exported"), "success");
    } catch (e) {
      showToast(apiErrorMessage(e, t, "sh.exportFailed"), "error");
    }
  };

  const onAction = async (id, row) => {
    if (id === "view") navigate(`/sales/${row.id}`);
    else if (id === "edit") navigate(`/sales/${row.id}?edit=1`);
    else if (id === "pay") navigate(`/sales/${row.id}?pay=1`);
    else if (id === "return") {
      try {
        const sale = await api(`/api/sales/${encodeURIComponent(row.id)}`);
        openSaleReturn(navigate, sale, t);
      } catch (e) {
        showToast(apiErrorMessage(e, t, "sales.refundLoadFailed"), "error");
      }
    } else if (id === "delete") {
      const done = await voidSaleFlow({ dlg, t, sale: row, showToast });
      if (done) load();
    }
  };

  const rights = data.rights || {};
  const pages = Math.max(1, Math.ceil((data.total || 0) / PAGE_SIZE));
  const printClass = classFor("retail");
  const branchName = (b) => branchDisplayName(b, locale) || "—";
  const customerCell = (r) => (r.customer ? r.customer.name : <span className="sh-muted">{t("sh.walkIn")}</span>);
  const invoiceLabel = (r) => r.invoiceNumber || r.reference || r.id.slice(0, 8);

  return (
    <div className="sh-page">
      <h1 style={{ margin: 0 }}>{t("sales.title")}</h1>
      {can("reports") ? <Link to="/reports?tab=history" style={{ fontSize: 14 }}>{t("hist.salesHistoryLink")} →</Link> : null}
      <p className="sh-muted" style={{ margin: 0, fontSize: 14 }}>{t("sh.intro")}</p>

      <form className="card sh-filters" onSubmit={submit} data-testid="sh-filters">
        <label className="page-form-field sh-filters__search">
          <span>{t("sales.search")}</span>
          <input type="search" value={form.q} onChange={(e) => setForm({ ...form, q: e.target.value })} placeholder={t("sh.searchPh")} data-testid="sh-search" />
        </label>
        <label className="page-form-field">
          <span>{t("sh.status")}</span>
          <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })} data-testid="sh-status">
            {STATUSES.map((s) => (
              <option key={s || "all"} value={s}>{s ? t(`sh.st.${s}`) : t("sh.allStatuses")}</option>
            ))}
          </select>
        </label>
        <label className="page-form-field">
          <span>{t("reports.from")}</span>
          <input type="date" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} data-testid="sh-from" />
        </label>
        <label className="page-form-field">
          <span>{t("reports.to")}</span>
          <input type="date" value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} data-testid="sh-to" />
        </label>
        {canChooseBranch ? (
          <label className="page-form-field">
            <span>{t("sh.location")}</span>
            <select value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })} data-testid="sh-location">
              <option value="">{t("sh.allLocations")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{branchName(b)}</option>
              ))}
            </select>
          </label>
        ) : null}
        <div className="sh-filters__buttons">
          <button type="submit" className="btn-touch sh-btn sh-btn--primary" disabled={loading} data-testid="sh-apply">{t("sh.apply")}</button>
          <button type="button" className="btn-touch sh-btn" onClick={clear}>{t("sh.clear")}</button>
          <button type="button" className="btn-touch sh-btn" onClick={() => exportFile("csv")} data-testid="sh-export-csv">{t("sh.exportCsv")}</button>
          <button type="button" className="btn-touch sh-btn" onClick={() => exportFile("xlsx")} data-testid="sh-export-xlsx">{t("sh.exportExcel")}</button>
        </div>
      </form>

      {msg ? <div className="card" role="alert" style={{ color: "var(--danger, #b42318)", fontSize: 14 }}>{msg}</div> : null}

      {data.totals && data.total ? (
        <div className="sh-muted sh-summary" data-testid="sh-summary">
          {t("sh.totals", { n: String(data.total), total: money(data.totals.total), paid: money(data.totals.paid), due: money(data.totals.due) })}
        </div>
      ) : null}

      <div className={narrow ? "sh-cards" : "card sh-table-wrap"}>
        {loading && !data.rows.length ? (
          <div style={{ padding: 16 }}>{t("common.loading")}</div>
        ) : !data.rows.length ? (
          <EmptyState title={t("sales.empty")} hint={t("sales.emptyHint")} />
        ) : narrow ? (
          data.rows.map((r) => (
            <article key={r.id} className={`card sh-card${r.status === "DELETED" ? " sh-row--deleted" : ""}`} data-testid="sh-row" data-sale-id={r.id}>
              <div className="sh-card__top">
                <Link to={`/sales/${r.id}`} className="sh-inv"><code>{invoiceLabel(r)}</code></Link>
                <StatusBadges row={r} t={t} />
              </div>
              <div className="sh-muted sh-small">{formatDateTime(r.createdAt, locale)} · {branchName(r.branch)} · {payLabel(t, r.paymentMethod)}</div>
              <dl className="sh-card__grid">
                <dt>{t("sh.col.customer")}</dt><dd>{customerCell(r)}</dd>
                <dt>{t("sh.col.contact")}</dt><dd dir="ltr">{r.customer?.phone || "—"}</dd>
                <dt>{t("sh.col.items")}</dt><dd>{r.lines}</dd>
                <dt>{t("sh.col.total")}</dt><dd><strong>{money(r.total)}</strong></dd>
                <dt>{t("sh.col.paid")}</dt><dd>{money(r.paid)}</dd>
                <dt>{t("sh.col.due")}</dt><dd className={Number(r.due) > 0 ? "sh-due" : ""}>{money(r.due)}</dd>
                <dt>{t("sh.col.cashier")}</dt><dd>{personName(r.cashier, locale)}</dd>
              </dl>
              <div className="sh-card__actions">
                <button type="button" className="btn-touch sh-btn" disabled={busyId === `print:${r.id}`} onClick={() => reprint(r.id)}>{t("sales.reprint")}</button>
                <RowMenu sale={r} rights={rights} onAction={onAction} t={t} />
              </div>
            </article>
          ))
        ) : (
          <table className="sh-table">
            <thead>
              <tr>
                <th>{t("sh.col.invoice")}</th>
                <th>{t("sh.col.date")}</th>
                <th>{t("sh.col.customer")}</th>
                <th>{t("sh.col.contact")}</th>
                <th>{t("sh.col.location")}</th>
                <th className="sh-num">{t("sh.col.items")}</th>
                <th className="sh-num">{t("sh.col.total")}</th>
                <th className="sh-num">{t("sh.col.paid")}</th>
                <th>{t("sh.col.status")}</th>
                <th className="sh-num">{t("sh.col.due")}</th>
                <th>{t("sh.col.cashier")}</th>
                <th>{t("sh.col.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id} className={r.status === "DELETED" ? "sh-row--deleted" : ""} data-testid="sh-row" data-sale-id={r.id}>
                  <td>
                    <Link to={`/sales/${r.id}`} className="sh-inv"><code>{invoiceLabel(r)}</code></Link>
                    {r.edited ? <div><span className="sh-badge sh-badge--info">{t("sh.edited")}</span></div> : null}
                  </td>
                  <td className="sh-nowrap">{formatDateTime(r.createdAt, locale)}</td>
                  <td>{customerCell(r)}</td>
                  <td dir="ltr" className="sh-contact">{r.customer?.phone || "—"}</td>
                  <td>{branchName(r.branch)}</td>
                  <td className="sh-num">{r.lines}</td>
                  <td className="sh-num"><strong>{money(r.total)}</strong></td>
                  <td className="sh-num">{money(r.paid)}</td>
                  <td>
                    <StatusBadges row={r} t={t} />
                    <div className="sh-muted sh-small">{payLabel(t, r.paymentMethod)}</div>
                  </td>
                  <td className={`sh-num${Number(r.due) > 0 ? " sh-due" : ""}`}>{money(r.due)}</td>
                  <td>{personName(r.cashier, locale)}</td>
                  <td>
                    <div className="sh-actions">
                      <button type="button" className="btn-touch sh-btn" disabled={busyId === `print:${r.id}`} onClick={() => reprint(r.id)}>{t("sales.reprint")}</button>
                      <RowMenu sale={r} rights={rights} onAction={onAction} t={t} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {data.total > PAGE_SIZE ? (
        <nav className="sh-pager" aria-label={t("sh.pageOf", { page: String(page), pages: String(pages) })} data-testid="sh-pager">
          <button type="button" className="btn-touch sh-btn" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)} data-testid="sh-prev">{t("common.previous")}</button>
          <span data-testid="sh-page">{t("sh.pageOf", { page: String(page), pages: String(pages) })}</span>
          <button type="button" className="btn-touch sh-btn" disabled={page >= pages || loading} onClick={() => setPage((p) => p + 1)} data-testid="sh-next">{t("common.next")}</button>
        </nav>
      ) : null}

      <div className={`print-invoice ${printClass}`} aria-hidden={!printSale}>
        {printSale ? <InvoicePrint sale={printSale} branchName={printSale.branch?.name} /> : null}
      </div>
      {dlg.element}
    </div>
  );
}
