import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, NavLink, useLocation, useNavigate, useParams } from "react-router-dom";
import { api, editErrorMessage } from "../api/client.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import { formatDate, formatDateTime, qatarYmd } from "../utils/qatarDate.js";
import { branchDisplayName } from "../utils/displayLabels.js";
import { FileLink } from "../components/BizShared.jsx";
import useUxDialog from "../components/useUxDialog.jsx";
import { AssetsScreen, AuditScreen, BankScreen, PartiesScreen, ReportsScreen, StockScreen } from "./AccountingReports.jsx";
import "./Accounting.css";

/**
 * fix-gl: accounting core screens (docs/testing/accounting-core.md): journals (general ledger),
 * journal detail with its source, the manual journal editor and the approval queue, the chart of
 * accounts, an account's ledger, periods with the month-end / year-end close, opening balances,
 * and the integrity / Finance reconciliation checks. Money in the API is riyals ("12.50").
 */

const n2 = (v) => Number(v || 0);
const fmtQ = (v) => n2(v).toFixed(2);
const accName = (a, locale) => (a ? `${a.code} · ${locale === "en" ? a.nameEn || a.name : a.name}` : "");
const personName = (p, locale) => (p ? (locale === "en" ? p.nameEn || p.name : p.name) : "—");

function useLabel() {
  const { t } = useI18n();
  return (prefix, key) => {
    if (!key) return "—";
    const k = `${prefix}.${key}`;
    const v = t(k);
    return v === k ? key : v;
  };
}

function Tabs() {
  const { t } = useI18n();
  const { canModule } = useAuth();
  const tabs = [
    ["/accounting", "gl.tab.journals", true],
    ["/accounting/queue", "gl.tab.queue"],
    ["/accounting/chart", "gl.tab.chart"],
    ["/accounting/ledger", "gl.tab.ledger"],
    ["/accounting/periods", "gl.tab.periods"],
    ["/accounting/opening", "gl.tab.opening"],
    ["/accounting/checks", "gl.tab.checks"],
    // fix-gl phase 2
    ["/accounting/reports", "gl.tab.reports"],
    ["/accounting/parties", "gl.tab.parties"],
    ["/accounting/stock", "gl.tab.stock"],
    ["/accounting/bank", "gl.tab.bank"],
    ["/accounting/assets", "gl.tab.assets"],
    ["/accounting/audit", "gl.tab.audit"],
  ];
  return (
    <nav className="vr-tabs gl-tabs" aria-label={t("gl.title")}>
      {tabs.map(([to, label, end]) => (
        <NavLink key={to} to={to} end={end} className={({ isActive }) => `vr-tab${isActive ? " vr-tab--on" : ""}`} data-testid={`gl-tab-${label.split(".").pop()}`}>
          {t(label)}
        </NavLink>
      ))}
      {canModule("accounting", "create") ? (
        <NavLink to="/accounting/new" className={({ isActive }) => `vr-tab gl-tab--new${isActive ? " vr-tab--on" : ""}`} data-testid="gl-new">
          + {t("gl.newJournal")}
        </NavLink>
      ) : null}
    </nav>
  );
}

function StatusBadge({ status, kind }) {
  const lab = useLabel();
  const cls = status === "POSTED" ? "vr-badge--ok" : status === "REJECTED" ? "vr-badge--warn" : "";
  return (
    <span className="vr-badges">
      <span className={`vr-badge ${cls}`} data-testid="gl-status">{lab("gl.status", status)}</span>
      {kind && kind !== "AUTO" ? <span className="vr-badge">{lab("gl.kind", kind)}</span> : null}
    </span>
  );
}

function useOptions() {
  const [opts, setOpts] = useState(null);
  useEffect(() => {
    api("/api/accounting/options").then(setOpts).catch(() => setOpts({ branches: [], suppliers: [], customers: [] }));
  }, []);
  return opts;
}

function useAccounts() {
  const [data, setData] = useState(null);
  const load = useCallback(() => api("/api/accounting/accounts").then(setData), []);
  useEffect(() => {
    load().catch(() => setData({ accounts: [] }));
  }, [load]);
  return [data, load];
}

// ---------------------------------------------------------------- journals list

function JournalList({ fixed = {}, testId = "gl-journals" }) {
  const { t, locale } = useI18n();
  const lab = useLabel();
  const navigate = useNavigate();
  const opts = useOptions();
  const [acc] = useAccounts();
  const [f, setF] = useState({ from: "", to: "", accountId: "", sourceType: "", branchId: "", supplierId: "", status: "", kind: "", q: "" });
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(50);
  const fixedKey = JSON.stringify(fixed);
  const load = useCallback(async () => {
    const qs = new URLSearchParams(Object.entries({ ...f, ...JSON.parse(fixedKey), limit }).filter(([, v]) => v)).toString();
    try {
      setData(await api(`/api/accounting/journals?${qs}`));
      setError("");
    } catch (e) {
      setError(e.message);
    }
  }, [f, fixedKey, limit]);
  useEffect(() => {
    const id = setTimeout(load, 200);
    return () => clearTimeout(id);
  }, [load]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const postable = (acc?.accounts || []).filter((a) => !a.isGroup);
  return (
    <div className="vr-card" data-testid={testId}>
      {error ? <div role="alert" className="vr-alert">{error}</div> : null}
      {!fixed.status ? (
        <div className="card vr-grid" data-testid="gl-filters">
          <label className="vr-field"><span>{t("gl.from")}</span><input type="date" value={f.from} onChange={set("from")} data-testid="gl-f-from" /></label>
          <label className="vr-field"><span>{t("gl.to")}</span><input type="date" value={f.to} onChange={set("to")} data-testid="gl-f-to" /></label>
          <label className="vr-field"><span>{t("gl.account")}</span>
            <select value={f.accountId} onChange={set("accountId")} data-testid="gl-f-account">
              <option value="">{t("gl.all")}</option>
              {postable.map((a) => <option key={a.id} value={a.id}>{accName(a, locale)}</option>)}
            </select>
          </label>
          <label className="vr-field"><span>{t("gl.source")}</span>
            <select value={f.sourceType} onChange={set("sourceType")} data-testid="gl-f-source">
              <option value="">{t("gl.all")}</option>
              {[...(data?.sourceTypes || []), "INVENTORY_VALUATION", "MANUAL", "OPENING", "YEAR_CLOSE"].map((s) => <option key={s} value={s}>{lab("gl.src", s)}</option>)}
            </select>
          </label>
          <label className="vr-field"><span>{t("gl.location")}</span>
            <select value={f.branchId} onChange={set("branchId")} data-testid="gl-f-branch">
              <option value="">{t("gl.all")}</option>
              {(opts?.branches || []).map((b) => <option key={b.id} value={b.id}>{branchDisplayName(b, locale)}</option>)}
            </select>
          </label>
          <label className="vr-field"><span>{t("gl.supplier")}</span>
            <select value={f.supplierId} onChange={set("supplierId")} data-testid="gl-f-supplier">
              <option value="">{t("gl.all")}</option>
              {(opts?.suppliers || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label className="vr-field"><span>{t("gl.status")}</span>
            <select value={f.status} onChange={set("status")} data-testid="gl-f-status">
              <option value="">{t("gl.all")}</option>
              {["DRAFT", "SUBMITTED", "POSTED", "REJECTED"].map((s) => <option key={s} value={s}>{lab("gl.status", s)}</option>)}
            </select>
          </label>
          <label className="vr-field"><span>{t("gl.kind")}</span>
            <select value={f.kind} onChange={set("kind")} data-testid="gl-f-kind">
              <option value="">{t("gl.all")}</option>
              {["AUTO", "MANUAL", "OPENING", "REVERSAL", "CLOSING", "VALUATION"].map((s) => <option key={s} value={s}>{lab("gl.kind", s)}</option>)}
            </select>
          </label>
          <label className="vr-field"><span>{t("gl.search")}</span><input type="search" value={f.q} onChange={set("q")} data-testid="gl-f-q" /></label>
        </div>
      ) : null}
      {data ? <p className="vr-muted" data-testid="gl-count">{t("gl.count", { n: data.count })}</p> : null}
      {data?.rows?.length ? (
        <ul className="gl-list">
          {data.rows.map((j) => (
            <li key={j.id} className="card gl-row" data-testid="gl-row" data-number={j.number} data-status={j.status}>
              <button type="button" className="gl-row__btn" onClick={() => navigate(`/accounting/journals/${j.id}`)}>
                <span className="gl-row__top">
                  <strong className="gl-mono">{j.number}</strong>
                  <span>{formatDate(j.entryDate, locale)}</span>
                  <strong className="gl-amount">{fmtQ(j.total)} {t("common.currency")}</strong>
                </span>
                <span className="gl-row__desc">{locale === "en" ? j.descriptionEn : j.description}</span>
                <span className="gl-row__meta">
                  <span className="vr-badge">{lab("gl.src", j.sourceType || j.kind)}</span>
                  <StatusBadge status={j.status} kind={j.kind} />
                  {j.reversedByNumber ? <span className="vr-badge vr-badge--warn">{t("gl.detail.reversedBy", { n: j.reversedByNumber })}</span> : null}
                  {j.redirected ? <span className="vr-badge vr-badge--warn" title={t("gl.redirected")}>↪ {formatDate(j.eventDate, locale)}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : data ? <p className="card vr-muted" data-testid="gl-empty">{fixed.status === "SUBMITTED" ? t("gl.queue.none") : t("gl.none")}</p> : <p className="vr-muted">{t("common.loading")}</p>}
      {data && data.count > data.rows.length ? (
        <button type="button" className="btn-touch vr-btn" onClick={() => setLimit(limit + 100)} data-testid="gl-more">{t("gl.loadMore")}</button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- journal detail

function JournalDetail() {
  const { id } = useParams();
  const { t, locale } = useI18n();
  const lab = useLabel();
  const { user, canModule } = useAuth();
  const navigate = useNavigate();
  const dlg = useUxDialog();
  const [j, setJ] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mode, setMode] = useState("");
  const [reason, setReason] = useState("");
  const [revDate, setRevDate] = useState(qatarYmd());
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setJ(await api(`/api/accounting/journals/${id}`));
    } catch (e) {
      setError(e.message);
    }
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);
  if (!j) return error ? <div role="alert" className="vr-alert">{error}</div> : <p className="vr-muted">{t("common.loading")}</p>;
  const mine = j.createdBy?.id === user?.id;
  const admin = user?.role === "ADMIN";
  const act = async (path, body, msg, after) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const out = await api(`/api/accounting/journals/${j.id}${path}`, { method: path ? "POST" : "DELETE", body: { version: j.version, ...body } });
      setMode("");
      setReason("");
      if (after) return after(out);
      setNotice(t(msg, { n: out?.number || "" }));
      await load();
    } catch (e) {
      setError(editErrorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  const upload = async (file) => {
    if (!file) return;
    setError("");
    const fd = new FormData();
    fd.append("file", file);
    try {
      await api(`/api/accounting/journals/${j.id}/attachments`, { method: "POST", body: fd });
      setNotice(t("gl.detail.attached"));
      await load();
    } catch (e) {
      setError(e.message);
    }
  };
  const canReverse = canModule("accounting", "delete") && j.status === "POSTED" && !j.reversedById && !j.reversalOfId && j.kind !== "CLOSING";
  return (
    <div className="vr-card" data-testid="gl-detail" data-status={j.status}>
      <Link to="/accounting" className="vr-muted">← {t("gl.detail.back")}</Link>
      {error ? <div role="alert" className="vr-alert" data-testid="gl-error">{error}</div> : null}
      {notice ? <div role="status" className="vr-ok" data-testid="gl-notice">{notice}</div> : null}
      <div className="card vr-card">
        <div className="gl-row__top">
          <h2 className="gl-mono" data-testid="gl-detail-number">{j.number}</h2>
          <StatusBadge status={j.status} kind={j.kind} />
        </div>
        <p data-testid="gl-detail-desc">{locale === "en" ? j.descriptionEn : j.description}</p>
        <dl className="vr-meta">
          <div><dt>{t("gl.date")}</dt><dd>{formatDate(j.entryDate, locale)}</dd></div>
          {j.redirected ? <div><dt>{t("gl.eventDate")}</dt><dd>{formatDateTime(j.eventDate, locale)} · {t("gl.redirected")}</dd></div> : null}
          <div><dt>{t("gl.source")}</dt><dd>{lab("gl.src", j.sourceType || j.kind)}{j.source ? <> · <Link to={j.source.path} data-testid="gl-source-link">{j.source.label || t("gl.detail.sourceLink")}</Link></> : null}</dd></div>
          {j.period ? <div><dt>{t("gl.detail.period")}</dt><dd>{j.period.year}-{String(j.period.month).padStart(2, "0")} · {lab("gl.period", j.period.status)}</dd></div> : null}
          <div><dt>{t("gl.total")}</dt><dd data-testid="gl-detail-total">{fmtQ(j.total)} {t("common.currency")}</dd></div>
          {j.createdBy ? <div><dt>{t("gl.preparedBy")}</dt><dd data-testid="gl-maker">{personName(j.createdBy, locale)}</dd></div> : null}
          {j.approvedBy ? <div><dt>{t("gl.approvedBy")}</dt><dd data-testid="gl-checker">{personName(j.approvedBy, locale)} · {formatDateTime(j.approvedAt, locale)}</dd></div> : null}
          {j.status === "REJECTED" ? <div><dt>{t("gl.rejectedBy")}</dt><dd data-testid="gl-reject-reason">{personName(j.rejectedBy, locale)} · {j.rejectReason}</dd></div> : null}
          {j.reversedById ? <div><dt>{t("gl.kind.REVERSAL")}</dt><dd><Link to={`/accounting/journals/${j.reversedById}`} data-testid="gl-reversed-by">{t("gl.detail.reversedBy", { n: j.reversedByNumber })}</Link></dd></div> : null}
          {j.reversalOfId ? <div><dt>{t("gl.kind.REVERSAL")}</dt><dd><Link to={`/accounting/journals/${j.reversalOfId}`} data-testid="gl-reverses">{t("gl.detail.reverses", { n: j.reversalOfNumber })}</Link></dd></div> : null}
        </dl>
      </div>

      <div className="card vr-card">
        <h2>{t("gl.detail.lines")}</h2>
        <div className="gl-table-wrap">
          <table className="gl-table" data-testid="gl-lines">
            <thead>
              <tr><th>{t("gl.account")}</th><th>{t("gl.location")} / {t("gl.customer")} / {t("gl.supplier")}</th><th className="gl-num">{t("gl.debit")}</th><th className="gl-num">{t("gl.credit")}</th></tr>
            </thead>
            <tbody>
              {j.lines.map((l) => (
                <tr key={l.id} data-testid="gl-line" data-account={l.account.systemKey || l.account.code}>
                  <td>{accName(l.account, locale)}{l.memo ? <div className="vr-muted">{l.memo}</div> : null}</td>
                  <td className="vr-muted">{[l.branch ? branchDisplayName(l.branch, locale) : null, l.customer ? l.customer.companyName || l.customer.name : null, l.supplier?.name, l.channel ? lab("gl.ch", l.channel) : null].filter(Boolean).join(" · ") || "—"}</td>
                  <td className="gl-num" data-testid="gl-line-debit">{n2(l.debit) ? fmtQ(l.debit) : ""}</td>
                  <td className="gl-num" data-testid="gl-line-credit">{n2(l.credit) ? fmtQ(l.credit) : ""}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr><th colSpan={2}>{t("gl.total")}</th><th className="gl-num">{fmtQ(j.lines.reduce((s, l) => s + n2(l.debit), 0))}</th><th className="gl-num">{fmtQ(j.lines.reduce((s, l) => s + n2(l.credit), 0))}</th></tr>
            </tfoot>
          </table>
        </div>
      </div>

      <div className="vr-actions" data-testid="gl-actions">
        {["DRAFT", "REJECTED"].includes(j.status) && (mine || admin) && canModule("accounting", "create") ? (
          <>
            <button type="button" className="btn-touch vr-btn" onClick={() => navigate(`/accounting/journals/${j.id}/edit`)} data-testid="gl-edit">{t("gl.detail.editDraft")}</button>
            <button type="button" className="btn-touch vr-btn vr-btn--ghost" disabled={busy} onClick={async () => (await dlg.ask({ title: t("gl.detail.deleteDraft"), message: t("gl.detail.confirmDelete"), confirmLabel: t("common.delete"), danger: true, testId: "dlg-gl-delete" })) && act("", {}, "", () => navigate("/accounting"))} data-testid="gl-delete">{t("gl.detail.deleteDraft")}</button>
          </>
        ) : null}
        {j.status === "DRAFT" && (mine || admin) && canModule("accounting", "create") ? (
          <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy} onClick={() => act("/submit", {}, "gl.detail.submitted")} data-testid="gl-submit">{t("gl.detail.submit")}</button>
        ) : null}
        {j.status === "SUBMITTED" && canModule("accounting", "edit") ? (
          mine && !admin ? <p className="vr-muted" data-testid="gl-own">{t("gl.detail.selfApprove")}</p> : (
            <>
              <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy} onClick={() => act("/approve", {}, "gl.detail.approved")} data-testid="gl-approve">{t("gl.detail.approve")}</button>
              <button type="button" className="btn-touch vr-btn vr-btn--ghost" disabled={busy} onClick={() => setMode(mode === "reject" ? "" : "reject")} data-testid="gl-reject">{t("gl.detail.reject")}</button>
            </>
          )
        ) : null}
        {canReverse ? <button type="button" className="btn-touch vr-btn" onClick={() => setMode(mode === "reverse" ? "" : "reverse")} data-testid="gl-reverse">{t("gl.detail.reverse")}</button> : null}
      </div>
      {mode === "reject" ? (
        <div className="card vr-grid" data-testid="gl-reject-form">
          <label className="vr-field"><span>{t("gl.reason")}</span><input value={reason} onChange={(e) => setReason(e.target.value)} data-testid="gl-reason" /></label>
          <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy || !reason.trim()} onClick={() => act("/reject", { reason }, "gl.detail.rejected")} data-testid="gl-confirm-reject">{t("gl.detail.confirmReject")}</button>
        </div>
      ) : null}
      {mode === "reverse" ? (
        <div className="card vr-grid" data-testid="gl-reverse-form">
          <label className="vr-field"><span>{t("gl.detail.reverseOn")}</span><input type="date" value={revDate} onChange={(e) => setRevDate(e.target.value)} data-testid="gl-reverse-date" /></label>
          <label className="vr-field"><span>{t("gl.reason")}</span><input value={reason} onChange={(e) => setReason(e.target.value)} data-testid="gl-reason" /></label>
          <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy || !reason.trim()} onClick={() => act("/reverse", { reason, date: revDate }, "gl.detail.reversed")} data-testid="gl-confirm-reverse">{t("gl.detail.confirmReverse")}</button>
        </div>
      ) : null}

      <div className="card vr-card" data-testid="gl-attachments">
        <h2>{t("gl.detail.attachments")}</h2>
        {j.attachments?.length ? (
          <ul className="vr-simple">{j.attachments.map((f) => <li key={f.id}><FileLink file={f} /></li>)}</ul>
        ) : <p className="vr-muted">{t("gl.detail.noAttachments")}</p>}
        {canModule("accounting", "create") ? (
          <label className="vr-field"><span>{t("gl.detail.attach")}</span><input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => upload(e.target.files?.[0])} data-testid="gl-attach" /></label>
        ) : null}
      </div>

      <div className="card vr-card">
        <h2>{t("gl.detail.auditTrail")}</h2>
        <ul className="vr-simple" data-testid="gl-audit">
          {(j.audit || []).map((a, i) => <li key={i}><strong>{a.action}</strong> · {personName(a.user, locale)} · {formatDateTime(a.createdAt, locale)}<div className="vr-muted">{a.summary}</div></li>)}
          {(j.postingAudit || []).map((a) => <li key={a.id} data-testid="gl-posting-audit"><strong>{t("gl.detail.postingAudit")}</strong> · {a.number} · {fmtQ(a.totalDebit)} / {fmtQ(a.totalCredit)} · {a.lineCount} · {personName(a.user, locale)} · {formatDateTime(a.createdAt, locale)}</li>)}
        </ul>
      </div>
      {dlg.element}
    </div>
  );
}

// ---------------------------------------------------------------- manual journal editor

const emptyLine = () => ({ accountId: "", debit: "", credit: "", branchId: "", customerId: "", supplierId: "", memo: "" });

function CustomerPicker({ value, onChange, initial }) {
  const { t } = useI18n();
  const [q, setQ] = useState("");
  const [list, setList] = useState(initial ? [initial] : []);
  useEffect(() => {
    const id = setTimeout(() => {
      api(`/api/accounting/options?q=${encodeURIComponent(q)}`).then((o) => setList((prev) => {
        const keep = prev.filter((c) => c.id === value);
        return [...keep, ...o.customers.filter((c) => c.id !== value)];
      })).catch(() => {});
    }, 250);
    return () => clearTimeout(id);
  }, [q, value]);
  return (
    <span className="gl-picker">
      <input type="search" placeholder={t("gl.editor.customerSearch")} value={q} onChange={(e) => setQ(e.target.value)} data-testid="gl-cust-search" />
      <select value={value} onChange={(e) => onChange(e.target.value)} data-testid="gl-line-customer">
        <option value="">{t("gl.any")}</option>
        {list.map((c) => <option key={c.id} value={c.id}>{c.companyName || c.name}{c.phone ? ` · ${c.phone}` : ""}</option>)}
      </select>
    </span>
  );
}

function JournalEditor() {
  const { id } = useParams();
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const opts = useOptions();
  const [acc] = useAccounts();
  const [form, setForm] = useState({ date: qatarYmd(), description: "", descriptionEn: "", lines: [emptyLine(), emptyLine()] });
  const [version, setVersion] = useState(null);
  const [number, setNumber] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [initialCustomers, setInitialCustomers] = useState({});
  useEffect(() => {
    if (!id) return;
    api(`/api/accounting/journals/${id}`).then((j) => {
      setVersion(j.version);
      setNumber(j.number);
      setForm({
        date: qatarYmd(j.entryDate),
        description: j.description,
        descriptionEn: j.descriptionEn === j.description ? "" : j.descriptionEn,
        lines: j.lines.map((l) => ({ accountId: l.accountId, debit: n2(l.debit) ? l.debit : "", credit: n2(l.credit) ? l.credit : "", branchId: l.branchId || "", customerId: l.customerId || "", supplierId: l.supplierId || "", memo: l.memo || "" })),
      });
      setInitialCustomers(Object.fromEntries(j.lines.filter((l) => l.customer).map((l) => [l.customerId, l.customer])));
    }).catch((e) => setError(e.message));
  }, [id]);
  const accounts = useMemo(() => (acc?.accounts || []).filter((a) => !a.isGroup && a.active && (!a.isControl || opts?.canControl)), [acc, opts]);
  const byId = useMemo(() => new Map((acc?.accounts || []).map((a) => [a.id, a])), [acc]);
  const totals = form.lines.reduce((s, l) => ({ d: s.d + Math.round(n2(l.debit) * 100), c: s.c + Math.round(n2(l.credit) * 100) }), { d: 0, c: 0 });
  const balanced = totals.d === totals.c && totals.d > 0;
  const setLine = (i, k, v) => setForm({ ...form, lines: form.lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)) });
  const save = async (submit) => {
    setBusy(true);
    setError("");
    try {
      const body = { ...form, lines: form.lines.filter((l) => l.accountId || n2(l.debit) || n2(l.credit)).map((l) => ({ ...l, branchId: l.branchId || null, customerId: l.customerId || null, supplierId: l.supplierId || null })) };
      let row;
      if (id) {
        row = await api(`/api/accounting/journals/${id}`, { method: "PATCH", body: { ...body, version } });
        if (submit) row = await api(`/api/accounting/journals/${id}/submit`, { method: "POST", body: { version: row.version } });
      } else {
        row = await api("/api/accounting/journals", { method: "POST", body: { ...body, submit } });
      }
      navigate(`/accounting/journals/${row.id}`);
    } catch (e) {
      setError(editErrorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="vr-card" data-testid="gl-editor">
      <h2>{id ? t("gl.editor.editTitle", { n: number }) : t("gl.editor.title")}</h2>
      <p className="vr-muted">{t("gl.editor.hint")}</p>
      {error ? <div role="alert" className="vr-alert" data-testid="gl-error">{error}</div> : null}
      <div className="card vr-grid">
        <label className="vr-field"><span>{t("gl.date")}</span><input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} data-testid="gl-date" /></label>
        <label className="vr-field"><span>{t("gl.descriptionAr")}</span><input dir="rtl" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} data-testid="gl-desc" /></label>
        <label className="vr-field"><span>{t("gl.descriptionEn")}</span><input dir="ltr" value={form.descriptionEn} onChange={(e) => setForm({ ...form, descriptionEn: e.target.value })} data-testid="gl-desc-en" /></label>
      </div>
      <ol className="gl-lines">
        {form.lines.map((l, i) => {
          const a = byId.get(l.accountId);
          return (
            <li key={i} className="card gl-line" data-testid="gl-edit-line">
              <label className="vr-field gl-line__acc"><span>{t("gl.account")}</span>
                <select value={l.accountId} onChange={(e) => setLine(i, "accountId", e.target.value)} data-testid="gl-line-account">
                  <option value="">{t("gl.editor.chooseAccount")}</option>
                  {accounts.map((x) => <option key={x.id} value={x.id}>{accName(x, locale)}{x.isControl ? ` (${t("gl.editor.control")})` : ""}</option>)}
                </select>
              </label>
              <label className="vr-field"><span>{t("gl.debit")}</span><input inputMode="decimal" value={l.debit} onChange={(e) => setLine(i, "debit", e.target.value)} data-testid="gl-line-debit" /></label>
              <label className="vr-field"><span>{t("gl.credit")}</span><input inputMode="decimal" value={l.credit} onChange={(e) => setLine(i, "credit", e.target.value)} data-testid="gl-line-credit" /></label>
              <label className="vr-field"><span>{t("gl.location")}</span>
                <select value={l.branchId} onChange={(e) => setLine(i, "branchId", e.target.value)} data-testid="gl-line-branch">
                  <option value="">{t("gl.any")}</option>
                  {(opts?.branches || []).map((b) => <option key={b.id} value={b.id}>{branchDisplayName(b, locale)}</option>)}
                </select>
              </label>
              {a?.systemKey === "AP" || a?.systemKey === "SUPPLIER_PREPAY" || l.supplierId ? (
                <label className="vr-field"><span>{t("gl.supplier")}</span>
                  <select value={l.supplierId} onChange={(e) => setLine(i, "supplierId", e.target.value)} data-testid="gl-line-supplier">
                    <option value="">{t("gl.any")}</option>
                    {(opts?.suppliers || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </label>
              ) : null}
              {["AR", "AR_SO", "CUSTOMER_DEPOSITS", "REFUNDS_PAYABLE", "COD_RECEIVABLE"].includes(a?.systemKey) || l.customerId ? (
                <label className="vr-field"><span>{t("gl.customer")}</span><CustomerPicker value={l.customerId} initial={initialCustomers[l.customerId]} onChange={(v) => setLine(i, "customerId", v)} /></label>
              ) : null}
              <label className="vr-field"><span>{t("gl.memo")}</span><input value={l.memo} onChange={(e) => setLine(i, "memo", e.target.value)} data-testid="gl-line-memo" /></label>
              {form.lines.length > 2 ? <button type="button" className="btn-touch vr-btn vr-btn--ghost" onClick={() => setForm({ ...form, lines: form.lines.filter((_, j) => j !== i) })} data-testid="gl-line-remove">{t("gl.editor.removeLine")}</button> : null}
            </li>
          );
        })}
      </ol>
      <div className="vr-actions">
        <button type="button" className="btn-touch vr-btn" onClick={() => setForm({ ...form, lines: [...form.lines, emptyLine()] })} data-testid="gl-add-line">+ {t("gl.editor.addLine")}</button>
      </div>
      <p className={balanced ? "vr-ok" : "vr-alert"} data-testid="gl-balance">
        {t("gl.debit")} {(totals.d / 100).toFixed(2)} · {t("gl.credit")} {(totals.c / 100).toFixed(2)} — {balanced ? t("gl.editor.balanced") : t("gl.editor.unbalanced", { amount: (Math.abs(totals.d - totals.c) / 100).toFixed(2) })}
      </p>
      <div className="vr-actions">
        <button type="button" className="btn-touch vr-btn" disabled={busy} onClick={() => save(false)} data-testid="gl-save">{t("gl.editor.saveDraft")}</button>
        <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy || !balanced} onClick={() => save(true)} data-testid="gl-save-submit">{t("gl.editor.saveSubmit")}</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- chart of accounts

function AccountForm({ initial, accounts, data, onDone, onCancel }) {
  const { t, locale } = useI18n();
  const lab = useLabel();
  const [f, setF] = useState(() => ({
    code: initial?.code || "",
    name: initial?.name || "",
    nameEn: initial?.nameEn || "",
    type: initial?.type || "EXPENSE",
    parentId: initial?.parentId || "",
    isGroup: initial?.isGroup || false,
    reportGroup: initial?.reportGroup || "",
    expenseCategory: initial?.expenseCategory || "",
    description: initial?.description || "",
    contra: initial ? (initial.normalBalance === "DEBIT") !== ["ASSET", "EXPENSE"].includes(initial.type) : false,
  }));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = Boolean(initial?.systemKey) || Boolean(initial?.hasLines);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const save = async () => {
    setBusy(true);
    setError("");
    const normal = ["ASSET", "EXPENSE"].includes(f.type) !== f.contra ? "DEBIT" : "CREDIT";
    const body = { code: f.code, name: f.name, nameEn: f.nameEn, parentId: f.parentId || null, reportGroup: f.reportGroup || null, expenseCategory: f.expenseCategory || null, description: f.description };
    if (!locked) Object.assign(body, { type: f.type, normalBalance: normal, isGroup: f.isGroup });
    try {
      if (initial) await api(`/api/accounting/accounts/${initial.id}`, { method: "PATCH", body: { ...body, version: initial.version } });
      else await api("/api/accounting/accounts", { method: "POST", body });
      onDone(t("gl.chart.saved"));
    } catch (e) {
      setError(editErrorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  const groups = accounts.filter((a) => a.isGroup && a.id !== initial?.id);
  return (
    <div className="card vr-card gl-accform" data-testid="gl-account-form">
      {error ? <div role="alert" className="vr-alert" data-testid="gl-error">{error}</div> : null}
      <div className="vr-grid">
        <label className="vr-field"><span>{t("gl.chart.code")}</span><input value={f.code} onChange={set("code")} data-testid="gl-acc-code" /></label>
        <label className="vr-field"><span>{t("gl.chart.nameAr")}</span><input dir="rtl" value={f.name} onChange={set("name")} data-testid="gl-acc-name" /></label>
        <label className="vr-field"><span>{t("gl.chart.nameEn")}</span><input dir="ltr" value={f.nameEn} onChange={set("nameEn")} data-testid="gl-acc-name-en" /></label>
        <label className="vr-field"><span>{t("gl.chart.type")}</span>
          <select value={f.type} onChange={set("type")} disabled={locked} data-testid="gl-acc-type">
            {(data?.types || []).map((x) => <option key={x} value={x}>{lab("gl.type", x)}</option>)}
          </select>
        </label>
        <label className="vr-field"><span>{t("gl.chart.parent")}</span>
          <select value={f.parentId} onChange={set("parentId")} data-testid="gl-acc-parent">
            <option value="">{t("gl.chart.noParent")}</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{accName(g, locale)}</option>)}
          </select>
        </label>
        <label className="vr-field"><span>{t("gl.chart.reportGroup")}</span>
          <select value={f.reportGroup} onChange={set("reportGroup")} data-testid="gl-acc-rg">
            <option value="">{t("gl.any")}</option>
            {(data?.reportGroups || []).map((x) => <option key={x} value={x}>{lab("gl.rg", x)}</option>)}
          </select>
        </label>
        {f.type === "EXPENSE" ? (
          <label className="vr-field"><span>{t("gl.chart.expenseCategory")}</span>
            <select value={f.expenseCategory} onChange={set("expenseCategory")} data-testid="gl-acc-cat">
              <option value="">{t("gl.any")}</option>
              {(data?.expenseCategories || []).map((x) => <option key={x} value={x}>{lab("gl.cat", x)}</option>)}
            </select>
          </label>
        ) : null}
      </div>
      {!locked ? (
        <div className="vr-actions">
          <label className="gl-check"><input type="checkbox" checked={f.isGroup} onChange={set("isGroup")} data-testid="gl-acc-group" /> {t("gl.chart.group")}</label>
          <label className="gl-check"><input type="checkbox" checked={f.contra} onChange={set("contra")} data-testid="gl-acc-contra" /> {t("gl.chart.contra")}</label>
        </div>
      ) : null}
      <div className="vr-actions">
        <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy} onClick={save} data-testid="gl-acc-save">{t("common.save")}</button>
        <button type="button" className="btn-touch vr-btn vr-btn--ghost" onClick={onCancel}>{t("common.cancel")}</button>
      </div>
    </div>
  );
}

function ChartScreen() {
  const { t, locale } = useI18n();
  const dlg = useUxDialog();
  const lab = useLabel();
  const { canModule } = useAuth();
  const [data, load] = useAccounts();
  const [editing, setEditing] = useState(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const canEdit = canModule("accounting", "edit");
  const accounts = data?.accounts || [];
  const tree = useMemo(() => {
    const kids = new Map();
    for (const a of accounts) {
      const p = a.parentId || "";
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(a);
    }
    const out = [];
    const walk = (p, depth) => {
      for (const a of (kids.get(p) || []).sort((x, y) => x.code.localeCompare(y.code))) {
        out.push({ ...a, depth });
        walk(a.id, depth + 1);
      }
    };
    walk("", 0);
    return out;
  }, [accounts]);
  const done = async (msg) => {
    setEditing(null);
    setNotice(msg);
    await load();
  };
  const toggle = async (a) => {
    setError("");
    try {
      await api(`/api/accounting/accounts/${a.id}`, { method: "PATCH", body: { version: a.version, active: !a.active } });
      await done(t("gl.chart.saved"));
    } catch (e) {
      setError(editErrorMessage(e, t));
    }
  };
  const remove = async (a) => {
    if (!(await dlg.ask({ title: t("dlg.deleteAccountTitle", { code: a.code }), message: t("gl.chart.confirmDelete", { code: a.code }), confirmLabel: t("common.delete"), danger: true, testId: "dlg-gl-account-delete" }))) return;
    setError("");
    try {
      await api(`/api/accounting/accounts/${a.id}`, { method: "DELETE" });
      await done(t("gl.chart.deleted"));
    } catch (e) {
      setError(e.message);
    }
  };
  return (
    <div className="vr-card" data-testid="gl-chart">
      <p className="vr-muted">{t("gl.chart.hint")}</p>
      {error ? <div role="alert" className="vr-alert" data-testid="gl-error">{error}</div> : null}
      {notice ? <div role="status" className="vr-ok" data-testid="gl-notice">{notice}</div> : null}
      <div className="vr-actions">
        {canEdit ? <button type="button" className="btn-touch vr-btn vr-btn--primary" onClick={() => setEditing("new")} data-testid="gl-acc-add">+ {t("gl.chart.add")}</button> : null}
        <label className="gl-check"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} data-testid="gl-acc-inactive" /> {t("gl.chart.showInactive")}</label>
      </div>
      {editing === "new" ? <AccountForm accounts={accounts} data={data} onDone={done} onCancel={() => setEditing(null)} /> : null}
      <ul className="gl-tree">
        {tree.filter((a) => showInactive || a.active).map((a) => (
          <li key={a.id} className={`gl-acc${a.isGroup ? " gl-acc--group" : ""}${a.active ? "" : " gl-acc--off"}`} style={{ paddingInlineStart: `${a.depth * 14}px` }} data-testid="gl-acc" data-code={a.code} data-key={a.systemKey || ""}>
            <div className="gl-acc__row">
              <span className="gl-acc__name"><span className="gl-mono">{a.code}</span> <span data-testid="gl-acc-label">{locale === "en" ? a.nameEn || a.name : a.name}</span></span>
              <span className="gl-acc__flags">
                <span className="vr-badge">{lab("gl.type", a.type)}</span>
                {a.systemKey ? <span className="vr-badge">{t("gl.chart.system")}</span> : null}
                {a.isControl ? <span className="vr-badge">{t("gl.chart.control")}</span> : null}
                {!a.active ? <span className="vr-badge vr-badge--warn">{t("gl.chart.inactive")}</span> : null}
              </span>
              <span className="gl-num gl-acc__bal" data-testid="gl-acc-balance">{fmtQ(a.balance)}</span>
              {canEdit ? (
                <span className="vr-actions gl-acc__act">
                  <button type="button" className="fd-linkish" onClick={() => setEditing(a.id)} data-testid="gl-acc-edit">{t("common.edit")}</button>
                  {!a.systemKey ? <button type="button" className="fd-linkish" onClick={() => toggle(a)} data-testid="gl-acc-toggle">{a.active ? t("gl.chart.deactivate") : t("gl.chart.activate")}</button> : null}
                  {!a.systemKey && !a.hasLines ? <button type="button" className="fd-linkish" onClick={() => remove(a)} data-testid="gl-acc-delete">{t("common.delete")}</button> : null}
                </span>
              ) : null}
            </div>
            {editing === a.id ? <AccountForm initial={a} accounts={accounts} data={data} onDone={done} onCancel={() => setEditing(null)} /> : null}
          </li>
        ))}
      </ul>
      {dlg.element}
    </div>
  );
}

// ---------------------------------------------------------------- account ledger

function LedgerScreen() {
  const { t, locale } = useI18n();
  const location = useLocation();
  const opts = useOptions();
  const [acc] = useAccounts();
  const params = new URLSearchParams(location.search);
  const [f, setF] = useState({ accountId: params.get("accountId") || "", from: qatarYmd(new Date(Date.now() - 30 * 86400000)), to: qatarYmd(), branchId: "" });
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!f.accountId) return;
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    api(`/api/accounting/ledger?${qs}`).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  }, [f]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="vr-card" data-testid="gl-ledger">
      {error ? <div role="alert" className="vr-alert">{error}</div> : null}
      <div className="card vr-grid">
        <label className="vr-field"><span>{t("gl.account")}</span>
          <select value={f.accountId} onChange={set("accountId")} data-testid="gl-ledger-account">
            <option value="">{t("gl.editor.chooseAccount")}</option>
            {(acc?.accounts || []).filter((a) => !a.isGroup).map((a) => <option key={a.id} value={a.id}>{accName(a, locale)}</option>)}
          </select>
        </label>
        <label className="vr-field"><span>{t("gl.from")}</span><input type="date" value={f.from} onChange={set("from")} /></label>
        <label className="vr-field"><span>{t("gl.to")}</span><input type="date" value={f.to} onChange={set("to")} /></label>
        <label className="vr-field"><span>{t("gl.location")}</span>
          <select value={f.branchId} onChange={set("branchId")}>
            <option value="">{t("gl.all")}</option>
            {(opts?.branches || []).map((b) => <option key={b.id} value={b.id}>{branchDisplayName(b, locale)}</option>)}
          </select>
        </label>
      </div>
      {!f.accountId ? <p className="vr-muted">{t("gl.ledger.pick")}</p> : data ? (
        <div className="card vr-card">
          <p><strong>{t("gl.ledger.opening")}:</strong> <span data-testid="gl-ledger-opening">{fmtQ(data.opening)}</span> · <strong>{t("gl.ledger.closing")}:</strong> <span data-testid="gl-ledger-closing">{fmtQ(data.closing)}</span></p>
          <div className="gl-table-wrap">
            <table className="gl-table">
              <thead><tr><th>{t("gl.date")}</th><th>{t("gl.number")}</th><th>{t("gl.description")}</th><th className="gl-num">{t("gl.debit")}</th><th className="gl-num">{t("gl.credit")}</th><th className="gl-num">{t("gl.balance")}</th></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} data-testid="gl-ledger-row">
                    <td>{formatDate(r.entryDate, locale)}</td>
                    <td><Link to={`/accounting/journals/${r.journalId}`} className="gl-mono">{r.number}</Link></td>
                    <td>{locale === "en" ? r.descriptionEn : r.description}</td>
                    <td className="gl-num">{n2(r.debit) ? fmtQ(r.debit) : ""}</td>
                    <td className="gl-num">{n2(r.credit) ? fmtQ(r.credit) : ""}</td>
                    <td className="gl-num">{fmtQ(r.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : <p className="vr-muted">{t("common.loading")}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- periods

function Checklist({ items }) {
  const { t } = useI18n();
  return (
    <ul className="vr-simple gl-checklist" data-testid="gl-checklist">
      {items.map((i) => (
        <li key={i.key} data-testid="gl-check-item" data-key={i.key} data-ok={i.ok ? "1" : "0"}>
          <span className={`vr-badge ${i.ok ? "vr-badge--ok" : i.blocking ? "vr-badge--warn" : ""}`}>{i.ok ? "✓" : i.blocking ? "✗" : "!"}</span>{" "}
          {t(`gl.check.${i.key}`)}
          {i.count != null ? `: ${i.count}` : ""}
          {i.amount != null ? `: ${fmtQ(i.amount)} ${t("common.currency")}` : ""}
        </li>
      ))}
    </ul>
  );
}

function PeriodsScreen() {
  const { t, locale } = useI18n();
  const lab = useLabel();
  const { canModule } = useAuth();
  const [year, setYear] = useState(Number(qatarYmd().slice(0, 4)));
  const [data, setData] = useState(null);
  const [status, setStatus] = useState(null);
  const [open, setOpen] = useState(null);
  const [list, setList] = useState(null);
  const [ack, setAck] = useState(false);
  const [reason, setReason] = useState("");
  const [yearList, setYearList] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const [p, s] = await Promise.all([api(`/api/accounting/periods?year=${year}`), api("/api/accounting/status")]);
      setData(p);
      setStatus(s);
    } catch (e) {
      setError(e.message);
    }
  }, [year]);
  useEffect(() => {
    load();
    setOpen(null);
    setYearList(null);
  }, [load]);
  const run = async (fn, msg) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const out = await fn();
      setNotice(typeof msg === "function" ? msg(out) : t(msg));
      setOpen(null);
      setReason("");
      setAck(false);
      setYearList(null);
      await load();
    } catch (e) {
      setError(editErrorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  const showList = async (p) => {
    if (open === p.id) return setOpen(null);
    setOpen(p.id);
    setList(null);
    try {
      setList(await api(`/api/accounting/periods/${p.id}/checklist`));
    } catch (e) {
      setError(e.message);
    }
  };
  const monthName = (m) => new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "ar-QA", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2000, m - 1, 1)));
  const dec = data?.periods?.[11];
  return (
    <div className="vr-card" data-testid="gl-periods">
      <p className="vr-muted">{t("gl.periods.hint")}</p>
      {error ? <div role="alert" className="vr-alert" data-testid="gl-error">{error}</div> : null}
      {notice ? <div role="status" className="vr-ok" data-testid="gl-notice">{notice}</div> : null}
      <div className="card vr-grid">
        <label className="vr-field"><span>{t("gl.periods.year")}</span>
          <select value={year} onChange={(e) => setYear(Number(e.target.value))} data-testid="gl-year">
            {[...new Set([...(data?.years || []), year, year - 1])].sort().map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </label>
        {status ? (
          <div className="vr-field" data-testid="gl-post-status">
            <span>{t("gl.status.pending", { n: status.pendingTotal })} · {t("gl.status.errors", { n: status.errors.length })}</span>
            {canModule("accounting", "edit") ? (
              <button type="button" className="btn-touch vr-btn" disabled={busy} onClick={() => run(() => api("/api/accounting/post-missing", { method: "POST", body: {} }), (o) => t("gl.postedMissing", { n: o.posted, f: o.failed, v: o.valuation }))} data-testid="gl-post-missing">{t("gl.postMissing")}</button>
            ) : null}
          </div>
        ) : null}
      </div>
      <ul className="gl-months">
        {(data?.periods || []).map((p) => (
          <li key={`${p.year}-${p.month}`} className="card gl-month" data-testid="gl-month" data-month={p.month} data-status={p.future ? "FUTURE" : p.status}>
            <div className="gl-row__top">
              <strong>{monthName(p.month)} {p.year}</strong>
              <span className={`vr-badge ${p.status === "OPEN" && !p.future ? "vr-badge--ok" : p.future ? "" : "vr-badge--warn"}`} data-testid="gl-month-status">{p.future ? t("gl.period.future") : lab("gl.period", p.status)}</span>
            </div>
            {!p.future ? <span className="vr-muted">{t("gl.periods.journals", { n: p.journals })}{p.closedBy ? ` · ${t("gl.periods.closedBy", { who: personName(p.closedBy, locale) })}` : ""}</span> : null}
            {!p.future ? (
              <div className="vr-actions">
                {p.status === "OPEN" ? <button type="button" className="fd-linkish" onClick={() => showList(p)} data-testid="gl-month-checklist">{t("gl.periods.checklist")}</button> : null}
                {p.status === "CLOSED" && data.canReopen ? <button type="button" className="fd-linkish" onClick={() => setOpen(open === p.id ? null : p.id)} data-testid="gl-month-reopen">{t("gl.periods.reopen")}</button> : null}
              </div>
            ) : null}
            {open === p.id && p.status === "OPEN" ? (
              <div className="vr-card" data-testid="gl-close-panel">
                {list ? <Checklist items={list.items} /> : <p className="vr-muted">{t("common.loading")}</p>}
                {list?.items?.some((i) => i.acknowledge) ? <label className="gl-check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} data-testid="gl-ack" /> {t("gl.periods.ackSuspense")}</label> : null}
                {data.canClose ? (
                  <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy || !list?.ok} onClick={() => run(() => api(`/api/accounting/periods/${p.id}/close`, { method: "POST", body: { version: p.version, acknowledgeSuspense: ack } }), "gl.periods.closed")} data-testid="gl-month-close">{t("gl.periods.close")}</button>
                ) : null}
              </div>
            ) : null}
            {open === p.id && p.status === "CLOSED" ? (
              <div className="vr-grid" data-testid="gl-reopen-panel">
                <label className="vr-field"><span>{t("gl.periods.reopenReason")}</span><input value={reason} onChange={(e) => setReason(e.target.value)} data-testid="gl-reopen-reason" /></label>
                <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy || !reason.trim()} onClick={() => run(() => api(`/api/accounting/periods/${p.id}/reopen`, { method: "POST", body: { version: p.version, reason } }), "gl.periods.reopened")} data-testid="gl-month-reopen-confirm">{t("gl.periods.reopen")}</button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {!data?.canReopen ? <p className="vr-muted">{t("gl.periods.adminOnly")}</p> : null}
      <div className="card vr-card" data-testid="gl-year-close">
        <h2>{t("gl.year.title")}</h2>
        <p className="vr-muted">{t("gl.year.hint")}</p>
        <div className="vr-actions">
          <button type="button" className="fd-linkish" onClick={async () => { try { setYearList(await api(`/api/accounting/years/${year}/checklist`)); } catch (e) { setError(e.message); } }} data-testid="gl-year-checklist">{t("gl.periods.checklist")}</button>
        </div>
        {yearList ? <Checklist items={yearList.items} /> : null}
        <div className="vr-actions">
          {data?.canClose && dec?.status !== "LOCKED" ? (
            <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy || (yearList && !yearList.ok)} onClick={() => run(() => api(`/api/accounting/years/${year}/close`, { method: "POST", body: {} }), (o) => t("gl.year.closed", { amount: `${o.profit} ${t("common.currency")}` }))} data-testid="gl-year-close-btn">{t("gl.year.close", { year })}</button>
          ) : null}
          {data?.canReopen && dec?.status === "LOCKED" ? (
            <>
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("gl.periods.reopenReason")} data-testid="gl-year-reason" />
              <button type="button" className="btn-touch vr-btn" disabled={busy || !reason.trim()} onClick={() => run(() => api(`/api/accounting/years/${year}/reopen`, { method: "POST", body: { reason } }), "gl.year.reopened")} data-testid="gl-year-reopen">{t("gl.year.reopen", { year })}</button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- opening balances

function OpeningScreen() {
  const { t, locale } = useI18n();
  const { canModule } = useAuth();
  const navigate = useNavigate();
  const opts = useOptions();
  const [info, setInfo] = useState(null);
  const [f, setF] = useState({ date: "", bank: "", fixedAssets: "", vehicles: "", accumulatedDepreciation: "", cash: [], customers: [], suppliers: [], stock: [] });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/api/accounting/opening-balances").then((d) => {
      setInfo(d);
      setF((x) => ({ ...x, date: x.date || d.suggestedDate }));
    }).catch((e) => setError(e.message));
  }, []);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const addRow = (k, row) => setF({ ...f, [k]: [...f[k], row] });
  const setRow = (k, i, field, v) => setF({ ...f, [k]: f[k].map((r, j) => (j === i ? { ...r, [field]: v } : r)) });
  const delRow = (k, i) => setF({ ...f, [k]: f[k].filter((_, j) => j !== i) });
  const save = async (submit) => {
    setBusy(true);
    setError("");
    try {
      const row = await api("/api/accounting/opening-balances", { method: "POST", body: { ...f, submit } });
      navigate(`/accounting/journals/${row.id}`);
    } catch (e) {
      setError(editErrorMessage(e, t));
    } finally {
      setBusy(false);
    }
  };
  const rows = (k, pick) => (
    <div className="gl-ob-rows" data-testid={`gl-ob-${k}`}>
      {f[k].map((r, i) => (
        <div key={i} className="vr-grid gl-ob-row">
          {pick(r, i)}
          <label className="vr-field"><span>{t("gl.ob.amount")}</span><input inputMode="decimal" value={r.amount} onChange={(e) => setRow(k, i, "amount", e.target.value)} data-testid={`gl-ob-${k}-amount`} /></label>
          <button type="button" className="btn-touch vr-btn vr-btn--ghost" onClick={() => delRow(k, i)}>{t("gl.editor.removeLine")}</button>
        </div>
      ))}
    </div>
  );
  const branchPick = (k) => (r, i) => (
    <label className="vr-field"><span>{t("gl.location")}</span>
      <select value={r.branchId} onChange={(e) => setRow(k, i, "branchId", e.target.value)} data-testid={`gl-ob-${k}-branch`}>
        <option value="">{t("gl.any")}</option>
        {(opts?.branches || []).map((b) => <option key={b.id} value={b.id}>{branchDisplayName(b, locale)}</option>)}
      </select>
    </label>
  );
  return (
    <div className="vr-card" data-testid="gl-opening">
      <p className="vr-muted">{t("gl.ob.hint")}</p>
      {error ? <div role="alert" className="vr-alert" data-testid="gl-error">{error}</div> : null}
      {info?.firstActivity ? <p className="vr-muted" data-testid="gl-ob-first">{t("gl.ob.firstActivity", { date: info.firstActivity })}</p> : null}
      {info?.journals?.length ? (
        <div className="card vr-card">
          <h2>{t("gl.ob.existing")}</h2>
          <ul className="vr-simple">
            {info.journals.map((j) => <li key={j.id} data-testid="gl-ob-journal"><Link to={`/accounting/journals/${j.id}`} className="gl-mono">{j.number}</Link> · {formatDate(j.entryDate, locale)} · {fmtQ(j.total)} {t("common.currency")} · <StatusBadge status={j.status} /></li>)}
          </ul>
        </div>
      ) : null}
      {canModule("accounting", "create") ? (
        <div className="card vr-card">
          <div className="vr-grid">
            <label className="vr-field"><span>{t("gl.ob.date")}</span><input type="date" value={f.date} onChange={set("date")} data-testid="gl-ob-date" /></label>
            <label className="vr-field"><span>{t("gl.ob.bank")}</span><input inputMode="decimal" value={f.bank} onChange={set("bank")} data-testid="gl-ob-bank" /></label>
            <label className="vr-field"><span>{t("gl.ob.fixedAssets")}</span><input inputMode="decimal" value={f.fixedAssets} onChange={set("fixedAssets")} data-testid="gl-ob-fixed" /></label>
            <label className="vr-field"><span>{t("gl.ob.vehicles")}</span><input inputMode="decimal" value={f.vehicles} onChange={set("vehicles")} data-testid="gl-ob-vehicles" /></label>
            <label className="vr-field"><span>{t("gl.ob.accumDep")}</span><input inputMode="decimal" value={f.accumulatedDepreciation} onChange={set("accumulatedDepreciation")} data-testid="gl-ob-dep" /></label>
          </div>
          <h2>{t("gl.ob.cash")}</h2>
          {rows("cash", branchPick("cash"))}
          <button type="button" className="btn-touch vr-btn" onClick={() => addRow("cash", { branchId: "", amount: "" })} data-testid="gl-ob-add-cash">+ {t("gl.ob.addRow")}</button>
          <h2>{t("gl.ob.customers")}</h2>
          {rows("customers", (r, i) => <label className="vr-field"><span>{t("gl.customer")}</span><CustomerPicker value={r.customerId} onChange={(v) => setRow("customers", i, "customerId", v)} /></label>)}
          <button type="button" className="btn-touch vr-btn" onClick={() => addRow("customers", { customerId: "", amount: "" })} data-testid="gl-ob-add-customers">+ {t("gl.ob.addRow")}</button>
          <h2>{t("gl.ob.suppliers")}</h2>
          {rows("suppliers", (r, i) => (
            <label className="vr-field"><span>{t("gl.supplier")}</span>
              <select value={r.supplierId} onChange={(e) => setRow("suppliers", i, "supplierId", e.target.value)} data-testid="gl-ob-suppliers-pick">
                <option value="">{t("gl.any")}</option>
                {(opts?.suppliers || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          ))}
          <button type="button" className="btn-touch vr-btn" onClick={() => addRow("suppliers", { supplierId: "", amount: "" })} data-testid="gl-ob-add-suppliers">+ {t("gl.ob.addRow")}</button>
          <h2>{t("gl.ob.stock")}</h2>
          <p className="vr-muted" data-testid="gl-ob-stock-note">{t("gl.ob.stockNote", { amount: `${info?.stockAlreadyInBooks || "0.00"} ${t("common.currency")}` })}</p>
          {rows("stock", branchPick("stock"))}
          <button type="button" className="btn-touch vr-btn" onClick={() => addRow("stock", { branchId: "", amount: "" })} data-testid="gl-ob-add-stock">+ {t("gl.ob.addRow")}</button>
          <div className="vr-actions">
            <button type="button" className="btn-touch vr-btn" disabled={busy} onClick={() => save(false)} data-testid="gl-ob-save">{t("gl.ob.saveDraft")}</button>
            <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy} onClick={() => save(true)} data-testid="gl-ob-submit">{t("gl.ob.submit")}</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- checks

function ChecksScreen() {
  const { t } = useI18n();
  const lab = useLabel();
  const [checks, setChecks] = useState(null);
  const [range, setRange] = useState({ from: qatarYmd(new Date(Date.now() - 30 * 86400000)), to: qatarYmd() });
  const [rec, setRec] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api("/api/accounting/checks").then(setChecks).catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    api(`/api/accounting/reconcile?from=${range.from}&to=${range.to}`).then(setRec).catch((e) => setError(e.message));
  }, [range]);
  return (
    <div className="vr-card" data-testid="gl-checks">
      {error ? <div role="alert" className="vr-alert">{error}</div> : null}
      <div className="card vr-card">
        <h2>{t("gl.checks.title")}</h2>
        <ul className="vr-simple">
          {(checks?.checks || []).map((c) => (
            <li key={c.key} data-testid="gl-integrity" data-key={c.key} data-ok={c.ok ? "1" : "0"}>
              <span className={`vr-badge ${c.ok ? "vr-badge--ok" : "vr-badge--warn"}`}>{c.ok ? t("gl.checks.ok") : t("gl.checks.bad")}</span> {t(`gl.chk.${c.key}`)}
              {c.ledgerQar != null ? <span className="vr-muted"> · {c.ledgerQar} / {c.expectedQar}</span> : null}
            </li>
          ))}
        </ul>
      </div>
      <div className="card vr-card">
        <h2>{t("gl.checks.reconcile")}</h2>
        <div className="vr-grid">
          <label className="vr-field"><span>{t("gl.from")}</span><input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} data-testid="gl-rec-from" /></label>
          <label className="vr-field"><span>{t("gl.to")}</span><input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} data-testid="gl-rec-to" /></label>
        </div>
        {rec ? (
          <>
            <p className={rec.matches ? "vr-ok" : "vr-alert"} data-testid="gl-rec-result">{rec.matches ? t("gl.checks.matches") : t("gl.checks.differs")}</p>
            <div className="gl-table-wrap">
              <table className="gl-table">
                <thead><tr><th>{t("gl.description")}</th><th className="gl-num">{t("gl.checks.ledger")}</th><th className="gl-num">{t("gl.checks.finance")}</th><th className="gl-num">{t("gl.checks.diff")}</th></tr></thead>
                <tbody>
                  {rec.lines.filter((l) => n2(l.ledger) || n2(l.finance)).map((l) => (
                    <tr key={`${l.key}-${l.channel}`} data-testid="gl-rec-line">
                      <td>{t(`gl.rec.${l.key}`)}{l.channel ? ` · ${lab("gl.ch", l.channel)}` : ""}</td>
                      <td className="gl-num">{l.ledger}</td>
                      <td className="gl-num">{l.finance}</td>
                      <td className="gl-num">{l.diff}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="vr-muted">{t("gl.checks.notInFinance", { amount: `${rec.notInFinance} ${t("common.currency")}` })}</p>
          </>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- page

export default function Accounting() {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const parts = pathname.replace(/\/+$/, "").split("/").slice(2);
  let body;
  if (parts[0] === "journals" && parts[1] && parts[2] === "edit") body = <JournalEditor />;
  else if (parts[0] === "journals" && parts[1]) body = <JournalDetail />;
  else if (parts[0] === "new") body = <JournalEditor />;
  else if (parts[0] === "queue") body = (
    <>
      <p className="vr-muted">{t("gl.queue.hint")}</p>
      <JournalList fixed={{ status: "SUBMITTED" }} testId="gl-queue" />
    </>
  );
  else if (parts[0] === "chart") body = <ChartScreen />;
  else if (parts[0] === "ledger") body = <LedgerScreen />;
  else if (parts[0] === "periods") body = <PeriodsScreen />;
  else if (parts[0] === "opening") body = <OpeningScreen />;
  else if (parts[0] === "checks") body = <ChecksScreen />;
  else if (parts[0] === "reports") body = <ReportsScreen />;
  else if (parts[0] === "parties") body = <PartiesScreen />;
  else if (parts[0] === "stock") body = <StockScreen />;
  else if (parts[0] === "bank") body = <BankScreen />;
  else if (parts[0] === "assets") body = <AssetsScreen />;
  else if (parts[0] === "audit") body = <AuditScreen />;
  else body = <JournalList />;
  return (
    <div className="vr-page gl-page" data-testid="gl-page">
      <h1>{t("gl.title")}</h1>
      <Tabs />
      {body}
    </div>
  );
}
