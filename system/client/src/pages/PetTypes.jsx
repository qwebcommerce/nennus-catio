import React, { useEffect, useState } from "react";
import { api, editErrorMessage, isStaleEdit } from "../api/client.js";
import { useI18n } from "../context/LanguageContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import UxDialog from "../components/UxDialog.jsx";

const inp = { width: "100%", boxSizing: "border-box", minWidth: 0 };
const fld = { display: "flex", flexDirection: "column", gap: 4, minWidth: 0 };
const grid = { display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", alignItems: "end" };

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutes = (v) => (TIME_RE.test(v) ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3)) : null);

/**
 * fix-ux: client checks for the inline editors (the server checks the same and has the last word).
 * Each returns an error key or "".
 */
const VALIDATE = {
  pet: (d) => (!d.name.trim() || !d.nameEn.trim() ? "ux.setup.bothNames" : ""),
  area: (d) => {
    if (!d.name.trim()) return "ux.setup.areaName";
    if (!/^\d+(\.\d{1,2})?$/.test(String(d.fee).trim()) || Number(d.fee) > 100000) return "ux.setup.feeInvalid";
    return "";
  },
  window: (d) => {
    if (!d.label.trim()) return "ux.setup.windowLabel";
    const a = minutes(d.startTime);
    const b = minutes(d.endTime);
    if (a == null || b == null) return "ux.setup.timeInvalid";
    if (b <= a) return "ux.setup.endAfterStart";
    const seats = Number(d.seats);
    if (!Number.isInteger(seats) || seats < 1 || seats > 1000) return "ux.setup.seatsInvalid";
    return "";
  },
};

const PATHS = { pet: "/api/pet-types", area: "/api/delivery-setup/areas", window: "/api/delivery-setup/windows" };

/** Fields the editor starts with, from the row. */
function draftOf(kind, row) {
  if (kind === "pet") return { name: row.name || "", nameEn: row.nameEn || "" };
  if (kind === "area") return { name: row.name || "", nameEn: row.nameEn || "", city: row.city || "", zone: row.zone || "", fee: Number(row.fee || 0).toFixed(2) };
  return { label: row.label || "", labelEn: row.labelEn || "", startTime: row.startTime || "", endTime: row.endTime || "", seats: String(row.seats ?? ""), weekday: row.weekday == null ? "" : String(row.weekday) };
}

/** What the PATCH sends. */
function bodyOf(kind, d) {
  if (kind === "pet") return { name: d.name.trim(), nameEn: d.nameEn.trim() };
  if (kind === "area") return { name: d.name.trim(), nameEn: d.nameEn.trim(), city: d.city.trim(), zone: d.zone.trim(), fee: Number(d.fee) };
  return { label: d.label.trim(), labelEn: d.labelEn.trim(), startTime: d.startTime, endTime: d.endTime, seats: Number(d.seats), weekday: d.weekday === "" ? null : Number(d.weekday) };
}

export default function PetTypes() {
  const { t, locale } = useI18n();
  const { showToast } = useToast();
  const [rows, setRows] = useState([]);
  const [form, setForm] = useState({ name: "", nameEn: "" });
  const [areas, setAreas] = useState([]);
  const [windows, setWindows] = useState([]);
  const emptyArea = { name: "", nameEn: "", city: "", zone: "", fee: "0" };
  const emptyWindow = { label: "", labelEn: "", startTime: "10:00", endTime: "13:00", seats: "4", weekday: "" };
  const [area, setArea] = useState(emptyArea);
  const [windowForm, setWindowForm] = useState(emptyWindow);
  const days = locale === "en"
    ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    : ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
  const [msg, setMsg] = useState("");
  // fix-ux: one row is edited at a time, in place: { kind, id, version, draft, error, busy }.
  const [edit, setEdit] = useState(null);
  // fix-ux: delete dialog: { kind, row, refused: { message, usage } | null }.
  const [del, setDel] = useState(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delError, setDelError] = useState("");

  const load = async () => {
    const [petRows, areaRows, windowRows] = await Promise.all([
      api("/api/pet-types"),
      api("/api/delivery-setup/areas"),
      api("/api/delivery-setup/windows"),
    ]);
    setRows(petRows);
    setAreas(areaRows);
    setWindows(windowRows);
  };
  // NFR-13: every edit sends the version it was loaded at; a stale copy is reloaded.
  const fail = (e) => {
    const text = editErrorMessage(e, t);
    setMsg(text);
    showToast(text, "error");
    if (isStaleEdit(e)) load().catch(() => {});
  };
  // fix-ops: success is the app's toast (as in Settings); failures stay at the top as an alert too.
  const done = (text = t("shop.saved")) => { setMsg(""); showToast(text, "success"); return load(); };
  useEffect(() => { load().catch((e) => setMsg(e.message)); }, []);

  const label = (kind, row) => {
    if (kind === "window") return locale === "en" ? row.labelEn || row.label : row.label;
    return locale === "en" ? row.nameEn || row.name : row.name;
  };

  const toggle = (kind, row) =>
    api(`${PATHS[kind]}/${row.id}`, { method: "PATCH", body: { isActive: row.isActive === false, version: row.version } })
      .then(() => done(t(row.isActive === false ? "ops.setup.activated" : "ops.setup.deactivated", { name: label(kind, row) })))
      .catch(fail);

  const startEdit = (kind, row) => { setMsg(""); setEdit({ kind, id: row.id, version: row.version, draft: draftOf(kind, row), error: "", busy: false }); };
  const cancelEdit = () => setEdit(null);
  const saveEdit = async () => {
    if (!edit || edit.busy) return;
    const bad = VALIDATE[edit.kind](edit.draft);
    if (bad) {
      setEdit((e) => ({ ...e, error: t(bad) }));
      return;
    }
    setEdit((e) => ({ ...e, busy: true, error: "" }));
    try {
      await api(`${PATHS[edit.kind]}/${edit.id}`, { method: "PATCH", body: { ...bodyOf(edit.kind, edit.draft), version: edit.version } });
      setEdit(null);
      await done(t("ops.setup.saved", { name: label(edit.kind, { ...edit.draft }) || "" }));
    } catch (e) {
      if (isStaleEdit(e)) {
        // Someone else changed it: show the notice, close the editor and load the latest values.
        setEdit(null);
        fail(e);
      } else {
        setEdit((x) => (x ? { ...x, busy: false, error: editErrorMessage(e, t) } : x));
      }
    }
  };
  const setDraft = (patch) => setEdit((e) => ({ ...e, draft: { ...e.draft, ...patch }, error: "" }));
  /** Enter saves, Escape cancels; the keys never reach the "Add" form around the list. */
  const editKeys = (e) => {
    if (e.key === "Enter" && e.target.tagName !== "BUTTON") {
      e.preventDefault();
      e.stopPropagation();
      saveEdit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelEdit();
    }
  };

  const askDelete = (kind, row) => { setDelError(""); setDel({ kind, row, refused: null }); };
  const confirmDelete = async () => {
    const { kind, row, refused } = del;
    setDelBusy(true);
    setDelError("");
    try {
      if (refused) {
        // "Deactivate instead"
        await api(`${PATHS[kind]}/${row.id}`, { method: "PATCH", body: { isActive: false, version: row.version } });
        setDel(null);
        await done(t("ops.setup.deactivated", { name: label(kind, row) }));
      } else {
        await api(`${PATHS[kind]}/${row.id}`, { method: "DELETE" });
        setDel(null);
        if (edit?.id === row.id) setEdit(null);
        await done(t("ux.setup.deleted", { name: label(kind, row) }));
      }
    } catch (e) {
      if (e?.code === "IN_USE") setDel((d) => ({ ...d, refused: { message: e.message, usage: e.data?.usage || null } }));
      else if (isStaleEdit(e)) {
        setDel(null);
        fail(e);
      } else setDelError(editErrorMessage(e, t));
    } finally {
      setDelBusy(false);
    }
  };

  const field = (kind, key, text, props = {}) => (
    <label className="ux-field">
      <span>{text}</span>
      <input
        data-testid={`${kind}-edit-${key}`}
        value={edit.draft[key]}
        onChange={(e) => setDraft({ [key]: e.target.value })}
        disabled={edit.busy}
        {...props}
      />
    </label>
  );

  const editor = (kind) => (
    <div className="ux-row-edit" data-testid={`${kind}-editor`} onKeyDown={editKeys}>
      {kind === "pet" ? (
        <>
          {field(kind, "name", t("products.nameArField"), { dir: "rtl" })}
          {field(kind, "nameEn", t("products.nameEnField"), { dir: "ltr" })}
        </>
      ) : kind === "area" ? (
        <>
          {field(kind, "name", t("products.nameArField"), { dir: "rtl" })}
          {field(kind, "nameEn", t("products.nameEnField"), { dir: "ltr" })}
          {field(kind, "city", t("shop.city"))}
          {field(kind, "zone", t("dsp.zone"), { maxLength: 80 })}
          {field(kind, "fee", `${t("shop.fee")} (${t("common.currency")})`, { type: "number", min: "0", step: "0.01", inputMode: "decimal", dir: "ltr" })}
        </>
      ) : (
        <>
          {field(kind, "label", t("products.nameArField"), { dir: "rtl" })}
          {field(kind, "labelEn", t("products.nameEnField"), { dir: "ltr" })}
          {field(kind, "startTime", t("setup.startTime"), { type: "time", dir: "ltr" })}
          {field(kind, "endTime", t("setup.endTime"), { type: "time", dir: "ltr" })}
          {field(kind, "seats", t("setup.seats"), { type: "number", min: "1", max: "1000", step: "1", inputMode: "numeric", dir: "ltr" })}
          <label className="ux-field">
            <span>{t("setup.weekday")}</span>
            <select data-testid={`${kind}-edit-weekday`} value={edit.draft.weekday} onChange={(e) => setDraft({ weekday: e.target.value })} disabled={edit.busy}>
              <option value="">{t("shop.anyDay")}</option>
              {days.map((day, index) => <option key={day} value={index}>{day}</option>)}
            </select>
          </label>
        </>
      )}
      {edit.error ? <div role="alert" className="ux-row-edit__error" data-testid={`${kind}-edit-error`}>{edit.error}</div> : null}
      <div className="ux-row-edit__actions">
        <button type="button" className="btn-touch ux-btn ux-btn--primary" data-testid={`${kind}-edit-save`} onClick={saveEdit} disabled={edit.busy}>
          {edit.busy ? t("pos.processing") : t("common.save")}
        </button>
        <button type="button" className="btn-touch ux-btn" data-testid={`${kind}-edit-cancel`} onClick={cancelEdit} disabled={edit.busy}>
          {t("common.cancel")}
        </button>
        <span className="ux-note" style={{ alignSelf: "center" }}>{t("ux.setup.keysHint")}</span>
      </div>
    </div>
  );

  const rowView = (kind, row, text) => {
    const active = row.isActive !== false;
    if (edit?.kind === kind && edit.id === row.id) return <div key={row.id} data-testid={`${kind}-row`} data-id={row.id}>{editor(kind)}</div>;
    return (
      <div key={row.id} className={`ux-row${active ? "" : " ux-row--off"}`} data-testid={`${kind}-row`} data-id={row.id}>
        <span className="ux-row__text">{text}{active ? "" : ` · ${t("shop.inactive")}`}</span>
        <span className="ux-row__actions">
          <button type="button" className="btn-touch ux-btn" data-testid={`${kind}-edit`} onClick={() => startEdit(kind, row)}>{t("shop.edit")}</button>
          <button type="button" className="btn-touch ux-btn" data-testid={`${kind}-toggle`} onClick={() => toggle(kind, row)}>{active ? t("shop.deactivate") : t("shop.activate")}</button>
          <button type="button" className="btn-touch ux-btn" style={{ color: "var(--danger)" }} data-testid={`${kind}-delete`} onClick={() => askDelete(kind, row)}>{t("common.delete")}</button>
        </span>
      </div>
    );
  };

  const delTitle = del ? t(`ux.setup.deleteTitle.${del.kind}`, { name: label(del.kind, del.row) }) : "";
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <h1>{t("shop.catalogueSetup")}</h1>
      {msg ? <div role="alert" className="vr-alert" data-testid="setup-msg">{msg}</div> : null}
      <form className="card" style={{ display: "grid", gap: 8 }} onSubmit={(e) => { e.preventDefault(); setMsg(""); api("/api/pet-types", { method: "POST", body: form }).then(() => { setForm({ name: "", nameEn: "" }); return done(t("ops.setup.added", { name: locale === "en" ? form.nameEn || form.name : form.name || form.nameEn })); }).catch(fail); }}>
        <strong>{t("products.petTypes")}</strong>
        <div style={grid}>
          <input style={inp} dir="rtl" required aria-label={t("products.nameArField")} placeholder={t("products.nameArField")} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input style={inp} dir="ltr" required aria-label={t("products.nameEnField")} placeholder={t("products.nameEnField")} value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} />
          <button className="btn-touch" type="submit">{t("common.add")}</button>
        </div>
        {rows.map((row) => rowView("pet", row, `${row.name} · ${row.nameEn || ""}`))}
      </form>
      <form className="card" style={{ display: "grid", gap: 8 }} onSubmit={(e) => { e.preventDefault(); setMsg(""); api("/api/delivery-setup/areas", { method: "POST", body: { ...area, fee: Number(area.fee) } }).then(() => { setArea(emptyArea); return done(t("ops.setup.added", { name: locale === "en" ? area.nameEn || area.name : area.name || area.nameEn })); }).catch(fail); }}>
        <strong>{t("shop.area")}</strong>
        <div style={grid}>
          <label style={fld}><span>{t("products.nameArField")}</span><input style={inp} dir="rtl" required value={area.name} onChange={(e) => setArea({ ...area, name: e.target.value })} /></label>
          <label style={fld}><span>{t("products.nameEnField")}</span><input style={inp} dir="ltr" value={area.nameEn} onChange={(e) => setArea({ ...area, nameEn: e.target.value })} /></label>
          <label style={fld}><span>{t("shop.city")}</span><input style={inp} value={area.city} onChange={(e) => setArea({ ...area, city: e.target.value })} /></label>
          {/* fix-rb: dispatch zone (groups orders on the assignment screen) */}
          <label style={fld}><span>{t("dsp.zone")}</span><input style={inp} value={area.zone} onChange={(e) => setArea({ ...area, zone: e.target.value })} data-testid="area-zone" /></label>
          <label style={fld}><span>{t("shop.fee")} ({t("common.currency")})</span><input style={inp} type="number" min="0" step="0.01" value={area.fee} onChange={(e) => setArea({ ...area, fee: e.target.value })} /></label>
          <button className="btn-touch" type="submit">{t("common.add")}</button>
        </div>
        {areas.map((row) => rowView("area", row, `${row.city ? `${row.city} · ` : ""}${label("area", row)} · ${Number(row.fee).toFixed(2)}${row.zone ? ` · ${t("dsp.zone")}: ${row.zone}` : ""}`))}
      </form>
      <form className="card" style={{ display: "grid", gap: 8 }} onSubmit={(e) => { e.preventDefault(); setMsg(""); api("/api/delivery-setup/windows", { method: "POST", body: { ...windowForm, seats: Number(windowForm.seats), weekday: windowForm.weekday === "" ? null : Number(windowForm.weekday) } }).then(() => { setWindowForm(emptyWindow); return done(t("ops.setup.added", { name: locale === "en" ? windowForm.labelEn || windowForm.label : windowForm.label || windowForm.labelEn })); }).catch(fail); }}>
        <strong>{t("shop.window")}</strong>
        <div style={grid}>
          <label style={fld}><span>{t("products.nameArField")}</span><input style={inp} dir="rtl" required value={windowForm.label} onChange={(e) => setWindowForm({ ...windowForm, label: e.target.value })} /></label>
          <label style={fld}><span>{t("products.nameEnField")}</span><input style={inp} dir="ltr" value={windowForm.labelEn} onChange={(e) => setWindowForm({ ...windowForm, labelEn: e.target.value })} /></label>
          <label style={fld}><span>{t("setup.startTime")}</span><input style={inp} type="time" required value={windowForm.startTime} onChange={(e) => setWindowForm({ ...windowForm, startTime: e.target.value })} /></label>
          <label style={fld}><span>{t("setup.endTime")}</span><input style={inp} type="time" required value={windowForm.endTime} onChange={(e) => setWindowForm({ ...windowForm, endTime: e.target.value })} /></label>
          <label style={fld}><span>{t("setup.seats")}</span><input style={inp} type="number" min="1" value={windowForm.seats} onChange={(e) => setWindowForm({ ...windowForm, seats: e.target.value })} /></label>
          <label style={fld}><span>{t("setup.weekday")}</span>
            <select style={inp} value={windowForm.weekday} onChange={(e) => setWindowForm({ ...windowForm, weekday: e.target.value })}>
              <option value="">{t("shop.anyDay")}</option>
              {days.map((day, index) => <option key={day} value={index}>{day}</option>)}
            </select>
          </label>
          <button className="btn-touch" type="submit">{t("common.add")}</button>
        </div>
        {windows.map((row) => rowView("window", row, `${label("window", row)} · ${row.weekday == null ? t("shop.anyDay") : days[row.weekday]} · ${row.startTime}-${row.endTime} · ${row.seats}`))}
      </form>

      <UxDialog
        open={Boolean(del)}
        testId="setup-delete-dialog"
        title={delTitle}
        cancelLabel={t("common.cancel")}
        confirmLabel={del?.refused ? t("ux.setup.deactivateInstead") : t("common.delete")}
        danger={!del?.refused}
        confirmDisabled={Boolean(del?.refused) && del?.row?.isActive === false}
        busy={delBusy}
        error={delError}
        onCancel={() => { if (!delBusy) setDel(null); }}
        onConfirm={confirmDelete}
      >
        {del?.refused ? (
          <>
            <p className="ux-warn" data-testid="setup-delete-refused">{del.refused.message}</p>
            <p className="ux-note">{del.row.isActive === false ? t("ux.setup.alreadyInactive") : t("ux.setup.deactivateHint")}</p>
          </>
        ) : del ? (
          <p>{t("ux.setup.deleteBody")}</p>
        ) : null}
      </UxDialog>
    </div>
  );
}
