import React, { useEffect, useState } from "react";
import { api, editErrorMessage, isStaleEdit } from "../api/client.js";
import { useI18n } from "../context/LanguageContext.jsx";
import UxDialog from "./UxDialog.jsx";

/**
 * fix-inv: manage the "Sold by" units (add, edit in place, turn off, delete) without leaving the
 * product form. A unit some products use can't be deleted (the server answers 409 IN_USE with the
 * count) and the row offers "Deactivate instead", like the catalogue setup screen.
 * The kind (pieces / weight) decides how stock is counted and is locked while products use the unit.
 */
export function unitName(unit, locale) {
  if (!unit) return "";
  return locale === "en" ? unit.nameEn || unit.name : unit.name || unit.nameEn;
}

const EMPTY = { name: "", nameEn: "", kind: "PIECE" };

export default function SaleUnitsDialog({ open, onClose, onChanged, canCreate = true, canEdit = true, canDelete = true }) {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState([]);
  const [add, setAdd] = useState(EMPTY);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // One row edited at a time: { id, version, draft, error }
  const [edit, setEdit] = useState(null);
  // Delete asked on one row: { id, refused: message | null }
  const [del, setDel] = useState(null);

  const load = async () => {
    const list = await api("/api/sale-units");
    setRows(Array.isArray(list) ? list : []);
    return list;
  };
  const changed = async (text) => {
    const list = await load();
    setMsg(text || "");
    onChanged?.(list);
  };
  useEffect(() => {
    if (!open) return;
    setMsg("");
    setErr("");
    setEdit(null);
    setDel(null);
    setAdd(EMPTY);
    load().catch((e) => setErr(editErrorMessage(e, t)));
  }, [open]);

  const fail = (e) => {
    setErr(editErrorMessage(e, t));
    if (isStaleEdit(e)) {
      setEdit(null);
      load().catch(() => {});
    }
  };

  const run = async (fn) => {
    if (busy) return;
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const addUnit = () => run(async () => {
    if (!add.name.trim() || !add.nameEn.trim()) {
      setErr(t("inv.units.bothNames"));
      return;
    }
    await api("/api/sale-units", { method: "POST", body: { name: add.name.trim(), nameEn: add.nameEn.trim(), kind: add.kind } });
    setAdd(EMPTY);
    await changed(t("inv.units.added"));
  });

  const saveEdit = () => run(async () => {
    const d = edit.draft;
    if (!d.name.trim() || !d.nameEn.trim()) {
      setEdit((x) => ({ ...x, error: t("inv.units.bothNames") }));
      return;
    }
    try {
      await api(`/api/sale-units/${edit.id}`, { method: "PATCH", body: { name: d.name.trim(), nameEn: d.nameEn.trim(), kind: d.kind, version: edit.version } });
    } catch (e) {
      if (isStaleEdit(e)) throw e;
      setEdit((x) => (x ? { ...x, error: editErrorMessage(e, t) } : x));
      return;
    }
    setEdit(null);
    await changed(t("shop.saved"));
  });

  const toggle = (row) => run(async () => {
    await api(`/api/sale-units/${row.id}`, { method: "PATCH", body: { isActive: row.isActive === false, version: row.version } });
    setDel(null);
    await changed(t("shop.saved"));
  });

  const remove = (row) => run(async () => {
    try {
      await api(`/api/sale-units/${row.id}`, { method: "DELETE" });
    } catch (e) {
      if (e?.code === "IN_USE") {
        setDel({ id: row.id, refused: e.message });
        return;
      }
      throw e;
    }
    setDel(null);
    await changed(t("ux.setup.deleted", { name: unitName(row, locale) }));
  });

  /** Enter in a row field saves that row (never closes the dialog); Escape cancels the edit. */
  const keys = (action) => (e) => {
    if (e.key === "Enter" && e.target.tagName !== "BUTTON") {
      e.preventDefault();
      e.stopPropagation();
      action();
    } else if (e.key === "Escape" && edit) {
      e.preventDefault();
      e.stopPropagation();
      setEdit(null);
    }
  };

  const kindLabel = (kind) => (kind === "WEIGHT" ? t("inv.units.kindWeight") : t("inv.units.kindPiece"));
  const kindSelect = (value, onChange, props = {}) => (
    <select value={value} onChange={(e) => onChange(e.target.value)} {...props}>
      <option value="PIECE">{t("inv.units.kindPiece")}</option>
      <option value="WEIGHT">{t("inv.units.kindWeight")}</option>
    </select>
  );

  return (
    <UxDialog
      open={open}
      testId="units-dialog"
      title={t("inv.units.title")}
      cancelLabel={t("inv.units.close")}
      onCancel={() => { if (!busy) onClose?.(); }}
      error={err}
    >
      <p className="ux-note" style={{ marginTop: 0 }}>{t("inv.units.intro")}</p>
      {msg ? <div role="status" className="ux-note" data-testid="units-msg">{msg}</div> : null}
      {canCreate ? (
        <div className="ux-row-edit" data-testid="units-add" onKeyDown={keys(addUnit)}>
          <label className="ux-field">
            <span>{t("products.nameArField")}</span>
            <input dir="rtl" value={add.name} maxLength={40} onChange={(e) => setAdd({ ...add, name: e.target.value })} data-testid="units-add-name" disabled={busy} />
          </label>
          <label className="ux-field">
            <span>{t("products.nameEnField")}</span>
            <input dir="ltr" value={add.nameEn} maxLength={40} onChange={(e) => setAdd({ ...add, nameEn: e.target.value })} data-testid="units-add-nameEn" disabled={busy} />
          </label>
          <label className="ux-field">
            <span>{t("inv.units.kind")}</span>
            {kindSelect(add.kind, (kind) => setAdd({ ...add, kind }), { "data-testid": "units-add-kind", disabled: busy })}
          </label>
          <div className="ux-row-edit__actions">
            <button type="button" className="btn-touch ux-btn ux-btn--primary" onClick={addUnit} disabled={busy} data-testid="units-add-btn">{t("common.add")}</button>
          </div>
        </div>
      ) : null}
      <div style={{ display: "grid", marginTop: 8 }} data-testid="units-list">
        {rows.map((row) => {
          const active = row.isActive !== false;
          const used = row.productCount || 0;
          if (edit?.id === row.id) {
            return (
              <div key={row.id} data-testid="unit-row" data-id={row.id} style={{ padding: "6px 0", borderTop: "1px solid var(--border)" }}>
                <div className="ux-row-edit" data-testid="unit-editor" onKeyDown={keys(saveEdit)}>
                  <label className="ux-field">
                    <span>{t("products.nameArField")}</span>
                    <input dir="rtl" maxLength={40} value={edit.draft.name} onChange={(e) => setEdit({ ...edit, error: "", draft: { ...edit.draft, name: e.target.value } })} data-testid="unit-edit-name" disabled={busy} />
                  </label>
                  <label className="ux-field">
                    <span>{t("products.nameEnField")}</span>
                    <input dir="ltr" maxLength={40} value={edit.draft.nameEn} onChange={(e) => setEdit({ ...edit, error: "", draft: { ...edit.draft, nameEn: e.target.value } })} data-testid="unit-edit-nameEn" disabled={busy} />
                  </label>
                  <label className="ux-field">
                    <span>{t("inv.units.kind")}</span>
                    {kindSelect(edit.draft.kind, (kind) => setEdit({ ...edit, error: "", draft: { ...edit.draft, kind } }), { "data-testid": "unit-edit-kind", disabled: busy || used > 0 })}
                    {used > 0 ? <span className="ux-note">{t("inv.units.kindLocked")}</span> : null}
                  </label>
                  {edit.error ? <div role="alert" className="ux-row-edit__error" data-testid="unit-edit-error">{edit.error}</div> : null}
                  <div className="ux-row-edit__actions">
                    <button type="button" className="btn-touch ux-btn ux-btn--primary" onClick={saveEdit} disabled={busy} data-testid="unit-edit-save">{t("common.save")}</button>
                    <button type="button" className="btn-touch ux-btn" onClick={() => setEdit(null)} disabled={busy} data-testid="unit-edit-cancel">{t("common.cancel")}</button>
                  </div>
                </div>
              </div>
            );
          }
          return (
            <div key={row.id} data-testid="unit-row" data-id={row.id}>
              <div className={`ux-row${active ? "" : " ux-row--off"}`}>
                <span className="ux-row__text">
                  <strong>{unitName(row, locale)}</strong>
                  <span className="ux-note"> · {locale === "en" ? row.name : row.nameEn} · {kindLabel(row.kind)} · {t("inv.units.usedBy", { n: used })}{active ? "" : ` · ${t("shop.inactive")}`}</span>
                </span>
                <span className="ux-row__actions">
                  {canEdit ? (
                    <>
                      <button type="button" className="btn-touch ux-btn" onClick={() => { setDel(null); setErr(""); setEdit({ id: row.id, version: row.version, draft: { name: row.name, nameEn: row.nameEn, kind: row.kind }, error: "" }); }} disabled={busy} data-testid="unit-edit">{t("shop.edit")}</button>
                      <button type="button" className="btn-touch ux-btn" onClick={() => toggle(row)} disabled={busy} data-testid="unit-toggle">{active ? t("shop.deactivate") : t("shop.activate")}</button>
                    </>
                  ) : null}
                  {canDelete ? (
                    <button type="button" className="btn-touch ux-btn" style={{ color: "var(--danger)" }} onClick={() => { setErr(""); setDel({ id: row.id, refused: null }); }} disabled={busy} data-testid="unit-delete">{t("common.delete")}</button>
                  ) : null}
                </span>
              </div>
              {del?.id === row.id ? (
                <div className="ux-row-edit" data-testid="unit-delete-confirm" style={{ marginBottom: 6 }}>
                  {del.refused ? (
                    <>
                      <p className="ux-warn" style={{ gridColumn: "1 / -1", margin: 0 }} data-testid="unit-delete-refused">{del.refused}</p>
                      <div className="ux-row-edit__actions">
                        {active && canEdit ? (
                          <button type="button" className="btn-touch ux-btn ux-btn--primary" onClick={() => toggle(row)} disabled={busy} data-testid="unit-deactivate-instead">{t("ux.setup.deactivateInstead")}</button>
                        ) : (
                          <span className="ux-note">{t("ux.setup.alreadyInactive")}</span>
                        )}
                        <button type="button" className="btn-touch ux-btn" onClick={() => setDel(null)} disabled={busy}>{t("common.cancel")}</button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p style={{ gridColumn: "1 / -1", margin: 0 }}>{t("inv.units.deleteAsk", { name: unitName(row, locale) })}</p>
                      <div className="ux-row-edit__actions">
                        <button type="button" className="btn-touch ux-btn ux-btn--danger" onClick={() => remove(row)} disabled={busy} data-testid="unit-delete-yes">{t("common.delete")}</button>
                        <button type="button" className="btn-touch ux-btn" onClick={() => setDel(null)} disabled={busy} data-testid="unit-delete-no">{t("common.cancel")}</button>
                      </div>
                    </>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </UxDialog>
  );
}
