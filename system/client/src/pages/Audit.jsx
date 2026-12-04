import React, { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, apiBlob } from "../api/client.js";
import { useI18n } from "../context/LanguageContext.jsx";
import { formatDateTime } from "../utils/qatarDate.js";
import { usePagedHistory } from "../components/HistoryPanel.jsx";
import { auditActionLabel, auditCategoryLabel, auditTypeLabel } from "../lib/auditLabels.js";
import "../components/UxDialog.css";

/** fix-ux: filters kept in the URL so a filtered view can be shared or reloaded. */
const KEYS = ["from", "to", "userId", "category", "action", "location", "entityType", "q"];

export default function Audit() {
  const { t, locale } = useI18n();
  const [params, setParams] = useSearchParams();
  const [msg, setMsg] = useState("");
  const [facets, setFacets] = useState({ actions: [], categories: [], entityTypes: [], users: [], branches: [] });
  const [exporting, setExporting] = useState(false);
  const filters = useMemo(() => Object.fromEntries(KEYS.map((k) => [k, params.get(k) || ""])), [params]);
  // The search box applies on Enter / Search so typing does not reload every keystroke.
  const [qText, setQText] = useState(filters.q);
  useEffect(() => setQText(filters.q), [filters.q]);

  useEffect(() => {
    api("/api/audit-logs/facets").then(setFacets).catch((e) => setMsg(e.message));
  }, []);

  const query = useMemo(() => {
    const p = new URLSearchParams({ limit: "100" });
    for (const k of KEYS) if (filters[k]) p.set(k, filters[k]);
    return p.toString();
  }, [filters]);
  const h = usePagedHistory("/api/audit-logs/page", query, setMsg);

  const setFilter = (patch) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };
  const active = KEYS.some((k) => filters[k]);
  const name = (o) => (o ? (locale === "en" ? o.nameEn || o.name : o.name) : "");
  const actionsShown = facets.actions.filter((a) => !filters.category || a.category === filters.category);

  const exportCsv = async () => {
    setExporting(true);
    setMsg("");
    try {
      const p = new URLSearchParams(query);
      p.delete("limit");
      p.set("lang", locale === "en" ? "en" : "ar");
      const blob = await apiBlob(`/api/audit-logs/export?${p.toString()}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `audit-log-${locale === "en" ? "en" : "ar"}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) {
      setMsg(e.message || t("audit.loadError"));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
      <h1 style={{ margin: 0 }}>{t("audit.title")}</h1>
      <p style={{ margin: 0, color: "var(--muted)", fontSize: 14 }}>{t("audit.intro")}</p>

      <form
        className="card ux-audit-filters"
        data-testid="audit-filters"
        onSubmit={(e) => {
          e.preventDefault();
          setFilter({ q: qText.trim() });
        }}
      >
        <label className="ux-field">
          <span>{t("ux.audit.from")}</span>
          <input type="date" data-testid="audit-from" value={filters.from} max={filters.to || undefined} onChange={(e) => setFilter({ from: e.target.value })} />
        </label>
        <label className="ux-field">
          <span>{t("ux.audit.to")}</span>
          <input type="date" data-testid="audit-to" value={filters.to} min={filters.from || undefined} onChange={(e) => setFilter({ to: e.target.value })} />
        </label>
        <label className="ux-field">
          <span>{t("audit.user")}</span>
          <select data-testid="audit-user" value={filters.userId} onChange={(e) => setFilter({ userId: e.target.value })}>
            <option value="">{t("ux.audit.allUsers")}</option>
            {facets.users.map((u) => (
              <option key={u.id} value={u.id}>{name(u)}{u.removedAt ? ` (${t("ux.users.removedShort")})` : ""}</option>
            ))}
          </select>
        </label>
        <label className="ux-field">
          <span>{t("ux.audit.group")}</span>
          <select
            data-testid="audit-category"
            value={filters.category}
            onChange={(e) => {
              const category = e.target.value;
              const keep = !category || facets.actions.some((a) => a.action === filters.action && a.category === category);
              setFilter({ category, action: keep ? filters.action : "" });
            }}
          >
            <option value="">{t("ux.audit.allGroups")}</option>
            {facets.categories.map((c) => <option key={c} value={c}>{auditCategoryLabel(c, locale)}</option>)}
          </select>
        </label>
        <label className="ux-field">
          <span>{t("audit.action")}</span>
          <select data-testid="audit-action" value={filters.action} onChange={(e) => setFilter({ action: e.target.value })}>
            <option value="">{t("ux.audit.allActions")}</option>
            {actionsShown.map((a) => <option key={a.action} value={a.action}>{auditActionLabel(a.action, locale)} · {a.action}</option>)}
          </select>
        </label>
        <label className="ux-field">
          <span>{t("ux.audit.location")}</span>
          <select data-testid="audit-location" value={filters.location} onChange={(e) => setFilter({ location: e.target.value })}>
            <option value="">{t("ux.audit.allLocations")}</option>
            <option value="none">{t("ux.audit.orgWide")}</option>
            {facets.branches.map((b) => <option key={b.id} value={b.id}>{name(b)}</option>)}
          </select>
        </label>
        <label className="ux-field">
          <span>{t("ux.audit.recordType")}</span>
          <select data-testid="audit-type" value={filters.entityType} onChange={(e) => setFilter({ entityType: e.target.value })}>
            <option value="">{t("ux.audit.allTypes")}</option>
            {facets.entityTypes.map((x) => <option key={x} value={x}>{auditTypeLabel(x, locale)}</option>)}
          </select>
        </label>
        <label className="ux-field ux-field--wide">
          <span>{t("ux.audit.search")}</span>
          <input type="search" data-testid="audit-q" value={qText} placeholder={t("ux.audit.searchPh")} onChange={(e) => setQText(e.target.value)} />
        </label>
        <div className="ux-audit-filters__actions">
          <button type="submit" className="btn-touch ux-btn ux-btn--primary" data-testid="audit-search">{t("ux.audit.apply")}</button>
          <button type="button" className="btn-touch ux-btn" data-testid="audit-clear" disabled={!active} onClick={() => { setQText(""); setParams(new URLSearchParams(), { replace: true }); }}>
            {t("ux.audit.clear")}
          </button>
          <button type="button" className="btn-touch ux-btn" data-testid="audit-refresh" onClick={() => h.reload()}>{t("pos.refresh")}</button>
          <button type="button" className="btn-touch ux-btn" data-testid="audit-export" disabled={exporting} onClick={exportCsv}>
            {exporting ? t("pos.processing") : t("ux.audit.csv")}
          </button>
        </div>
      </form>

      {msg ? <p style={{ color: "var(--danger)", margin: 0 }} role="alert">{msg}</p> : null}

      <div className="card" style={{ overflowX: "auto" }}>
        <table className="audit-table ux-audit-table" data-testid="audit-table">
          <thead>
            <tr>
              <th>{t("returns.colDate")}</th>
              <th>{t("audit.action")}</th>
              <th>{t("audit.user")}</th>
              <th>{t("ux.audit.location")}</th>
              <th>{t("ux.audit.record")}</th>
              <th>{t("audit.summary")}</th>
            </tr>
          </thead>
          <tbody>
            {h.rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="audit-table__empty">
                  {h.loading ? t("common.loading") : msg ? "—" : active ? t("ux.audit.noMatch") : t("audit.empty") || "—"}
                </td>
              </tr>
            ) : (
              h.rows.map((r) => (
                <tr key={r.id} data-testid="audit-row" data-action={r.action}>
                  <td className="audit-table__date">{formatDateTime(r.createdAt, locale)}</td>
                  <td>
                    <div>{auditActionLabel(r.action, locale)}</div>
                    <code className="audit-table__action">{r.action}</code>
                  </td>
                  <td>
                    {r.user ? name(r.user) || r.user.email : "—"}
                    {r.user?.removedAt ? <span className="ux-audit-chip" style={{ marginInlineStart: 6 }}>{t("ux.users.removedShort")}</span> : null}
                  </td>
                  <td>{r.branch ? name(r.branch) : <span className="ux-note">{t("ux.audit.orgWide")}</span>}</td>
                  <td>
                    {r.entityType ? <div>{auditTypeLabel(r.entityType, locale)}</div> : null}
                    {r.entityId ? <code style={{ fontSize: 11, overflowWrap: "anywhere" }}>{r.entityId}</code> : "—"}
                  </td>
                  <td style={{ overflowWrap: "anywhere" }}>{r.summary || "—"}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        <div className="an-more" ref={h.sentinel} style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", paddingTop: 10 }}>
          <span className="ux-note" data-testid="audit-count">{t("ux.audit.shown", { n: String(h.rows.length) })}</span>
          {h.done ? (
            <span className="ux-note">{h.rows.length ? t("hist.end") : ""}</span>
          ) : (
            <button type="button" className="btn-touch ux-btn" data-testid="audit-more" disabled={h.loading} onClick={h.more}>
              {h.loading ? t("common.loading") : t("hist.loadMore")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
