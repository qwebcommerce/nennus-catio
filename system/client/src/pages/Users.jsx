import React, { useEffect, useState } from "react";
import { api, editErrorMessage } from "../api/client.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import { branchDisplayName } from "../utils/displayLabels.js";
import { ROLE_OPTIONS, roleNeedsBranch, roleOptionsFor } from "../lib/roles.js";
import { formatDate } from "../utils/qatarDate.js";
import UxDialog from "../components/UxDialog.jsx";
import useUxDialog from "../components/useUxDialog.jsx";

export default function Users() {
  const { t, locale } = useI18n();
  const { refreshUser, user: me } = useAuth();
  const { showToast } = useToast();
  const [users, setUsers] = useState([]);
  const [branches, setBranches] = useState([]);
  const [maxUsers, setMaxUsers] = useState(30);
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    email: "",
    password: "",
    name: "",
    role: "SALES",
    branchId: "",
  });

  // fix-ux: removed (archived) accounts are listed read-only only with "Show removed".
  const [showRemoved, setShowRemoved] = useState(false);
  const [removedCount, setRemovedCount] = useState(0);
  // fix-ux: in-app dialogs (delete / remove, deactivate, set password) instead of browser pop-ups.
  const [dlg, setDlg] = useState(null);
  const [dlgBusy, setDlgBusy] = useState(false);
  const [dlgError, setDlgError] = useState("");
  const popup = useUxDialog();

  const activeCount = users.filter((u) => u.active !== false && !u.removedAt).length;
  const atLimit = activeCount >= maxUsers;
  const displayName = (u) => (locale === "en" ? u.nameEn || u.name : u.name);

  const load = async (withRemoved = showRemoved) => {
    const data = await api(`/api/users${withRemoved ? "?includeRemoved=1" : ""}`);
    setRemovedCount(data?.removedCount ?? 0);
    if (Array.isArray(data)) {
      setUsers(data);
      setMaxUsers(30);
      return;
    }
    setUsers(Array.isArray(data?.users) ? data.users : []);
    setMaxUsers(data?.maxUsers ?? 30);
  };

  useEffect(() => {
    load().catch(() => {});
    api("/api/branches").then(setBranches).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const closeDlg = () => {
    if (dlgBusy) return;
    setDlg(null);
    setDlgError("");
  };

  /** fix-ux: asks the server what Delete would do (real delete or remove) before showing the dialog. */
  const askDelete = async (u) => {
    setDlgError("");
    setDlg({ kind: "delete", user: u, check: null, typed: "" });
    try {
      const check = await api(`/api/users/${u.id}/delete-check`);
      setDlg((d) => (d && d.user.id === u.id ? { ...d, check } : d));
    } catch (err) {
      setDlgError(err.message || t("errors.generic"));
    }
  };

  const confirmDelete = async () => {
    const { user: u, check } = dlg;
    setDlgBusy(true);
    setDlgError("");
    try {
      const out = await api(`/api/users/${u.id}`, { method: "DELETE", body: { version: check?.version ?? u.version } });
      setDlg(null);
      await load();
      await refreshUser?.();
      showToast(out?.mode === "delete" ? t("ux.users.deleted", { name: displayName(u) }) : t("ux.users.removed", { name: displayName(u) }), "success");
    } catch (err) {
      setDlgError(editErrorMessage(err, t) || t("errors.generic"));
      if (err?.code === "STALE_EDIT") await askDelete(u);
    } finally {
      setDlgBusy(false);
    }
  };

  const create = async (e) => {
    e.preventDefault();
    setFormError("");
    if (atLimit) {
      setFormError(t("users.limitReached", { max: maxUsers }));
      return;
    }
    if (roleNeedsBranch(form.role) && !form.branchId) {
      setFormError(t("users.branchRequired"));
      return;
    }
    setBusy(true);
    try {
      await api("/api/users", {
        method: "POST",
        body: { ...form, branchId: form.branchId || null },
      });
      setForm({ email: "", password: "", name: "", role: "SALES", branchId: "" });
      await load();
      await refreshUser?.();
      showToast(t("users.toastCreated"), "success");
    } catch (err) {
      setFormError(err.message || t("errors.generic"));
      showToast(err.message || t("errors.generic"), "error");
    } finally {
      setBusy(false);
    }
  };

  const updateRole = async (u, role) => {
    if (u.isOrgOwner) return;
    // A role change signs the person out so their menus and rights reload.
    if (!(await popup.ask({ title: t("dlg.roleTitle"), message: t("users.confirmRoleChange", { name: u.name, role: t(`role.${role}`) }), confirmLabel: t("dlg.roleTitle"), testId: "dlg-role" }))) {
      await load();
      return;
    }
    if (roleNeedsBranch(role) && !u.branchId) {
      showToast(t("users.branchRequired"), "error");
      await load();
      return;
    }
    try {
      await api(`/api/users/${u.id}`, { method: "PATCH", body: { role, version: u.version } });
      await load();
      showToast(t("users.saved"), "success");
    } catch (err) {
      // A stale copy (NFR-13) shows the bilingual notice; the reload brings the latest values.
      showToast(editErrorMessage(err, t) || t("errors.generic"), "error");
      await load();
    }
  };

  const updateBranch = async (u, branchId) => {
    if (u.isOrgOwner) return;
    if (roleNeedsBranch(u.role) && !branchId) {
      showToast(t("users.branchRequired"), "error");
      await load();
      return;
    }
    try {
      await api(`/api/users/${u.id}`, {
        method: "PATCH",
        body: { branchId: branchId || null, version: u.version },
      });
      await load();
      showToast(t("users.saved"), "success");
    } catch (err) {
      showToast(editErrorMessage(err, t) || "Failed", "error");
      await load();
    }
  };

  /** The owner sets a new password for a staff member who forgot theirs (signs them out everywhere). */
  const setPassword = (u) => {
    setDlgError("");
    setDlg({ kind: "password", user: u, password: "" });
  };

  const confirmPassword = async () => {
    const { user: u, password } = dlg;
    if (String(password).length < 6) {
      setDlgError(t("ux.users.passwordShort"));
      return;
    }
    setDlgBusy(true);
    try {
      await api(`/api/users/${u.id}`, { method: "PATCH", body: { password, version: u.version } });
      setDlg(null);
      await load();
      showToast(t("users.passwordSet"), "success");
    } catch (err) {
      setDlgError(editErrorMessage(err, t) || t("errors.generic"));
      await load();
    } finally {
      setDlgBusy(false);
    }
  };

  /** FR-07: staff are deactivated, never deleted (their sales and audit rows keep the author). */
  const setActive = async (u, active, confirmed = false) => {
    if (u.isOrgOwner) return;
    if (!active && !confirmed) {
      setDlgError("");
      setDlg({ kind: "deactivate", user: u });
      return;
    }
    setDlgBusy(true);
    try {
      await api(`/api/users/${u.id}/${active ? "reactivate" : "deactivate"}`, { method: "POST" });
      setDlg(null);
      await load();
      await refreshUser?.();
      showToast(t("shop.saved"), "success");
    } catch (err) {
      if (confirmed) setDlgError(err.message || t("errors.generic"));
      showToast(err.message || t("errors.generic"), "error");
    } finally {
      setDlgBusy(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: 12 }}>
        <h1 style={{ margin: 0 }}>{t("users.title")}</h1>
        <span style={{ color: "var(--muted)", fontSize: 14 }}>
          {t("users.limit", { count: activeCount, max: maxUsers })}
        </span>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 14, marginInlineStart: "auto", minHeight: 44 }}>
          <input
            type="checkbox"
            data-testid="users-show-removed"
            checked={showRemoved}
            onChange={(e) => {
              setShowRemoved(e.target.checked);
              load(e.target.checked).catch(() => {});
            }}
          />
          {t("ux.users.showRemoved", { n: String(removedCount) })}
        </label>
      </div>

      <form className="card" onSubmit={create} style={{ display: "grid", gap: 10 }}>
        <strong>{t("users.newUser")}</strong>
        {atLimit ? (
          <p style={{ margin: 0, fontSize: 13, color: "var(--danger)" }}>
            {t("users.limitReached", { max: maxUsers })}
          </p>
        ) : null}
        {formError ? (
          <div style={{ color: "var(--danger)", fontSize: 13 }}>{formError}</div>
        ) : null}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
          <input
            placeholder={t("products.name")}
            aria-label={t("products.name")}
            required
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            disabled={atLimit || busy}
            style={inp}
          />
          <input
            placeholder={t("login.email")}
            aria-label={t("login.email")}
            type="email"
            required
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            disabled={atLimit || busy}
            style={inp}
          />
          <input
            placeholder={t("login.password")}
            aria-label={t("login.password")}
            type="password"
            required
            minLength={6}
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            disabled={atLimit || busy}
            style={inp}
          />
          <select
            value={form.role}
            onChange={(e) => setForm({ ...form, role: e.target.value })}
            disabled={atLimit || busy}
            style={inp}
          >
            {ROLE_OPTIONS.filter((r) => r !== "ADMIN").map((r) => (
              <option key={r} value={r}>{t(`role.${r}`)}</option>
            ))}
          </select>
          <select
            value={form.branchId}
            onChange={(e) => setForm({ ...form, branchId: e.target.value })}
            required={roleNeedsBranch(form.role)}
            disabled={atLimit || busy}
            style={inp}
          >
            <option value="">{roleNeedsBranch(form.role) ? t("users.pickBranch") : t("users.allLocations")}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {branchDisplayName(b, locale)}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          className="btn-touch"
          disabled={atLimit || busy}
          style={{ background: "var(--accent)", color: "#fff", maxWidth: 200 }}
        >
          {t("common.add")}
        </button>
      </form>

      <div className="card" style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
          <thead>
            <tr style={{ color: "var(--muted)", textAlign: "start" }}>
              <th style={th}>{t("products.name")}</th>
              <th style={th}>{t("login.email")}</th>
              <th style={th}>{t("users.colRole")}</th>
              <th style={th}>{t("products.branch")}</th>
              <th style={th} />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const locked = Boolean(u.isOrgOwner);
              if (u.removedAt) {
                return (
                  <tr key={u.id} data-testid="user-row-removed" style={{ borderTop: "1px solid var(--border)", opacity: 0.6 }}>
                    <td style={td}>
                      <div style={{ fontWeight: 500 }}>{displayName(u)}</div>
                      <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
                        {t("ux.users.removedOn", { date: formatDate(u.removedAt, locale) })}
                      </div>
                    </td>
                    <td style={td}>{u.removedEmail || "—"}</td>
                    <td style={td}>{t(`role.${u.role}`)}</td>
                    <td style={td}>{u.branch ? branchDisplayName(u.branch, locale) : "—"}</td>
                    <td style={td} />
                  </tr>
                );
              }
              const isSelf = me?.id === u.id;
              return (
                <tr key={u.id} style={{ borderTop: "1px solid var(--border)" }}>
                  <td style={td}>
                    <div style={{ fontWeight: locked ? 700 : 500, opacity: u.active === false ? 0.55 : 1 }}>{displayName(u)}</div>
                    {u.active === false ? (
                      <div style={{ fontSize: 12, color: "var(--danger)", marginTop: 2 }}>{t("users.inactive")}</div>
                    ) : null}
                    {locked ? (
                      <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
                        {t("users.orgOwnerBadge")}
                      </div>
                    ) : null}
                  </td>
                  <td style={td}>{u.email}</td>
                  <td style={td}>
                    {locked ? (
                      <span style={lockedPill}>{t(`role.${u.role}`)}</span>
                    ) : (
                      <select
                        value={u.role}
                        onChange={(e) => updateRole(u, e.target.value)}
                        style={{ ...inp, minWidth: 140 }}
                      >
                        {roleOptionsFor(u.role).map((r) => (
                          <option key={r} value={r}>{t(`role.${r}`)}</option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td style={td}>
                    {locked ? (
                      <span style={{ color: "var(--muted)" }}>
                        {u.branch
                          ? branchDisplayName(u.branch, locale)
                          : t("users.noBranch")}
                      </span>
                    ) : (
                      <select
                        value={u.branchId || ""}
                        onChange={(e) => updateBranch(u, e.target.value)}
                        style={{ ...inp, minWidth: 160 }}
                      >
                        <option value="">
                          {u.role === "ADMIN" ? t("users.noBranch") : roleNeedsBranch(u.role) ? t("users.pickBranch") : t("users.allLocations")}
                        </option>
                        {branches.map((b) => (
                          <option key={b.id} value={b.id}>
                            {branchDisplayName(b, locale)}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td style={{ ...td, display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {!locked ? (
                      <button type="button" className="btn-touch" style={{ background: "var(--surface2)" }} onClick={() => setPassword(u)}>
                        {t("users.setPassword")}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn-touch"
                      disabled={locked}
                      title={locked ? t("users.ownerLockedHint") : undefined}
                      style={{
                        background: locked ? "var(--surface2)" : u.active === false ? "var(--accent)" : "var(--danger)",
                        color: locked ? "var(--muted)" : "#fff",
                        opacity: locked ? 0.65 : 1,
                        cursor: locked ? "not-allowed" : "pointer",
                      }}
                      onClick={() => setActive(u, u.active === false)}
                    >
                      {u.active === false ? t("users.reactivate") : t("users.deactivate")}
                    </button>
                    {!locked && !isSelf ? (
                      <button
                        type="button"
                        className="btn-touch"
                        data-testid="user-delete"
                        style={{ background: "var(--surface2)", color: "var(--danger)", border: "1px solid var(--danger)" }}
                        onClick={() => askDelete(u)}
                      >
                        {t("common.delete")}
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <UxDialog
        open={dlg?.kind === "delete"}
        testId="user-delete-dialog"
        title={dlg?.kind === "delete" ? t("ux.users.deleteTitle", { name: displayName(dlg.user) }) : ""}
        cancelLabel={t("common.cancel")}
        confirmLabel={dlg?.check?.mode === "remove" ? t("ux.users.removeConfirm") : t("ux.users.deleteConfirm")}
        danger
        busy={dlgBusy}
        error={dlgError}
        confirmDisabled={
          !dlg?.check || Boolean(dlg.check.guard) || dlg.check.blockers?.length > 0 ||
          ![dlg?.user?.name, dlg?.user?.nameEn].filter(Boolean).map((n) => String(n).trim().toLowerCase()).includes(String(dlg?.typed || "").trim().toLowerCase())
        }
        onCancel={closeDlg}
        onConfirm={confirmDelete}
      >
        {dlg?.kind === "delete" ? (
          !dlg.check ? (
            <p className="ux-note">{dlgError ? "" : t("common.loading")}</p>
          ) : (
            <>
              {dlg.check.guard ? (
                <p className="ux-warn" data-testid="user-delete-guard">{locale === "en" ? dlg.check.guard.errorEn : dlg.check.guard.errorAr}</p>
              ) : dlg.check.mode === "delete" ? (
                <p data-testid="user-delete-mode" data-mode="delete">{t("ux.users.modeDelete", { name: displayName(dlg.user) })}</p>
              ) : (
                <>
                  <p data-testid="user-delete-mode" data-mode="remove">{t("ux.users.modeRemove", { name: displayName(dlg.user), n: String(dlg.check.history.total) })}</p>
                  <ul data-testid="user-delete-history">
                    {dlg.check.history.items.slice(0, 8).map((i) => (
                      <li key={i.table}>{locale === "en" ? i.labelEn : i.labelAr}: {i.count}</li>
                    ))}
                  </ul>
                  <p className="ux-note">{t("ux.users.removeExplain")}</p>
                </>
              )}
              {dlg.check.blockers?.length ? (
                <div className="ux-warn" data-testid="user-delete-blockers">
                  <p>{t("ux.users.blocked")}</p>
                  <ul>
                    {dlg.check.blockers.map((b) => <li key={b.code}>{locale === "en" ? b.en : b.ar}</li>)}
                  </ul>
                </div>
              ) : null}
              {!dlg.check.guard && !dlg.check.blockers?.length ? (
                <label className="ux-field">
                  <span>{t("ux.users.typeName", { name: displayName(dlg.user) })}</span>
                  <input
                    data-testid="user-delete-typed"
                    value={dlg.typed}
                    autoComplete="off"
                    onChange={(e) => setDlg((d) => ({ ...d, typed: e.target.value }))}
                  />
                </label>
              ) : null}
            </>
          )
        ) : null}
      </UxDialog>

      <UxDialog
        open={dlg?.kind === "deactivate"}
        testId="user-deactivate-dialog"
        title={dlg?.kind === "deactivate" ? t("ux.users.deactivateTitle", { name: displayName(dlg.user) }) : ""}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("users.deactivate")}
        danger
        busy={dlgBusy}
        error={dlgError}
        onCancel={closeDlg}
        onConfirm={() => setActive(dlg.user, false, true)}
      >
        <p>{t("users.confirmDeactivate")}</p>
      </UxDialog>

      <UxDialog
        open={dlg?.kind === "password"}
        testId="user-password-dialog"
        title={dlg?.kind === "password" ? t("users.setPassword") : ""}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("common.save")}
        busy={dlgBusy}
        error={dlgError}
        onCancel={closeDlg}
        onConfirm={confirmPassword}
      >
        {dlg?.kind === "password" ? (
          <label className="ux-field">
            <span>{t("users.passwordPrompt", { name: displayName(dlg.user) })}</span>
            <input
              type="password"
              data-testid="user-password-input"
              autoComplete="new-password"
              value={dlg.password}
              onChange={(e) => setDlg((d) => ({ ...d, password: e.target.value }))}
            />
          </label>
        ) : null}
      </UxDialog>
      {popup.element}
    </div>
  );
}

const lockedPill = {
  display: "inline-flex",
  alignItems: "center",
  padding: "6px 10px",
  borderRadius: 10,
  background: "color-mix(in srgb, var(--accent) 12%, var(--surface2))",
  color: "var(--text)",
  fontWeight: 600,
  fontSize: 13,
};

const inp = {
  width: "100%",
  boxSizing: "border-box",
  minWidth: 0,
  padding: 10,
  borderRadius: 12,
  border: "1px solid var(--border)",
  background: "var(--bg)",
  color: "var(--text)",
};
const th = { padding: 10 };
const td = { padding: 10 };
