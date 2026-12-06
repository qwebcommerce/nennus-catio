import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api } from "../api/client.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import { formatDate, formatDateTime, qatarYmd } from "../utils/qatarDate.js";
import { branchDisplayName } from "../utils/displayLabels.js";

/**
 * fix-gl phase 2: accounting reports and tools (docs/testing/accounting-reports.md): financial
 * statements, customer / supplier ledgers and aging, inventory valuation against the ledger, bank /
 * clearing / cash reconciliation and cash counts, fixed assets and depreciation, the accounting
 * audit log. Every report exports to Excel, CSV and PDF in the screen language. Money is riyals.
 */

const n2 = (v) => Number(v || 0);
const fmtQ = (v) => n2(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nm = (row, locale) => (row ? (locale === "en" ? row.nameEn || row.name : row.name || row.nameEn) : "");
const accLabel = (a, locale) => (a ? `${a.code} · ${nm(a, locale)}` : "");
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

function useQuery() {
  const { search } = useLocation();
  return useMemo(() => new URLSearchParams(search), [search]);
}

function useOptions() {
  const [opts, setOpts] = useState(null);
  useEffect(() => {
    api("/api/accounting/options").then(setOpts).catch(() => setOpts({ branches: [], suppliers: [], customers: [] }));
  }, []);
  return opts;
}

function useAccountsList() {
  const [list, setList] = useState([]);
  useEffect(() => {
    api("/api/accounting/accounts").then((d) => setList(d.accounts || [])).catch(() => setList([]));
  }, []);
  return list;
}

function Alert({ error, notice }) {
  return (
    <>
      {error ? <div role="alert" className="vr-alert" data-testid="gl2-error">{error}</div> : null}
      {notice ? <div role="status" className="vr-ok" data-testid="gl2-notice">{notice}</div> : null}
    </>
  );
}

function Amt({ v, testId }) {
  return <td className="gl-num" data-testid={testId}>{v === "" || v == null ? "" : <span dir="ltr">{fmtQ(v)}</span>}</td>;
}

function BranchSelect({ value, onChange, opts, testId, allLabel }) {
  const { t, locale } = useI18n();
  return (
    <label className="vr-field"><span>{t("gl.location")}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId}>
        <option value="">{allLabel || t("gl.all")}</option>
        {(opts?.branches || []).map((b) => <option key={b.id} value={b.id}>{branchDisplayName(b, locale)}</option>)}
      </select>
    </label>
  );
}

/** Excel / CSV / PDF of a report in the screen language (accounting → export). */
export function ExportBar({ report, params = {} }) {
  const { t, locale } = useI18n();
  const { canModule } = useAuth();
  const [error, setError] = useState("");
  if (!canModule("accounting", "export")) return null;
  const lang = locale === "en" ? "en" : "ar";
  const download = async (format) => {
    setError("");
    const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(params).filter(([, v]) => v !== "" && v != null && v !== false)), format, lang }).toString();
    const res = await fetch(`${import.meta.env.VITE_API_URL || ""}/api/accounting/export/${report}?${qs}`, { credentials: "include" });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError((locale === "en" ? data?.errorEn : data?.errorAr) || data?.error || "Download failed");
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${report}-${lang}.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  return (
    <div className="vr-actions gl2-export" data-testid="gl2-export">
      <span className="vr-muted">{t("gl2.export")}:</span>
      {["xlsx", "csv", "pdf"].map((f) => (
        <button key={f} type="button" className="btn-touch vr-btn vr-btn--ghost" onClick={() => download(f)} data-testid={`gl2-export-${f}`}>{t(`gl2.format.${f}`)}</button>
      ))}
      {error ? <span className="vr-alert">{error}</span> : null}
    </div>
  );
}

function SubTabs({ value, items, onChange, testId }) {
  return (
    <div className="vr-tabs gl2-subtabs" data-testid={testId}>
      {items.map(([k, label]) => (
        <button key={k} type="button" className={`vr-tab${value === k ? " vr-tab--on" : ""}`} onClick={() => onChange(k)} data-testid={`${testId}-${k}`}>{label}</button>
      ))}
    </div>
  );
}

function Balanced({ ok }) {
  const { t } = useI18n();
  return <span className={`vr-badge ${ok ? "vr-badge--ok" : "vr-badge--warn"}`} data-testid="gl2-balanced" data-ok={ok ? "1" : "0"}>{ok ? t("gl2.balanced") : t("gl2.notBalanced")}</span>;
}

// ---------------------------------------------------------------- financial statements

export function ReportsScreen() {
  const { t } = useI18n();
  const q = useQuery();
  const navigate = useNavigate();
  const r = q.get("r") || "tb";
  return (
    <div className="vr-card" data-testid="gl2-reports">
      <SubTabs value={r} testId="gl2-rep" onChange={(k) => navigate(`/accounting/reports?r=${k}`)} items={[["tb", t("gl2.tb.title")], ["bs", t("gl2.bs.title")], ["is", t("gl2.is.title")], ["as", t("gl2.as.title")]]} />
      {r === "bs" ? <BalanceSheet /> : r === "is" ? <IncomeStatement /> : r === "as" ? <AccountStatement /> : <TrialBalance />}
    </div>
  );
}

function useReport(path, params) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const key = JSON.stringify(params);
  useEffect(() => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null && v !== false)).toString();
    setError("");
    api(`${path}?${qs}`).then(setData).catch((e) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, key]);
  return [data, error];
}

function TrialBalance() {
  const { t, locale } = useI18n();
  const opts = useOptions();
  const [f, setF] = useState({ from: `${qatarYmd().slice(0, 8)}01`, to: qatarYmd(), branchId: "", includeClosing: false });
  const [data, error] = useReport("/api/accounting/reports/trial-balance", f);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  return (
    <div className="vr-card" data-testid="gl2-tb">
      <Alert error={error} />
      <div className="card vr-grid">
        <label className="vr-field"><span>{t("gl.from")}</span><input type="date" value={f.from} onChange={set("from")} data-testid="gl2-from" /></label>
        <label className="vr-field"><span>{t("gl.to")}</span><input type="date" value={f.to} onChange={set("to")} data-testid="gl2-to" /></label>
        <BranchSelect value={f.branchId} onChange={(v) => setF({ ...f, branchId: v })} opts={opts} testId="gl2-branch" />
        <label className="gl-check"><input type="checkbox" checked={f.includeClosing} onChange={set("includeClosing")} /> {t("gl2.tb.includeClosing")}</label>
      </div>
      <ExportBar report="trial-balance" params={f} />
      {data ? (
        <div className="card vr-card">
          <div className="gl-row__top"><h2>{t("gl2.tb.title")}</h2><Balanced ok={data.balanced} /></div>
          {f.branchId ? <p className="vr-muted">{t("gl2.branchNote")}</p> : null}
          <div className="gl-table-wrap">
            <table className="gl-table" data-testid="gl2-tb-table">
              <thead>
                <tr><th>{t("gl2.code")}</th><th>{t("gl.account")}</th><th className="gl-num">{t("gl2.openingDr")}</th><th className="gl-num">{t("gl2.openingCr")}</th><th className="gl-num">{t("gl.debit")}</th><th className="gl-num">{t("gl.credit")}</th><th className="gl-num">{t("gl2.closingDr")}</th><th className="gl-num">{t("gl2.closingCr")}</th></tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} data-testid="gl2-tb-row">
                    <td className="gl-mono">{r.code}</td>
                    <td><Link to={`/accounting/reports?r=as&accountId=${r.id}&from=${f.from}&to=${f.to}`}>{nm(r, locale)}</Link></td>
                    <Amt v={n2(r.openingDebit) ? r.openingDebit : ""} /><Amt v={n2(r.openingCredit) ? r.openingCredit : ""} />
                    <Amt v={n2(r.debit) ? r.debit : ""} /><Amt v={n2(r.credit) ? r.credit : ""} />
                    <Amt v={n2(r.closingDebit) ? r.closingDebit : ""} /><Amt v={n2(r.closingCredit) ? r.closingCredit : ""} />
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr data-testid="gl2-tb-total"><th colSpan={2}>{t("gl.total")}</th><Amt v={data.totals.openingDebit} /><Amt v={data.totals.openingCredit} /><Amt v={data.totals.debit} testId="gl2-tb-dr" /><Amt v={data.totals.credit} testId="gl2-tb-cr" /><Amt v={data.totals.closingDebit} /><Amt v={data.totals.closingCredit} /></tr>
              </tfoot>
            </table>
          </div>
        </div>
      ) : !error ? <p className="vr-muted">{t("common.loading")}</p> : null}
    </div>
  );
}

function TreeRows({ rows, cols, locale }) {
  return rows.map((r) => (
    <tr key={r.id} className={r.isGroup ? "gl2-group" : ""} data-testid="gl2-bs-row">
      <td className="gl-mono">{r.code}</td>
      <td style={{ paddingInlineStart: `${8 + r.level * 14}px` }}>{r.isGroup ? <strong>{nm(r, locale)}</strong> : nm(r, locale)}</td>
      {Array.from({ length: cols }, (_, i) => <Amt key={i} v={r.amounts[i]} />)}
    </tr>
  ));
}

function BalanceSheet() {
  const { t, locale } = useI18n();
  const opts = useOptions();
  const [f, setF] = useState({ asOf: qatarYmd(), compareTo: "", branchId: "" });
  const [data, error] = useReport("/api/accounting/reports/balance-sheet", f);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const cols = data?.days?.length || 1;
  const line = (label, amounts, testId, strong = true) => (
    <tr data-testid={testId}><th colSpan={2}>{strong ? <strong>{label}</strong> : label}</th>{Array.from({ length: cols }, (_, i) => <Amt key={i} v={amounts[i]} />)}</tr>
  );
  return (
    <div className="vr-card" data-testid="gl2-bs">
      <Alert error={error} />
      <div className="card vr-grid">
        <label className="vr-field"><span>{t("gl2.asOf")}</span><input type="date" value={f.asOf} onChange={set("asOf")} data-testid="gl2-asof" /></label>
        <label className="vr-field"><span>{t("gl2.compareTo")}</span><input type="date" value={f.compareTo} onChange={set("compareTo")} data-testid="gl2-compare" /></label>
        <BranchSelect value={f.branchId} onChange={(v) => setF({ ...f, branchId: v })} opts={opts} testId="gl2-branch" />
      </div>
      <ExportBar report="balance-sheet" params={f} />
      {data ? (
        <div className="card vr-card">
          <div className="gl-row__top"><h2>{t("gl2.bs.title")}</h2><Balanced ok={data.balanced.every(Boolean)} /></div>
          <div className="gl-table-wrap">
            <table className="gl-table" data-testid="gl2-bs-table">
              <thead><tr><th>{t("gl2.code")}</th><th>{t("gl2.line")}</th>{data.days.map((d) => <th key={d} className="gl-num">{formatDate(`${d}T09:00:00Z`, locale)}</th>)}</tr></thead>
              <tbody>
                <tr><th colSpan={2 + cols}>{t("gl2.bs.assets")}</th></tr>
                <TreeRows rows={data.assets.rows} cols={cols} locale={locale} />
                {line(t("gl2.bs.totalAssets"), data.assets.total, "gl2-bs-assets")}
                <tr><th colSpan={2 + cols}>{t("gl2.bs.liabilities")}</th></tr>
                <TreeRows rows={data.liabilities.rows} cols={cols} locale={locale} />
                {line(t("gl2.bs.totalLiabilities"), data.liabilities.total, "gl2-bs-liabilities")}
                <tr><th colSpan={2 + cols}>{t("gl2.bs.equity")}</th></tr>
                <TreeRows rows={data.equity.rows} cols={cols} locale={locale} />
                {line(t("gl2.bs.priorYears"), data.equity.priorYearsProfit, "gl2-bs-prior", false)}
                {line(t("gl2.bs.currentYear"), data.equity.currentYearProfit, "gl2-bs-current", false)}
                {line(t("gl2.bs.totalEquity"), data.equity.total, "gl2-bs-equity")}
                {line(t("gl2.bs.le"), data.liabilitiesAndEquity, "gl2-bs-le")}
              </tbody>
            </table>
          </div>
        </div>
      ) : !error ? <p className="vr-muted">{t("common.loading")}</p> : null}
    </div>
  );
}

const SECTIONS = ["revenue", "discounts", "returns", "costOfSales", "operatingExpenses", "otherIncome", "otherExpenses"];

function IncomeStatement() {
  const { t, locale } = useI18n();
  const opts = useOptions();
  const [f, setF] = useState({ from: `${qatarYmd().slice(0, 8)}01`, to: qatarYmd(), branchId: "", byChannel: false, compare: false, basis: "posting" });
  const [data, error] = useReport("/api/accounting/reports/income-statement", f);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const chans = data?.byChannel ? data.channels : [];
  const per = data?.periods?.length || 1;
  const row = (label, amounts, channels, testId, cls = "") => (
    <tr className={cls} data-testid={testId}>
      <td>{label}</td>
      {chans.map((c) => <Amt key={c} v={channels ? channels[c] : ""} />)}
      {Array.from({ length: per }, (_, i) => <Amt key={i} v={amounts[i]} />)}
    </tr>
  );
  const chTot = (k) => (data?.channelTotals ? Object.fromEntries(chans.map((c) => [c, data.channelTotals[c][k]])) : null);
  return (
    <div className="vr-card" data-testid="gl2-is">
      <Alert error={error} />
      <div className="card vr-grid">
        <label className="vr-field"><span>{t("gl.from")}</span><input type="date" value={f.from} onChange={set("from")} data-testid="gl2-from" /></label>
        <label className="vr-field"><span>{t("gl.to")}</span><input type="date" value={f.to} onChange={set("to")} data-testid="gl2-to" /></label>
        <BranchSelect value={f.branchId} onChange={(v) => setF({ ...f, branchId: v })} opts={opts} testId="gl2-branch" />
        <label className="vr-field"><span>{t("gl2.is.basis")}</span>
          <select value={f.basis} onChange={set("basis")} data-testid="gl2-basis">
            <option value="posting">{t("gl2.is.basisPosting")}</option>
            <option value="event">{t("gl2.is.basisEvent")}</option>
          </select>
        </label>
        <label className="gl-check"><input type="checkbox" checked={f.byChannel} onChange={set("byChannel")} data-testid="gl2-bychannel" /> {t("gl2.is.byChannel")}</label>
        <label className="gl-check"><input type="checkbox" checked={f.compare} onChange={set("compare")} data-testid="gl2-compare-prev" /> {t("gl2.is.compare")}</label>
      </div>
      <ExportBar report="income-statement" params={f} />
      {data ? (
        <div className="card vr-card">
          <h2>{t("gl2.is.title")}</h2>
          <div className="gl-table-wrap">
            <table className="gl-table" data-testid="gl2-is-table">
              <thead>
                <tr>
                  <th>{t("gl2.line")}</th>
                  {chans.map((c) => <th key={c} className="gl-num">{t(`gl2.ch.${c}`)}</th>)}
                  {data.periods.map((p, i) => <th key={i} className="gl-num">{i === 0 ? t("gl2.is.period") : t("gl2.is.previous")}<br /><span className="vr-muted" dir="ltr">{p.from} – {p.to}</span></th>)}
                </tr>
              </thead>
              <tbody>
                {SECTIONS.map((k) => (
                  <React.Fragment key={k}>
                    <tr><th colSpan={1 + chans.length + per}>{t(`gl2.is.${k}`)}</th></tr>
                    {data.sections[k].rows.map((r) => row(`${r.code} · ${nm(r, locale)}`, r.amounts, r.channels, "gl2-is-row"))}
                    {row(t("gl2.is.total", { what: t(`gl2.is.${k}`) }), data.sections[k].total.amounts, data.sections[k].total.channels, `gl2-is-total-${k}`, "gl2-sub")}
                    {k === "returns" ? row(t("gl2.is.netRevenue"), data.netRevenue, chTot("netRevenue"), "gl2-is-netRevenue", "gl2-key") : null}
                    {k === "costOfSales" ? row(t("gl2.is.grossProfit"), data.grossProfit, chTot("grossProfit"), "gl2-is-grossProfit", "gl2-key") : null}
                    {k === "operatingExpenses" ? row(t("gl2.is.operatingProfit"), data.operatingProfit, null, "gl2-is-operatingProfit", "gl2-key") : null}
                  </React.Fragment>
                ))}
                {row(t("gl2.is.netProfit"), data.netProfit, null, "gl2-is-netProfit", "gl2-key")}
              </tbody>
            </table>
          </div>
          <p className="vr-muted">{t("gl2.is.hint")}</p>
        </div>
      ) : !error ? <p className="vr-muted">{t("common.loading")}</p> : null}
    </div>
  );
}

function AccountStatement() {
  const { t, locale } = useI18n();
  const q = useQuery();
  const opts = useOptions();
  const accounts = useAccountsList();
  const [f, setF] = useState({ accountId: q.get("accountId") || "", from: q.get("from") || `${qatarYmd().slice(0, 8)}01`, to: q.get("to") || qatarYmd(), branchId: "" });
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!f.accountId) return;
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    api(`/api/accounting/reports/account-statement?${qs}`).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  }, [f]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="vr-card" data-testid="gl2-as">
      <Alert error={error} />
      <div className="card vr-grid">
        <label className="vr-field"><span>{t("gl.account")}</span>
          <select value={f.accountId} onChange={set("accountId")} data-testid="gl2-as-account">
            <option value="">{t("gl.editor.chooseAccount")}</option>
            {accounts.filter((a) => !a.isGroup).map((a) => <option key={a.id} value={a.id}>{accLabel(a, locale)}</option>)}
          </select>
        </label>
        <label className="vr-field"><span>{t("gl.from")}</span><input type="date" value={f.from} onChange={set("from")} /></label>
        <label className="vr-field"><span>{t("gl.to")}</span><input type="date" value={f.to} onChange={set("to")} /></label>
        <BranchSelect value={f.branchId} onChange={(v) => setF({ ...f, branchId: v })} opts={opts} testId="gl2-branch" />
      </div>
      {f.accountId ? <ExportBar report="account-statement" params={f} /> : null}
      {!f.accountId ? <p className="vr-muted">{t("gl.ledger.pick")}</p> : data ? (
        <div className="card vr-card">
          <h2>{accLabel(data.account, locale)}</h2>
          <p><strong>{t("gl.ledger.opening")}:</strong> <span data-testid="gl2-as-opening">{fmtQ(data.opening)}</span> · <strong>{t("gl.ledger.closing")}:</strong> <span data-testid="gl2-as-closing">{fmtQ(data.closing)}</span></p>
          <div className="gl-table-wrap">
            <table className="gl-table">
              <thead><tr><th>{t("gl.date")}</th><th>{t("gl.number")}</th><th>{t("gl.description")}</th><th className="gl-num">{t("gl.debit")}</th><th className="gl-num">{t("gl.credit")}</th><th className="gl-num">{t("gl.balance")}</th></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} data-testid="gl2-as-row">
                    <td>{formatDate(r.entryDate, locale)}</td>
                    <td><Link to={`/accounting/journals/${r.journalId}`} className="gl-mono">{r.number}</Link></td>
                    <td>{locale === "en" ? r.descriptionEn : r.description}{r.memo ? <span className="vr-muted"> · {r.memo}</span> : null}</td>
                    <Amt v={n2(r.debit) ? r.debit : ""} /><Amt v={n2(r.credit) ? r.credit : ""} /><Amt v={r.balance} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : !error ? <p className="vr-muted">{t("common.loading")}</p> : null}
    </div>
  );
}

// ---------------------------------------------------------------- customers and suppliers

const BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "d90plus"];

export function PartiesScreen() {
  const { t, locale } = useI18n();
  const q = useQuery();
  const navigate = useNavigate();
  const party = q.get("party") === "supplier" ? "supplier" : "customer";
  const id = q.get("id");
  const [asOf, setAsOf] = useState(qatarYmd());
  const [basis, setBasis] = useState("due");
  const [data, error] = useReport("/api/accounting/subledger/aging", { party, asOf, basis });
  if (id) return <PartyStatement party={party} id={id} />;
  return (
    <div className="vr-card" data-testid="gl2-parties">
      <SubTabs value={party} testId="gl2-party" onChange={(k) => navigate(`/accounting/parties?party=${k}`)} items={[["customer", t("gl2.parties.customers")], ["supplier", t("gl2.parties.suppliers")]]} />
      <Alert error={error} />
      <div className="card vr-grid">
        <label className="vr-field"><span>{t("gl2.asOf")}</span><input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} data-testid="gl2-asof" /></label>
        <label className="vr-field"><span>{t("gl2.aging.basis")}</span>
          <select value={basis} onChange={(e) => setBasis(e.target.value)} data-testid="gl2-aging-basis">
            <option value="due">{t("gl2.aging.byDue")}</option>
            <option value="document">{t("gl2.aging.byDocument")}</option>
          </select>
        </label>
      </div>
      <ExportBar report="aging" params={{ party, asOf, basis }} />
      {data ? (
        <>
          <div className="card vr-card" data-testid="gl2-tieout" data-ok={data.tieOut?.ok ? "1" : "0"}>
            <div className="gl-row__top"><h2>{t("gl2.aging.tieOut")}</h2><Balanced ok={data.tieOut?.ok && (data.operational || []).every((c) => c.ok)} /></div>
            <ul className="vr-simple">
              {(data.tieOut?.control || []).map((c) => <li key={c.code}>{c.code} · {nm(c, locale)}: <span className="gl-amount">{fmtQ(c.balance)}</span></li>)}
              <li><strong>{t("gl2.aging.control")}:</strong> <span data-testid="gl2-control-total">{fmtQ(data.tieOut?.controlTotal)}</span> · <strong>{t("gl2.aging.subledger")}:</strong> <span data-testid="gl2-subledger-total">{fmtQ(data.tieOut?.subledgerTotal)}</span></li>
              {(data.operational || []).map((c) => <li key={c.key} data-testid="gl2-operational" data-ok={c.ok ? "1" : "0"}><span className={`vr-badge ${c.ok ? "vr-badge--ok" : "vr-badge--warn"}`}>{c.ok ? "✓" : "✗"}</span> {t(`gl.chk.${c.key}`)} · {fmtQ(c.ledger)} / {fmtQ(c.expected)}</li>)}
            </ul>
          </div>
          <div className="card vr-card">
            <div className="gl-table-wrap">
              <table className="gl-table" data-testid="gl2-aging-table">
                <thead><tr><th>{party === "customer" ? t("gl2.parties.customer") : t("gl2.parties.supplier")}</th>{BUCKETS.map((b) => <th key={b} className="gl-num">{t(`gl2.aging.${b}`)}</th>)}<th className="gl-num">{t("gl.total")}</th></tr></thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.partyId || "none"} data-testid="gl2-aging-row">
                      <td>{r.partyId ? <Link to={`/accounting/parties?party=${party}&id=${r.partyId}`} data-testid="gl2-party-link">{nm(r, locale) || r.partyId}</Link> : t("gl2.parties.none")}</td>
                      {BUCKETS.map((b) => <Amt key={b} v={n2(r.buckets[b]) ? r.buckets[b] : ""} />)}
                      <Amt v={r.total} />
                    </tr>
                  ))}
                </tbody>
                <tfoot><tr><th>{t("gl.total")}</th>{BUCKETS.map((b) => <Amt key={b} v={data.totals[b]} />)}<Amt v={data.totals.total} testId="gl2-aging-total" /></tr></tfoot>
              </table>
            </div>
          </div>
        </>
      ) : !error ? <p className="vr-muted">{t("common.loading")}</p> : null}
    </div>
  );
}

function PartyStatement({ party, id }) {
  const { t, locale } = useI18n();
  const [f, setF] = useState({ from: addDays(qatarYmd(), -90), to: qatarYmd() });
  const [data, error] = useReport(`/api/accounting/subledger/${party}/${id}/statement`, f);
  const [items] = useReport(`/api/accounting/subledger/${party}/${id}/aging`, { asOf: f.to });
  const open = items?.rows?.[0]?.items || [];
  return (
    <div className="vr-card" data-testid="gl2-statement">
      <p><Link to={`/accounting/parties?party=${party}`} data-testid="gl2-back">{locale === "en" ? "←" : "→"} {party === "customer" ? t("gl2.parties.customers") : t("gl2.parties.suppliers")}</Link></p>
      <Alert error={error} />
      <div className="card vr-grid">
        <label className="vr-field"><span>{t("gl.from")}</span><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="vr-field"><span>{t("gl.to")}</span><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
      </div>
      <ExportBar report={`${party}-statement`} params={{ ...f, partyId: id }} />
      {data ? (
        <div className="card vr-card">
          <h2 data-testid="gl2-statement-name">{nm(data.partyName, locale)}</h2>
          <p><strong>{t("gl.ledger.opening")}:</strong> {fmtQ(data.opening)} · <strong>{t("gl.ledger.closing")}:</strong> <span data-testid="gl2-statement-closing">{fmtQ(data.closing)}</span></p>
          <div className="gl-table-wrap">
            <table className="gl-table">
              <thead><tr><th>{t("gl.date")}</th><th>{t("gl.number")}</th><th>{t("gl.description")}</th><th>{t("gl2.document")}</th><th className="gl-num">{t("gl2.charge")}</th><th className="gl-num">{t("gl2.settlement")}</th><th className="gl-num">{t("gl.balance")}</th></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id} data-testid="gl2-statement-row">
                    <td>{formatDate(r.entryDate, locale)}</td>
                    <td><Link to={`/accounting/journals/${r.journalId}`} className="gl-mono">{r.number}</Link></td>
                    <td>{locale === "en" ? r.descriptionEn : r.description}<br /><span className="vr-muted">{accLabel(r.account, locale)}</span></td>
                    <td className="gl-mono">{r.documentRef || ""}</td>
                    <Amt v={n2(r.charge) ? r.charge : ""} /><Amt v={n2(r.settlement) ? r.settlement : ""} /><Amt v={r.balance} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>{t("gl2.openItems")}</h3>
          <div className="gl-table-wrap">
            <table className="gl-table" data-testid="gl2-open-items">
              <thead><tr><th>{t("gl2.document")}</th><th>{t("gl.date")}</th><th>{t("gl2.due")}</th><th className="gl-num">{t("gl2.ageDays")}</th><th className="gl-num">{t("gl2.amount")}</th></tr></thead>
              <tbody>
                {open.map((i, k) => (
                  <tr key={k}><td className="gl-mono">{i.unapplied ? t("gl2.unapplied") : i.ref || i.number}</td><td>{i.date ? formatDate(i.date, locale) : ""}</td><td>{i.due ? formatDate(i.due, locale) : ""}</td><td className="gl-num">{i.unapplied ? "" : i.ageDays}</td><Amt v={i.amount} /></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : !error ? <p className="vr-muted">{t("common.loading")}</p> : null}
    </div>
  );
}

// ---------------------------------------------------------------- inventory valuation

export function StockScreen() {
  const { t, locale } = useI18n();
  const opts = useOptions();
  const [f, setF] = useState({ asOf: qatarYmd(), branchId: "" });
  const [data, error] = useReport("/api/accounting/inventory-valuation", f);
  const [all, setAll] = useState(false);
  return (
    <div className="vr-card" data-testid="gl2-stock">
      <Alert error={error} />
      <div className="card vr-grid">
        <label className="vr-field"><span>{t("gl2.asOf")}</span><input type="date" value={f.asOf} onChange={(e) => setF({ ...f, asOf: e.target.value })} data-testid="gl2-asof" /></label>
        <BranchSelect value={f.branchId} onChange={(v) => setF({ ...f, branchId: v })} opts={opts} testId="gl2-branch" />
      </div>
      <ExportBar report="inventory-valuation" params={f} />
      {data ? (
        <>
          {!data.isToday ? <p className="vr-muted" data-testid="gl2-cost-note">{t("gl2.stock.pastNote")}</p> : null}
          <div className="card vr-card">
            <h2>{t("gl2.stock.byLocation")}</h2>
            <div className="gl-table-wrap">
              <table className="gl-table" data-testid="gl2-stock-locations">
                <thead><tr><th>{t("gl.location")}</th><th className="gl-num">{t("gl2.stock.value")}</th><th className="gl-num">{t("gl2.stock.ledger")}</th><th className="gl-num">{t("gl2.difference")}</th>{data.isToday ? <th className="gl-num">{t("gl2.stock.pending")}</th> : null}</tr></thead>
                <tbody>
                  {data.locations.map((x) => (
                    <tr key={x.branchId || "none"} data-testid="gl2-stock-location" data-diff={x.difference}>
                      <td>{nm(x, locale) || "—"}</td><Amt v={x.stockValue} /><Amt v={x.ledger} /><Amt v={x.difference} />{data.isToday ? <Amt v={x.pendingValuation} /> : null}
                    </tr>
                  ))}
                </tbody>
                <tfoot><tr><th>{t("gl.total")}</th><Amt v={data.total.stockValue} testId="gl2-stock-total" /><Amt v={data.total.ledger} /><Amt v={data.total.difference} />{data.isToday ? <td /> : null}</tr></tfoot>
              </table>
            </div>
            <p className="vr-muted">{t("gl2.stock.hint")}</p>
          </div>
          <div className="card vr-card">
            <h2>{t("gl2.stock.products")}</h2>
            <div className="gl-table-wrap">
              <table className="gl-table" data-testid="gl2-stock-rows">
                <thead><tr><th>{t("gl.location")}</th><th>{t("gl2.product")}</th><th className="gl-num">{t("gl2.qty")}</th><th className="gl-num">{t("gl2.unitCost")}</th><th className="gl-num">{t("gl2.value")}</th></tr></thead>
                <tbody>
                  {(all ? data.rows : data.rows.slice(0, 200)).map((r, i) => (
                    <tr key={i} data-testid="gl2-stock-row">
                      <td>{locale === "en" ? r.locationEn : r.location}</td>
                      <td>{locale === "en" ? r.productEn : r.product}{r.damaged ? <span className="vr-badge vr-badge--warn"> {t("gl2.stock.damaged")}</span> : null}{r.costMissing ? <span className="vr-muted"> · {t("gl2.stock.noCost")}</span> : null}</td>
                      <td className="gl-num">{r.sellBy === "WEIGHT" ? `${(r.quantity / 1000).toFixed(3)} kg` : r.quantity}</td>
                      <Amt v={r.unitCost} /><Amt v={r.value} />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.rows.length > 200 && !all ? <button type="button" className="fd-linkish" onClick={() => setAll(true)}>{t("gl2.showAll", { n: data.rows.length })}</button> : null}
          </div>
        </>
      ) : !error ? <p className="vr-muted">{t("common.loading")}</p> : null}
    </div>
  );
}

// ---------------------------------------------------------------- bank / cash reconciliation

export function BankScreen() {
  const q = useQuery();
  const id = q.get("rec");
  if (id) return <RecWorkspace id={id} />;
  return <BankHome />;
}

function BankHome() {
  const { t, locale } = useI18n();
  const { canModule } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api("/api/accounting/bank-rec/accounts").then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const start = async () => {
    setBusy(true);
    setError("");
    try {
      const rec = await api("/api/accounting/bank-rec", { method: "POST", body: form });
      navigate(`/accounting/bank?rec=${rec.id}`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="vr-card" data-testid="gl2-bank">
      <p className="vr-muted">{t("gl2.bank.hint")}</p>
      <Alert error={error} notice={notice} />
      <ul className="gl-list">
        {(data?.rows || []).map((r) => (
          <li key={`${r.accountId}-${r.branchId || ""}`} className="card gl-row" data-testid="gl2-bank-account" data-key={r.systemKey || r.code}>
            <div className="gl-row__btn" style={{ cursor: "default" }}>
              <div className="gl-row__top">
                <strong>{accLabel(r, locale)}{r.branch ? ` · ${branchDisplayName(r.branch, locale)}` : ""}</strong>
                <span className="gl-amount" dir="ltr" data-testid="gl2-bank-balance">{fmtQ(r.balance)} {t("common.currency")}</span>
              </div>
              <span className="vr-muted">
                {r.lastFinalised ? t("gl2.bank.last", { date: formatDate(r.lastFinalised.statementDate, locale), n: r.lastFinalised.number }) : t("gl2.bank.never")}
                {r.unmatchedLines ? ` · ${t("gl2.bank.unmatched", { n: r.unmatchedLines })}` : ""}
              </span>
              <div className="vr-actions">
                {r.draft ? <Link className="btn-touch vr-btn" to={`/accounting/bank?rec=${r.draft.id}`} data-testid="gl2-bank-open">{t("gl2.bank.openDraft", { n: r.draft.number })}</Link> : null}
                {!r.draft && canModule("accounting", "create") ? <button type="button" className="btn-touch vr-btn" onClick={() => setForm({ accountId: r.accountId, branchId: r.branchId || "", statementDate: qatarYmd(), closingBalance: "", openingBalance: "", startDate: "", first: !r.lastFinalised })} data-testid="gl2-bank-new">{t("gl2.bank.new")}</button> : null}
                {r.lastFinalised ? <Link className="btn-touch vr-btn vr-btn--ghost" to={`/accounting/bank?rec=${r.lastFinalised.id}`}>{t("gl2.bank.viewLast")}</Link> : null}
              </div>
              {form && form.accountId === r.accountId && (form.branchId || "") === (r.branchId || "") ? (
                <div className="vr-grid" data-testid="gl2-bank-form">
                  <label className="vr-field"><span>{t("gl2.bank.statementDate")}</span><input type="date" value={form.statementDate} onChange={(e) => setForm({ ...form, statementDate: e.target.value })} data-testid="gl2-rec-date" /></label>
                  <label className="vr-field"><span>{t("gl2.bank.closing")}</span><input inputMode="decimal" value={form.closingBalance} onChange={(e) => setForm({ ...form, closingBalance: e.target.value })} data-testid="gl2-rec-closing" /></label>
                  {form.first ? (
                    <>
                      <label className="vr-field"><span>{t("gl2.bank.startDate")}</span><input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} data-testid="gl2-rec-start" /></label>
                      <label className="vr-field"><span>{t("gl2.bank.opening")}</span><input inputMode="decimal" value={form.openingBalance} onChange={(e) => setForm({ ...form, openingBalance: e.target.value })} placeholder={t("gl2.bank.openingAuto")} data-testid="gl2-rec-opening" /></label>
                    </>
                  ) : null}
                  <div className="vr-actions">
                    <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy || !form.closingBalance} onClick={start} data-testid="gl2-rec-create">{t("gl2.bank.start")}</button>
                    <button type="button" className="btn-touch vr-btn vr-btn--ghost" onClick={() => setForm(null)}>{t("common.cancel")}</button>
                  </div>
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      <CashCounts branches={data?.branches || []} onDone={(msg) => { setNotice(msg); load(); }} />
      <RecHistory />
    </div>
  );
}

function RecHistory() {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState([]);
  useEffect(() => { api("/api/accounting/bank-rec").then((d) => setRows(d.rows || [])).catch(() => setRows([])); }, []);
  if (!rows.length) return null;
  return (
    <div className="card vr-card" data-testid="gl2-rec-history">
      <h2>{t("gl2.bank.history")}</h2>
      <ul className="vr-simple">
        {rows.map((r) => (
          <li key={r.id} data-testid="gl2-rec-history-row" data-status={r.status}>
            <Link to={`/accounting/bank?rec=${r.id}`} className="gl-mono">{r.number}</Link> · {formatDate(r.statementDate, locale)} · <span className={`vr-badge ${r.status === "FINALISED" ? "vr-badge--ok" : ""}`}>{t(`gl2.status.${r.status}`)}</span>
            {r.finalisedBy ? <span className="vr-muted"> · {nm(r.finalisedBy, locale)}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CashCounts({ branches, onDone }) {
  const { t, locale } = useI18n();
  const { canModule } = useAuth();
  const [rows, setRows] = useState([]);
  const [f, setF] = useState({ branchId: "", date: qatarYmd(), counted: "", note: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api("/api/accounting/cash-counts").then((d) => setRows(d.rows || [])).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await api("/api/accounting/cash-counts", { method: "POST", body: f });
      onDone(n2(r.difference) ? t("gl2.cash.submitted", { n: r.number, diff: fmtQ(r.difference) }) : t("gl2.cash.done", { n: r.number }));
      setF({ ...f, counted: "", note: "" });
      load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card vr-card" data-testid="gl2-cash">
      <h2>{t("gl2.cash.title")}</h2>
      <p className="vr-muted">{t("gl2.cash.hint")}</p>
      <Alert error={error} />
      {canModule("accounting", "create") ? (
        <div className="vr-grid">
          <label className="vr-field"><span>{t("gl.location")}</span>
            <select value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })} data-testid="gl2-cash-branch">
              <option value="">—</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{branchDisplayName(b, locale)}</option>)}
            </select>
          </label>
          <label className="vr-field"><span>{t("gl.date")}</span><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} data-testid="gl2-cash-date" /></label>
          <label className="vr-field"><span>{t("gl2.cash.counted")}</span><input inputMode="decimal" value={f.counted} onChange={(e) => setF({ ...f, counted: e.target.value })} data-testid="gl2-cash-counted" /></label>
          <label className="vr-field"><span>{t("gl.memo")}</span><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy || !f.branchId || !f.counted} onClick={save} data-testid="gl2-cash-save">{t("gl2.cash.save")}</button>
        </div>
      ) : null}
      <ExportBar report="cash-counts" params={{}} />
      <div className="gl-table-wrap">
        <table className="gl-table" data-testid="gl2-cash-table">
          <thead><tr><th>{t("gl2.numberCol")}</th><th>{t("gl.date")}</th><th>{t("gl.location")}</th><th className="gl-num">{t("gl2.cash.counted")}</th><th className="gl-num">{t("gl2.stock.ledger")}</th><th className="gl-num">{t("gl2.difference")}</th><th>{t("gl2.statusCol")}</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-testid="gl2-cash-row" data-status={r.status}>
                <td className="gl-mono">{r.number}</td><td>{formatDate(r.statementDate, locale)}</td><td>{branchDisplayName(r.branch, locale)}</td>
                <Amt v={r.closingBalance} /><Amt v={r.ledgerBalance} /><Amt v={r.difference} />
                <td>{t(`gl2.status.${r.status}`)}{r.journal ? <> · <Link to={`/accounting/journals/${r.journal.id}`} className="gl-mono">{r.journal.number}</Link></> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RecWorkspace({ id }) {
  const { t, locale } = useI18n();
  const { canModule, user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [selS, setSelS] = useState([]);
  const [selL, setSelL] = useState([]);
  const [line, setLine] = useState({ date: qatarYmd(), description: "", reference: "", amount: "" });
  const [jform, setJform] = useState(null);
  const [reason, setReason] = useState("");
  const [accounts, setAccounts] = useState([]);
  const [branches, setBranches] = useState([]);
  const load = useCallback(() => api(`/api/accounting/bank-rec/${id}`).then((d) => { setData(d); setSelS([]); setSelL([]); }).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    api("/api/accounting/accounts").then((d) => setAccounts((d.accounts || []).filter((a) => !a.isGroup && a.active))).catch(() => null);
    api("/api/accounting/options").then((d) => setBranches(d.branches || [])).catch(() => null);
  }, []);
  const run = async (fn, msg) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const out = await fn();
      setNotice(typeof msg === "function" ? msg(out) : t(msg));
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (!data) return <div className="vr-card" data-testid="gl2-rec"><Alert error={error} />{!error ? <p className="vr-muted">{t("common.loading")}</p> : null}</div>;
  const s = data.summary;
  const draft = data.status === "DRAFT";
  const canCreate = canModule("accounting", "create") && draft;
  const sTot = data.statementLines.filter((x) => selS.includes(x.id)).reduce((a, x) => a + n2(x.amount), 0);
  const lTot = data.ledgerLines.filter((x) => selL.includes(x.id)).reduce((a, x) => a + n2(x.amount), 0);
  const sugg = new Map((data.suggestions || []).map((x) => [x.statementLineId, x.candidates]));
  const ledgerById = new Map(data.ledgerLines.map((l) => [l.id, l]));
  const toggle = (list, setList, v) => setList(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const moneyAccounts = accounts.filter((a) => ["BANK", "CASH", "CARD_CLEARING", "FAWRAN_CLEARING"].includes(a.systemKey) || a.parentId === accounts.find((x) => x.code === "1100")?.id);
  const importFile = async (file) => {
    const fd = new FormData();
    fd.append("file", file);
    await run(async () => {
      const res = await fetch(`${import.meta.env.VITE_API_URL || ""}/api/accounting/bank-rec-lines/import?accountId=${data.accountId}${data.branchId ? `&branchId=${data.branchId}` : ""}`, { method: "POST", body: fd, credentials: "include" });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const rows = body?.rows ? ` (${body.rows.map((r) => `#${r.row}`).join(", ")})` : "";
        throw new Error(`${(locale === "en" ? body?.errorEn : body?.errorAr) || body?.error || "Import failed"}${rows}`);
      }
      return body;
    }, (o) => t("gl2.rec.imported", { n: o.created, s: o.skipped }));
  };
  return (
    <div className="vr-card" data-testid="gl2-rec" data-status={data.status}>
      <p><Link to="/accounting/bank" data-testid="gl2-back">{locale === "en" ? "←" : "→"} {t("gl2.bank.title")}</Link></p>
      <div className="gl-row__top">
        <h2>{data.number} · {accLabel(data.account, locale)}{data.branch ? ` · ${branchDisplayName(data.branch, locale)}` : ""}</h2>
        <span className={`vr-badge ${draft ? "" : "vr-badge--ok"}`} data-testid="gl2-rec-status">{t(`gl2.status.${data.status}`)}</span>
      </div>
      <p className="vr-muted">{t("gl2.rec.period", { start: formatDate(`${data.scopeStart}T09:00:00Z`, locale), end: formatDate(data.statementDate, locale) })}</p>
      <Alert error={error} notice={notice} />
      <div className="card vr-card" data-testid="gl2-rec-summary">
        <div className="gl-table-wrap">
          <table className="gl-table">
            <tbody>
              <tr><td>{t("gl2.rec.ledger")}</td><Amt v={s.ledgerBalance} testId="gl2-rec-ledger" /></tr>
              <tr><td>{t("gl2.rec.statement")}</td><Amt v={s.statementBalance} testId="gl2-rec-statement" /></tr>
              <tr><td>{t("gl2.rec.ledgerOnly", { n: s.ledgerNotOnStatementCount ?? "" })}</td><Amt v={s.ledgerNotOnStatement} testId="gl2-rec-ul" /></tr>
              <tr><td>{t("gl2.rec.statementOnly", { n: s.statementNotInLedgerCount ?? "" })}</td><Amt v={s.statementNotInLedger} testId="gl2-rec-us" /></tr>
              <tr><td>{t("gl2.rec.adjStatement")}</td><Amt v={s.adjustedStatement} /></tr>
              <tr><td>{t("gl2.rec.adjLedger")}</td><Amt v={s.adjustedLedger} /></tr>
              <tr><th>{t("gl2.difference")}</th><Amt v={s.difference} testId="gl2-rec-difference" /></tr>
            </tbody>
          </table>
        </div>
        {!s.statementCheck ? <p className="vr-alert" data-testid="gl2-rec-check">{t("gl2.rec.statementCheck", { computed: fmtQ(s.statementComputed), entered: fmtQ(s.statementBalance) })}</p> : null}
        {n2(s.openingDifference) ? <p className="vr-muted">{t("gl2.rec.openingDiff", { amount: fmtQ(s.openingDifference) })}</p> : null}
        <div className="vr-actions">
          {draft && canModule("accounting", "edit") ? <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy || !s.canFinalise} onClick={() => run(() => api(`/api/accounting/bank-rec/${id}/finalise`, { method: "POST", body: { version: data.version } }), "gl2.rec.finalised")} data-testid="gl2-rec-finalise">{t("gl2.rec.finalise")}</button> : null}
          {draft && canModule("accounting", "create") ? <button type="button" className="btn-touch vr-btn" disabled={busy} onClick={() => run(() => api(`/api/accounting/bank-rec/${id}/auto-match`, { method: "POST", body: {} }), (o) => t("gl2.rec.autoMatched", { n: o.matched }))} data-testid="gl2-rec-auto">{t("gl2.rec.autoMatch")}</button> : null}
        </div>
        {data.status === "FINALISED" && user?.role === "ADMIN" ? (
          <div className="vr-grid" data-testid="gl2-rec-reopen">
            <label className="vr-field"><span>{t("gl.periods.reopenReason")}</span><input value={reason} onChange={(e) => setReason(e.target.value)} data-testid="gl2-rec-reason" /></label>
            <button type="button" className="btn-touch vr-btn" disabled={busy || !reason.trim()} onClick={() => run(() => api(`/api/accounting/bank-rec/${id}/reopen`, { method: "POST", body: { version: data.version, reason } }), "gl2.rec.reopened")} data-testid="gl2-rec-reopen-btn">{t("gl.periods.reopen")}</button>
          </div>
        ) : null}
        <ExportBar report="reconciliation" params={{ id }} />
      </div>

      {canCreate ? (
        <div className="card vr-card" data-testid="gl2-rec-add">
          <h3>{t("gl2.rec.addLines")}</h3>
          <div className="vr-grid">
            <label className="vr-field"><span>{t("gl.date")}</span><input type="date" value={line.date} onChange={(e) => setLine({ ...line, date: e.target.value })} data-testid="gl2-line-date" /></label>
            <label className="vr-field"><span>{t("gl.description")}</span><input value={line.description} onChange={(e) => setLine({ ...line, description: e.target.value })} data-testid="gl2-line-desc" /></label>
            <label className="vr-field"><span>{t("gl2.reference")}</span><input value={line.reference} onChange={(e) => setLine({ ...line, reference: e.target.value })} data-testid="gl2-line-ref" /></label>
            <label className="vr-field"><span>{t("gl2.rec.amountSigned")}</span><input inputMode="decimal" value={line.amount} onChange={(e) => setLine({ ...line, amount: e.target.value })} data-testid="gl2-line-amount" /></label>
            <button type="button" className="btn-touch vr-btn" disabled={busy || !line.description || !line.amount} onClick={() => run(() => api("/api/accounting/bank-rec-lines", { method: "POST", body: { accountId: data.accountId, branchId: data.branchId, lines: [line] } }), "gl2.rec.lineAdded").then(() => setLine({ ...line, description: "", reference: "", amount: "" }))} data-testid="gl2-line-add">{t("gl2.rec.addLine")}</button>
          </div>
          <label className="vr-field"><span>{t("gl2.rec.import")}</span><input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} data-testid="gl2-import" /></label>
          <p className="vr-muted">{t("gl2.rec.importHint")}</p>
        </div>
      ) : null}

      {canCreate && (selS.length || selL.length) ? (
        <div className="card vr-actions gl2-matchbar" data-testid="gl2-matchbar">
          <span>{t("gl2.rec.selected", { s: fmtQ(sTot), l: fmtQ(lTot) })}</span>
          <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy || !selS.length || !selL.length || Math.round(sTot * 100) !== Math.round(lTot * 100)} onClick={() => run(() => api("/api/accounting/bank-rec/matches", { method: "POST", body: { accountId: data.accountId, branchId: data.branchId, statementLineIds: selS, journalLineIds: selL } }), "gl2.rec.matched")} data-testid="gl2-match">{t("gl2.rec.match")}</button>
        </div>
      ) : null}

      <div className="card vr-card">
        <h3>{t("gl2.rec.statementLines")}</h3>
        <ul className="gl-list" data-testid="gl2-stmt-lines">
          {data.statementLines.map((x) => {
            const cands = sugg.get(x.id) || [];
            return (
              <li key={x.id} className="gl-acc" data-testid="gl2-stmt-line" data-matched={x.matchId ? "1" : "0"}>
                <div className="gl-acc__row">
                  {canCreate && !x.matchId ? <input type="checkbox" checked={selS.includes(x.id)} onChange={() => toggle(selS, setSelS, x.id)} aria-label={t("gl2.rec.select")} data-testid="gl2-stmt-select" /> : null}
                  <span className="gl-acc__name">{formatDate(x.lineDate, locale)} · {x.description}{x.reference ? <span className="vr-muted"> · {x.reference}</span> : null}</span>
                  <span className="gl-amount gl-acc__bal" dir="ltr">{fmtQ(x.amount)}</span>
                  <span className={`vr-badge ${x.matchId ? "vr-badge--ok" : "vr-badge--warn"}`}>{x.matchId ? t("gl2.rec.isMatched") : t("gl2.rec.unmatched")}</span>
                  {x.reconciliationId ? <span className="vr-badge">🔒</span> : null}
                  {x.journal ? <Link to={`/accounting/journals/${x.journal.id}`} className="gl-mono">{x.journal.number} · {t(`gl.status.${x.journal.status}`)}</Link> : null}
                </div>
                {canCreate && x.matchId && !x.reconciliationId ? <button type="button" className="fd-linkish" onClick={() => run(() => api(`/api/accounting/bank-rec/matches/${x.matchId}`, { method: "DELETE" }), "gl2.rec.unmatchedDone")} data-testid="gl2-unmatch">{t("gl2.rec.unmatch")}</button> : null}
                {canCreate && !x.matchId && cands.length ? (
                  <div className="vr-actions">
                    {cands.slice(0, 2).map((c, i) => (
                      <button key={i} type="button" className="fd-linkish" onClick={() => run(() => api("/api/accounting/bank-rec/matches", { method: "POST", body: { accountId: data.accountId, branchId: data.branchId, statementLineIds: [x.id], journalLineIds: c.journalLineIds } }), "gl2.rec.matched")} data-testid="gl2-accept">
                        {t("gl2.rec.accept")}: {c.group ? t("gl2.rec.group", { n: c.journalLineIds.length, day: c.day }) : ledgerById.get(c.journalLineIds[0])?.number || ""}
                      </button>
                    ))}
                  </div>
                ) : null}
                {canCreate && !x.matchId && (!x.journal || x.journal.status === "REJECTED") ? (
                  jform?.lineId === x.id ? (
                    <div className="vr-grid" data-testid="gl2-jform">
                      <label className="vr-field"><span>{t("gl2.rec.itemType")}</span>
                        <select value={jform.type} onChange={(e) => setJform({ ...jform, type: e.target.value })} data-testid="gl2-jtype">
                          {["CHARGE", "INTEREST", "TRANSFER", "OTHER"].map((k) => <option key={k} value={k}>{t(`gl2.item.${k}`)}</option>)}
                        </select>
                      </label>
                      {jform.type === "TRANSFER" || jform.type === "OTHER" ? (
                        <label className="vr-field"><span>{t("gl2.rec.counter")}</span>
                          <select value={jform.counterAccountId} onChange={(e) => setJform({ ...jform, counterAccountId: e.target.value })} data-testid="gl2-jcounter">
                            <option value="">—</option>
                            {(jform.type === "TRANSFER" ? moneyAccounts.filter((a) => a.id !== data.accountId) : accounts.filter((a) => !a.isControl || ["BANK", "CASH", "CARD_CLEARING", "FAWRAN_CLEARING"].includes(a.systemKey))).map((a) => <option key={a.id} value={a.id}>{accLabel(a, locale)}</option>)}
                          </select>
                        </label>
                      ) : null}
                      {accounts.find((a) => a.id === jform.counterAccountId)?.systemKey === "CASH" ? (
                        <label className="vr-field"><span>{t("gl.location")}</span>
                          <select value={jform.counterBranchId} onChange={(e) => setJform({ ...jform, counterBranchId: e.target.value })}>
                            <option value="">—</option>
                            {branches.map((b) => <option key={b.id} value={b.id}>{branchDisplayName(b, locale)}</option>)}
                          </select>
                        </label>
                      ) : null}
                      {jform.type === "TRANSFER" ? <label className="vr-field"><span>{t("gl2.rec.fee")}</span><input inputMode="decimal" value={jform.fee} onChange={(e) => setJform({ ...jform, fee: e.target.value })} data-testid="gl2-jfee" /></label> : null}
                      <div className="vr-actions">
                        <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy} onClick={() => run(() => api(`/api/accounting/bank-rec-lines/${x.id}/journal`, { method: "POST", body: jform }), (o) => t("gl2.rec.journalPrepared", { n: o.number })).then(() => setJform(null))} data-testid="gl2-jsave">{t("gl2.rec.prepare")}</button>
                        <button type="button" className="btn-touch vr-btn vr-btn--ghost" onClick={() => setJform(null)}>{t("common.cancel")}</button>
                      </div>
                    </div>
                  ) : (
                    <div className="vr-actions">
                      <button type="button" className="fd-linkish" onClick={() => setJform({ lineId: x.id, type: n2(x.amount) < 0 ? "CHARGE" : "TRANSFER", counterAccountId: "", counterBranchId: "", fee: "" })} data-testid="gl2-jopen">{t("gl2.rec.createJournal")}</button>
                      {!x.journal ? <button type="button" className="fd-linkish" onClick={() => run(() => api(`/api/accounting/bank-rec-lines/${x.id}`, { method: "DELETE", body: { version: x.version } }), "gl2.rec.lineDeleted")} data-testid="gl2-line-delete">{t("common.delete")}</button> : null}
                    </div>
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="card vr-card">
        <h3>{t("gl2.rec.ledgerLines")}</h3>
        {data.ledgerTruncated ? <p className="vr-muted">{t("gl2.rec.truncated")}</p> : null}
        <ul className="gl-list" data-testid="gl2-ledger-lines">
          {data.ledgerLines.map((l) => (
            <li key={l.id} className="gl-acc" data-testid="gl2-ledger-line" data-matched={l.matchId ? "1" : "0"}>
              <div className="gl-acc__row">
                {canCreate && !l.matchId ? <input type="checkbox" checked={selL.includes(l.id)} onChange={() => toggle(selL, setSelL, l.id)} aria-label={t("gl2.rec.select")} data-testid="gl2-ledger-select" /> : null}
                <span className="gl-acc__name">{formatDate(l.entryDate, locale)} · <Link to={`/accounting/journals/${l.journalId}`} className="gl-mono">{l.number}</Link> · {locale === "en" ? l.descriptionEn || l.description : l.description}</span>
                <span className="gl-amount gl-acc__bal" dir="ltr">{fmtQ(l.amount)}</span>
                <span className={`vr-badge ${l.matchId ? "vr-badge--ok" : ""}`}>{l.matchId ? t("gl2.rec.isMatched") : t("gl2.rec.outstanding")}</span>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- fixed assets

export function AssetsScreen() {
  const q = useQuery();
  const id = q.get("id");
  return id ? <AssetDetail id={id} /> : <AssetList />;
}

function AssetList() {
  const { t, locale } = useI18n();
  const { canModule } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [month, setMonth] = useState(qatarYmd().slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => api("/api/accounting/fixed-assets").then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const runDep = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const o = await api("/api/accounting/fixed-assets/depreciation/run", { method: "POST", body: { month } });
      setNotice(t("gl2.assets.ran", { n: o.posted.length, a: o.already, b: o.blocked.length }));
      load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="vr-card" data-testid="gl2-assets">
      <p className="vr-muted">{t("gl2.assets.hint")}</p>
      <Alert error={error} notice={notice} />
      {canModule("accounting", "edit") ? (
        <div className="card vr-grid" data-testid="gl2-dep-run">
          <label className="vr-field"><span>{t("gl2.assets.month")}</span><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} data-testid="gl2-dep-month" /></label>
          <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy || !month} onClick={runDep} data-testid="gl2-dep-run-btn">{t("gl2.assets.run")}</button>
          {data ? <span className="vr-muted" data-testid="gl2-dep-due">{t("gl2.assets.due", { n: data.dueThisMonth })}</span> : null}
        </div>
      ) : null}
      {canModule("accounting", "create") ? (
        adding ? <AssetForm onDone={(msg) => { setAdding(false); setNotice(msg); load(); }} onCancel={() => setAdding(false)} /> : <div className="vr-actions"><button type="button" className="btn-touch vr-btn" onClick={() => setAdding(true)} data-testid="gl2-asset-new">+ {t("gl2.assets.new")}</button></div>
      ) : null}
      <ExportBar report="fixed-assets" params={{}} />
      {data ? (
        <div className="card vr-card">
          <div className="gl-table-wrap">
            <table className="gl-table" data-testid="gl2-assets-table">
              <thead><tr><th>{t("gl2.numberCol")}</th><th>{t("gl2.assets.name")}</th><th>{t("gl2.assets.category")}</th><th>{t("gl.location")}</th><th className="gl-num">{t("gl2.assets.cost")}</th><th className="gl-num">{t("gl2.assets.accumulated")}</th><th className="gl-num">{t("gl2.assets.bookValue")}</th><th>{t("gl2.statusCol")}</th></tr></thead>
              <tbody>
                {data.rows.map((a) => (
                  <tr key={a.id} data-testid="gl2-asset-row" data-status={a.status}>
                    <td><Link to={`/accounting/assets?id=${a.id}`} className="gl-mono" data-testid="gl2-asset-link">{a.number}</Link></td>
                    <td>{nm(a, locale)}</td>
                    <td>{t(`gl2.cat.${a.category}`)}</td>
                    <td>{a.branchName ? branchDisplayName(a.branchName, locale) : ""}</td>
                    <Amt v={a.cost} /><Amt v={a.accumulated} /><Amt v={a.bookValue} />
                    <td>{t(`gl2.astatus.${a.status}`)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><th colSpan={4}>{t("gl.total")}</th><Amt v={data.totals.cost} /><Amt v={data.totals.accumulated} /><Amt v={data.totals.bookValue} /><td /></tr></tfoot>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function AssetForm({ onDone, onCancel }) {
  const { t, locale } = useI18n();
  const accounts = useAccountsList();
  const opts = useOptions();
  const [f, setF] = useState({ name: "", nameEn: "", category: "EQUIPMENT", branchId: "", cost: "", salvage: "0", acquisitionDate: qatarYmd(), usefulLifeMonths: "36", fundingAccountId: "", fundingBranchId: "", openingAccumulated: "", startMonth: "", note: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const funding = accounts.filter((a) => !a.isGroup && a.active && (!a.isControl || a.systemKey === "CASH") && !["INCOME", "EXPENSE"].includes(a.type) && !["FIXED_ASSETS", "VEHICLES", "ACCUM_DEPRECIATION"].includes(a.systemKey));
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const body = { ...f, usefulLifeMonths: Number(f.usefulLifeMonths) };
      for (const k of ["openingAccumulated", "startMonth", "fundingBranchId", "branchId"]) if (!body[k]) delete body[k];
      const a = await api("/api/accounting/fixed-assets", { method: "POST", body });
      onDone(t("gl2.assets.created", { n: a.number, j: a.acquisition?.number || "" }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card vr-card" data-testid="gl2-asset-form">
      <h3>{t("gl2.assets.new")}</h3>
      <Alert error={error} />
      <div className="vr-grid">
        <label className="vr-field"><span>{t("gl2.assets.nameAr")}</span><input dir="rtl" value={f.name} onChange={set("name")} data-testid="gl2-asset-name" /></label>
        <label className="vr-field"><span>{t("gl2.assets.nameEn")}</span><input dir="ltr" value={f.nameEn} onChange={set("nameEn")} data-testid="gl2-asset-nameEn" /></label>
        <label className="vr-field"><span>{t("gl2.assets.category")}</span>
          <select value={f.category} onChange={set("category")} data-testid="gl2-asset-category">
            {["FURNITURE", "EQUIPMENT", "VEHICLE", "IT", "FITOUT", "OTHER"].map((c) => <option key={c} value={c}>{t(`gl2.cat.${c}`)}</option>)}
          </select>
        </label>
        <BranchSelect value={f.branchId} onChange={(v) => setF({ ...f, branchId: v })} opts={opts} testId="gl2-asset-branch" allLabel="—" />
        <label className="vr-field"><span>{t("gl2.assets.cost")}</span><input inputMode="decimal" value={f.cost} onChange={set("cost")} data-testid="gl2-asset-cost" /></label>
        <label className="vr-field"><span>{t("gl2.assets.salvage")}</span><input inputMode="decimal" value={f.salvage} onChange={set("salvage")} data-testid="gl2-asset-salvage" /></label>
        <label className="vr-field"><span>{t("gl2.assets.acquired")}</span><input type="date" value={f.acquisitionDate} onChange={set("acquisitionDate")} data-testid="gl2-asset-date" /></label>
        <label className="vr-field"><span>{t("gl2.assets.life")}</span><input inputMode="numeric" value={f.usefulLifeMonths} onChange={set("usefulLifeMonths")} data-testid="gl2-asset-life" /></label>
        <label className="vr-field"><span>{t("gl2.assets.funding")}</span>
          <select value={f.fundingAccountId} onChange={set("fundingAccountId")} data-testid="gl2-asset-funding">
            <option value="">—</option>
            {funding.map((a) => <option key={a.id} value={a.id}>{accLabel(a, locale)}</option>)}
          </select>
        </label>
        {accounts.find((a) => a.id === f.fundingAccountId)?.systemKey === "CASH" ? <BranchSelect value={f.fundingBranchId} onChange={(v) => setF({ ...f, fundingBranchId: v })} opts={opts} testId="gl2-asset-fundbranch" allLabel="—" /> : null}
        <label className="vr-field"><span>{t("gl2.assets.openingAcc")}</span><input inputMode="decimal" value={f.openingAccumulated} onChange={set("openingAccumulated")} data-testid="gl2-asset-openacc" /></label>
        <label className="vr-field"><span>{t("gl2.assets.startMonth")}</span><input type="month" value={f.startMonth} onChange={set("startMonth")} data-testid="gl2-asset-start" /></label>
      </div>
      <p className="vr-muted">{t("gl2.assets.formHint")}</p>
      <div className="vr-actions">
        <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy || !f.name || !f.cost || !f.fundingAccountId} onClick={save} data-testid="gl2-asset-save">{t("gl2.assets.save")}</button>
        <button type="button" className="btn-touch vr-btn vr-btn--ghost" onClick={onCancel}>{t("common.cancel")}</button>
      </div>
    </div>
  );
}

function AssetDetail({ id }) {
  const { t, locale } = useI18n();
  const { canModule } = useAuth();
  const navigate = useNavigate();
  const [a, setA] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [disp, setDisp] = useState(null);
  const [money, setMoney] = useState([]);
  const load = useCallback(() => api(`/api/accounting/fixed-assets/${id}`).then(setA).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api("/api/accounting/bank-rec/accounts").then((d) => setMoney(d.rows || [])).catch(() => null); }, []);
  const run = async (fn, msg) => {
    setBusy(true);
    setError("");
    try {
      const o = await fn();
      setNotice(typeof msg === "function" ? msg(o) : t(msg));
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (!a) return <div className="vr-card"><Alert error={error} /></div>;
  const uniqueMoney = [...new Map(money.map((m) => [m.accountId, m])).values()];
  return (
    <div className="vr-card" data-testid="gl2-asset" data-status={a.status}>
      <p><Link to="/accounting/assets" data-testid="gl2-back">{locale === "en" ? "←" : "→"} {t("gl2.assets.title")}</Link></p>
      <Alert error={error} notice={notice} />
      <div className="card vr-card">
        <div className="gl-row__top"><h2>{a.number} · {nm(a, locale)}</h2><span className="vr-badge" data-testid="gl2-asset-status">{t(`gl2.astatus.${a.status}`)}</span></div>
        <dl className="gl2-dl">
          <dt>{t("gl2.assets.category")}</dt><dd>{t(`gl2.cat.${a.category}`)}</dd>
          <dt>{t("gl.location")}</dt><dd>{a.branchName ? branchDisplayName(a.branchName, locale) : "—"}</dd>
          <dt>{t("gl2.assets.acquired")}</dt><dd>{formatDate(a.acquisitionDate, locale)}</dd>
          <dt>{t("gl2.assets.cost")}</dt><dd>{fmtQ(a.cost)}</dd>
          <dt>{t("gl2.assets.salvage")}</dt><dd>{fmtQ(a.salvage)}</dd>
          <dt>{t("gl2.assets.life")}</dt><dd>{a.usefulLifeMonths}</dd>
          <dt>{t("gl2.assets.accumulated")}</dt><dd data-testid="gl2-asset-acc">{fmtQ(a.accumulated)}</dd>
          <dt>{t("gl2.assets.bookValue")}</dt><dd data-testid="gl2-asset-nbv">{fmtQ(a.bookValue)}</dd>
          <dt>{t("gl2.assets.accounts")}</dt><dd>{accLabel(a.assetAccount, locale)} · {accLabel(a.accumAccount, locale)} · {accLabel(a.expenseAccount, locale)}</dd>
          <dt>{t("gl2.assets.acqJournal")}</dt><dd>{a.acquisition ? <Link to={`/accounting/journals/${a.acquisition.id}`} className="gl-mono" data-testid="gl2-asset-acq">{a.acquisition.number} · {t(`gl.status.${a.acquisition.status}`)}</Link> : "—"}</dd>
          {a.disposal ? <><dt>{t("gl2.assets.dispJournal")}</dt><dd><Link to={`/accounting/journals/${a.disposal.id}`} className="gl-mono">{a.disposal.number} · {t(`gl.status.${a.disposal.status}`)}</Link></dd></> : null}
        </dl>
        <div className="vr-actions">
          {canModule("accounting", "create") && a.status === "ACTIVE" && !disp ? <button type="button" className="btn-touch vr-btn" onClick={() => setDisp({ date: qatarYmd(), proceeds: "", accountId: "", branchId: "" })} data-testid="gl2-asset-dispose">{t("gl2.assets.dispose")}</button> : null}
          {canModule("accounting", "create") && a.disposal && ["DRAFT", "REJECTED"].includes(a.disposal.status) ? <button type="button" className="btn-touch vr-btn" disabled={busy} onClick={() => run(() => api(`/api/accounting/fixed-assets/${id}/cancel-disposal`, { method: "POST", body: {} }), "gl2.assets.disposalCancelled")}>{t("gl2.assets.cancelDisposal")}</button> : null}
          {canModule("accounting", "create") && a.acquisition && ["DRAFT", "REJECTED"].includes(a.acquisition.status) ? <button type="button" className="btn-touch vr-btn" disabled={busy} onClick={async () => { try { await api(`/api/accounting/fixed-assets/${id}`, { method: "DELETE", body: { version: a.version } }); navigate("/accounting/assets"); } catch (e) { setError(e.message); } }} data-testid="gl2-asset-delete">{t("common.delete")}</button> : null}
        </div>
        {disp ? (
          <div className="vr-grid" data-testid="gl2-dispose-form">
            <label className="vr-field"><span>{t("gl.date")}</span><input type="date" value={disp.date} onChange={(e) => setDisp({ ...disp, date: e.target.value })} data-testid="gl2-dispose-date" /></label>
            <label className="vr-field"><span>{t("gl2.assets.proceeds")}</span><input inputMode="decimal" value={disp.proceeds} onChange={(e) => setDisp({ ...disp, proceeds: e.target.value })} data-testid="gl2-dispose-proceeds" /></label>
            <label className="vr-field"><span>{t("gl2.assets.receivedIn")}</span>
              <select value={disp.accountId} onChange={(e) => setDisp({ ...disp, accountId: e.target.value })} data-testid="gl2-dispose-account">
                <option value="">—</option>
                {uniqueMoney.map((m) => <option key={m.accountId} value={m.accountId}>{accLabel(m, locale)}</option>)}
              </select>
            </label>
            <div className="vr-actions">
              <button type="button" className="btn-touch vr-btn vr-btn--primary" disabled={busy} onClick={() => run(() => api(`/api/accounting/fixed-assets/${id}/dispose`, { method: "POST", body: { ...disp, version: a.version } }), (o) => t("gl2.assets.disposed", { j: o.disposal?.number || "" })).then(() => setDisp(null))} data-testid="gl2-dispose-save">{t("gl2.assets.dispose")}</button>
              <button type="button" className="btn-touch vr-btn vr-btn--ghost" onClick={() => setDisp(null)}>{t("common.cancel")}</button>
            </div>
          </div>
        ) : null}
      </div>
      <div className="card vr-card">
        <h3>{t("gl2.assets.schedule")}</h3>
        <ExportBar report="asset-schedule" params={{ assetId: id }} />
        <div className="gl-table-wrap">
          <table className="gl-table" data-testid="gl2-schedule">
            <thead><tr><th>{t("gl2.assets.month")}</th><th className="gl-num">{t("gl2.amount")}</th><th className="gl-num">{t("gl2.assets.accumulated")}</th><th className="gl-num">{t("gl2.assets.bookValue")}</th><th>{t("gl2.assets.posted")}</th></tr></thead>
            <tbody>
              {a.schedule.map((s) => (
                <tr key={s.month} data-testid="gl2-schedule-row" data-posted={s.posted ? "1" : "0"}><td>{s.month}</td><Amt v={s.amount} /><Amt v={s.accumulated} /><Amt v={s.bookValue} /><td>{s.posted ? "✓" : ""}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- audit log

export function AuditScreen() {
  const { t, locale } = useI18n();
  const [f, setF] = useState({ userId: "", action: "", from: addDays(qatarYmd(), -30), to: qatarYmd(), journal: "" });
  const [data, error] = useReport("/api/accounting/audit-log", f);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="vr-card" data-testid="gl2-audit">
      <Alert error={error} />
      <div className="card vr-grid">
        <label className="vr-field"><span>{t("gl2.audit.user")}</span>
          <select value={f.userId} onChange={set("userId")} data-testid="gl2-audit-user">
            <option value="">{t("gl.all")}</option>
            {(data?.users || []).map((u) => <option key={u.id} value={u.id}>{nm(u, locale)}</option>)}
          </select>
        </label>
        <label className="vr-field"><span>{t("gl2.audit.action")}</span>
          <select value={f.action} onChange={set("action")} data-testid="gl2-audit-action">
            <option value="">{t("gl.all")}</option>
            {(data?.actionList || []).map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        </label>
        <label className="vr-field"><span>{t("gl.from")}</span><input type="date" value={f.from} onChange={set("from")} /></label>
        <label className="vr-field"><span>{t("gl.to")}</span><input type="date" value={f.to} onChange={set("to")} /></label>
        <label className="vr-field"><span>{t("gl2.audit.journal")}</span><input value={f.journal} onChange={set("journal")} placeholder="JE-000001" data-testid="gl2-audit-journal" /></label>
      </div>
      <ExportBar report="audit-log" params={f} />
      {data ? (
        <>
          <div className="card vr-card">
            <h2>{t("gl2.audit.actions")} ({data.count})</h2>
            <div className="gl-table-wrap">
              <table className="gl-table" data-testid="gl2-audit-table">
                <thead><tr><th>{t("gl2.audit.time")}</th><th>{t("gl2.audit.user")}</th><th>{t("gl2.audit.action")}</th><th>{t("gl2.audit.details")}</th></tr></thead>
                <tbody>
                  {data.actions.map((r) => (
                    <tr key={r.id} data-testid="gl2-audit-row" data-action={r.action}>
                      <td>{formatDateTime(r.createdAt, locale)}</td><td>{nm(r.user, locale)}</td><td className="gl-mono">{r.action}</td>
                      <td>{r.entityType === "JournalEntry" ? <Link to={`/accounting/journals/${r.entityId}`}>{r.summary}</Link> : r.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {!f.action ? (
            <div className="card vr-card">
              <h2>{t("gl2.audit.postings")} ({data.postingCount})</h2>
              <div className="gl-table-wrap">
                <table className="gl-table" data-testid="gl2-postings-table">
                  <thead><tr><th>{t("gl2.audit.time")}</th><th>{t("gl.number")}</th><th>{t("gl2.audit.source")}</th><th className="gl-num">{t("gl.total")}</th><th>{t("gl2.audit.user")}</th></tr></thead>
                  <tbody>
                    {data.postings.map((p) => (
                      <tr key={p.id} data-testid="gl2-posting-row">
                        <td>{formatDateTime(p.createdAt, locale)}</td>
                        <td><Link to={`/accounting/journals/${p.journalEntryId}`} className="gl-mono">{p.number}</Link></td>
                        <td>{t(`gl.src.${p.sourceType}`) === `gl.src.${p.sourceType}` ? p.sourceType || p.kind : t(`gl.src.${p.sourceType}`)} · {p.event}</td>
                        <Amt v={p.totalDebit} />
                        <td>{nm(p.user, locale) || t("gl2.audit.system")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
