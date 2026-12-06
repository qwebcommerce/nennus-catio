import React, { useEffect, useState } from "react";
import { api, editErrorMessage, isStaleEdit } from "../api/client.js";
import { useI18n } from "../context/LanguageContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import useUxDialog from "../components/useUxDialog.jsx";
import UxDialog from "../components/UxDialog.jsx";
import { useActiveBranchId } from "../context/BranchContext.jsx";

const DAYS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAYS_AR = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const inp = { width: "100%", boxSizing: "border-box", minWidth: 0 };
const fld = { display: "flex", flexDirection: "column", gap: 4, minWidth: 0 };
const grid = { display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", alignItems: "end" };
const rowStyle = { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" };
const overlapBadge = { display: "inline-block", marginInlineStart: 8, padding: "1px 8px", borderRadius: 999, fontSize: 12, fontWeight: 600, background: "color-mix(in srgb, var(--danger, #c0392b) 15%, var(--surface2))", color: "var(--text)" };

/** fix-loc: client checks for grooming hours (the server checks the same, plus overlaps). Error key or "". */
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMin = (v) => (TIME_RE.test(String(v || "")) ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)) : null);
function checkHours(d) {
  const a = toMin(d.startTime);
  const b = toMin(d.endTime);
  if (a == null || b == null) return "gh.timeInvalid";
  if (b <= a) return "gh.endAfterStart";
  const c = Number(d.capacity);
  if (!/^\d+$/.test(String(d.capacity).trim()) || c < 1 || c > 1000) return "gh.capacityInvalid";
  return "";
}

export default function GroomingDesk() {
  const { t, locale } = useI18n();
  const dlg = useUxDialog();
  const { showToast } = useToast();
  const DAYS = locale === "en" ? DAYS_EN : DAYS_AR;
  const branchId = useActiveBranchId();
  const [packages, setPackages] = useState([]);
  const [schedule, setSchedule] = useState([]);
  const [petTypes, setPetTypes] = useState([]);
  const emptyForm = { name: "", nameEn: "", price: "", durationMin: "60", included: "", includedEn: "" };
  const emptySlot = { weekday: "0", startTime: "09:00", endTime: "17:00", capacity: "1" };
  const [form, setForm] = useState(emptyForm);
  const [slot, setSlot] = useState(emptySlot);
  const [msg, setMsg] = useState("");
  const [edit, setEdit] = useState(null);
  const [del, setDel] = useState(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delError, setDelError] = useState("");
  const load = async () => {
    const q = new URLSearchParams({ all: "1", ...(branchId ? { branchId } : {}) });
    const [services, rows, pets] = await Promise.all([
      api(`/api/appointments/services?${q}`),
      api("/api/appointments/schedule"),
      api("/api/pet-types"),
    ]);
    setPackages(services);
    setSchedule(rows);
    setPetTypes(pets);
  };
  useEffect(() => { load().catch((e) => setMsg(e.message)); }, [branchId]);
  /**
   * fix-ops: success is the app's toast (as in Settings); a failure shows the toast and stays at the
   * top of the page as an alert. A stale copy reloads.
   */
  const ok = (text) => { setMsg(""); showToast(text, "success"); };
  const bad = (text) => { setMsg(text); showToast(text, "error"); };
  const run = (promise, done = t("shop.saved")) =>
    promise
      .then(() => { ok(done); return load(); })
      .catch((e) => { bad(editErrorMessage(e, t) || e.message); if (isStaleEdit(e)) load().catch(() => {}); });
  const pkgName = (row) => (locale === "en" ? row.nameEn || row.name : row.name || row.nameEn);
  const editPrice = async (row) => {
    const v = await dlg.form({
      title: t("dlg.priceTitle", { name: locale === "en" ? row.nameEn || row.name : row.name }),
      fields: [{ name: "price", type: "money", allowZero: true, label: t("groom.pricePrompt"), defaultValue: Number(row.price).toFixed(2) }],
      confirmLabel: t("common.save"),
      testId: "dlg-groom-price",
    });
    if (!v) return;
    const price = v.price;
    run(api(`/api/appointments/services/${row.id}`, { method: "PATCH", body: { price: Number(price), version: row.version } }), t("ops.groom.priceSaved", { name: pkgName(row) }));
  };
  // fix-loc: grooming hours — one row edited in place at a time; delete through a dialog.
  const slotText = (row) => `${DAYS[row.weekday]} ${row.startTime}-${row.endTime}`;
  const startEdit = (row) => {
    setMsg("");
    setEdit({ id: row.id, version: row.version, draft: { weekday: String(row.weekday), startTime: row.startTime, endTime: row.endTime, capacity: String(row.capacity) }, error: "", busy: false });
  };
  const setDraft = (patch) => setEdit((e) => ({ ...e, draft: { ...e.draft, ...patch }, error: "" }));
  const saveEdit = async () => {
    if (!edit || edit.busy) return;
    const wrong = checkHours(edit.draft);
    if (wrong) { setEdit((e) => ({ ...e, error: t(wrong) })); return; }
    setEdit((e) => ({ ...e, busy: true, error: "" }));
    try {
      const d = edit.draft;
      await api(`/api/appointments/schedule/${edit.id}`, { method: "PATCH", body: { weekday: Number(d.weekday), startTime: d.startTime, endTime: d.endTime, capacity: Number(d.capacity), version: edit.version } });
      setEdit(null);
      ok(t("ops.groom.hoursSaved"));
      await load();
    } catch (e) {
      if (isStaleEdit(e)) {
        setEdit(null);
        bad(editErrorMessage(e, t));
        load().catch(() => {});
      } else setEdit((x) => (x ? { ...x, busy: false, error: editErrorMessage(e, t) } : x));
    }
  };
  /** Enter saves, Escape cancels; the keys never reach the "Add" form around the list. */
  const editKeys = (e) => {
    if (e.key === "Enter" && e.target.tagName !== "BUTTON") {
      e.preventDefault();
      e.stopPropagation();
      saveEdit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setEdit(null);
    }
  };
  const askDelete = async (row) => {
    setDelError("");
    setDel({ row, bookings: null });
    try {
      const u = await api(`/api/appointments/schedule/${row.id}/usage`);
      setDel((d) => (d && d.row.id === row.id ? { ...d, bookings: Number(u?.bookings) || 0 } : d));
    } catch (e) {
      setDel((d) => (d ? { ...d, bookings: 0 } : d));
      setDelError(e.message);
    }
  };
  const confirmDelete = async () => {
    const { row, bookings } = del;
    setDelBusy(true);
    setDelError("");
    try {
      if (bookings) {
        await api(`/api/appointments/schedule/${row.id}`, { method: "PATCH", body: { isActive: false, version: row.version } });
        setDel(null);
        ok(t("ops.groom.hoursClosed", { slot: slotText(row) }));
      } else {
        await api(`/api/appointments/schedule/${row.id}`, { method: "DELETE", body: { version: row.version } });
        setDel(null);
        if (edit?.id === row.id) setEdit(null);
        ok(t("gh.deleted", { slot: slotText(row) }));
      }
      await load();
    } catch (e) {
      if (e?.code === "SCHEDULE_IN_USE") setDel((d) => ({ ...d, bookings: Number(e.data?.usage?.bookings) || 1 }));
      else if (isStaleEdit(e)) {
        setDel(null);
        bad(editErrorMessage(e, t));
        load().catch(() => {});
      } else setDelError(editErrorMessage(e, t));
    } finally {
      setDelBusy(false);
    }
  };
  const hoursRow = (row) => {
    const active = row.isActive !== false;
    if (edit?.id === row.id) {
      const field = (key, text, props = {}) => (
        <label className="ux-field">
          <span>{text}</span>
          <input data-testid={`gh-edit-${key}`} value={edit.draft[key]} onChange={(e) => setDraft({ [key]: e.target.value })} disabled={edit.busy} {...props} />
        </label>
      );
      return (
        <div key={row.id} data-testid="gh-row" data-id={row.id}>
          <div className="ux-row-edit" data-testid="gh-editor" onKeyDown={editKeys}>
            <label className="ux-field">
              <span>{t("setup.weekday")}</span>
              <select data-testid="gh-edit-weekday" value={edit.draft.weekday} onChange={(e) => setDraft({ weekday: e.target.value })} disabled={edit.busy}>
                {DAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}
              </select>
            </label>
            {field("startTime", t("setup.startTime"), { type: "time", dir: "ltr" })}
            {field("endTime", t("setup.endTime"), { type: "time", dir: "ltr" })}
            {field("capacity", t("groom.capacity"), { type: "number", min: "1", max: "1000", step: "1", inputMode: "numeric", dir: "ltr" })}
            {edit.error ? <div role="alert" className="ux-row-edit__error" data-testid="gh-edit-error">{edit.error}</div> : null}
            <div className="ux-row-edit__actions">
              <button type="button" className="btn-touch ux-btn ux-btn--primary" data-testid="gh-edit-save" onClick={saveEdit} disabled={edit.busy}>
                {edit.busy ? t("pos.processing") : t("common.save")}
              </button>
              <button type="button" className="btn-touch ux-btn" data-testid="gh-edit-cancel" onClick={() => setEdit(null)} disabled={edit.busy}>
                {t("common.cancel")}
              </button>
              <span className="ux-note" style={{ alignSelf: "center" }}>{t("ux.setup.keysHint")}</span>
            </div>
          </div>
        </div>
      );
    }
    const clash = row.overlapsWith || [];
    return (
      <div key={row.id} className={`ux-row${active ? "" : " ux-row--off"}`} data-testid="gh-row" data-id={row.id} data-weekday={row.weekday} data-overlap={clash.length ? "1" : "0"}>
        <span className="ux-row__text">
          {DAYS[row.weekday]} · <span dir="ltr">{row.startTime}-{row.endTime}</span> · {t("gh.capacityShort", { n: String(row.capacity) })}{active ? "" : ` · ${t("setup.inactive")}`}
          {clash.length ? (
            <span className="gh-overlap-badge" data-testid="gh-overlap" role="note" style={overlapBadge}>
              ⚠ {t("gh.overlapBadge", { slots: clash.map((c) => `\u2066${c.startTime}-${c.endTime}\u2069`).join(", ") })}
            </span>
          ) : null}
        </span>
        <span className="ux-row__actions">
          <button type="button" className="btn-touch ux-btn" data-testid="gh-edit" onClick={() => startEdit(row)}>{t("shop.edit")}</button>
          <button type="button" className="btn-touch ux-btn" data-testid="gh-toggle" onClick={() => run(api(`/api/appointments/schedule/${row.id}`, { method: "PATCH", body: { isActive: !active, version: row.version } }), t(active ? "ops.groom.hoursClosed" : "ops.groom.hoursReopened", { slot: slotText(row) }))}>
            {active ? t("groom.close") : t("groom.reopen")}
          </button>
          <button type="button" className="btn-touch ux-btn" style={{ color: "var(--danger)" }} data-testid="gh-delete" onClick={() => askDelete(row)}>{t("common.delete")}</button>
        </span>
      </div>
    );
  };
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <h1>{t("shop.grooming")}</h1>
      {msg ? <div role="alert" className="vr-alert" data-testid="groom-msg">{msg}</div> : null}
      <form className="card" style={{ display: "grid", gap: 8 }} onSubmit={(e) => {
        e.preventDefault();
        setMsg("");
        run(
          api("/api/appointments/services", {
            method: "POST",
            body: { ...form, branchId, price: Number(form.price), durationMin: Number(form.durationMin), petTypeIds: petTypes.filter((row) => row.isActive !== false).map((row) => row.id) },
          }).then(() => setForm(emptyForm)),
          t("ops.groom.packageAdded", { name: locale === "en" ? form.nameEn || form.name : form.name || form.nameEn }),
        );
      }}>
        <strong>{t("shop.package")}</strong>
        <div style={grid}>
          <label style={fld}><span>{t("products.nameArField")}</span><input style={inp} dir="rtl" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label style={fld}><span>{t("products.nameEnField")}</span><input style={inp} dir="ltr" required value={form.nameEn} onChange={(e) => setForm({ ...form, nameEn: e.target.value })} /></label>
          <label style={fld}><span>{t("products.price")}</span><input style={inp} required type="number" min="0" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} /></label>
          <label style={fld}><span>{t("groom.duration")}</span><input style={inp} required type="number" min="10" value={form.durationMin} onChange={(e) => setForm({ ...form, durationMin: e.target.value })} /></label>
        </div>
        <label style={fld}><span>{t("shop.included")}</span><textarea style={inp} dir="rtl" value={form.included} onChange={(e) => setForm({ ...form, included: e.target.value })} /></label>
        <label style={fld}><span>{t("shop.includedEn")}</span><textarea style={inp} dir="ltr" value={form.includedEn} onChange={(e) => setForm({ ...form, includedEn: e.target.value })} /></label>
        <button className="btn-touch" type="submit">{t("common.add")}</button>
        {packages.map((row) => (
          <div key={row.id} style={{ ...rowStyle, opacity: row.active === false ? 0.55 : 1 }}>
            <span>{row.name} · {row.nameEn || ""} · {Number(row.price).toFixed(2)} · {row.durationMin}′{row.active === false ? ` · ${t("setup.inactive")}` : ""}</span>
            <button type="button" onClick={() => editPrice(row)}>{t("groom.editPrice")}</button>
            <button type="button" onClick={() => run(api(`/api/appointments/services/${row.id}`, { method: "PATCH", body: { active: row.active === false, version: row.version } }), t(row.active === false ? "ops.groom.packageOn" : "ops.groom.packageOff", { name: pkgName(row) }))}>
              {row.active === false ? t("shop.activate") : t("shop.deactivate")}
            </button>
          </div>
        ))}
      </form>
      <form className="card" style={{ display: "grid", gap: 8 }} data-testid="gh-form" onSubmit={(e) => {
        e.preventDefault();
        setMsg("");
        // fix-loc: same checks as the server (which also refuses an overlap with the slot it names).
        const wrong = checkHours(slot);
        if (wrong) { bad(t(wrong)); return; }
        run(
          api("/api/appointments/schedule", { method: "POST", body: { ...slot, weekday: Number(slot.weekday), capacity: Number(slot.capacity) } }).then(() => setSlot(emptySlot)),
          t("ops.groom.hoursAdded", { slot: `${DAYS[Number(slot.weekday)]} ${slot.startTime}-${slot.endTime}` }),
        );
      }}>
        <strong>{t("shop.groomingHours")}</strong>
        <p className="ux-note" style={{ margin: 0 }}>{t("gh.hint")}</p>
        <div style={grid}>
          <label style={fld}>
            <span>{t("setup.weekday")}</span>
            <select style={inp} value={slot.weekday} onChange={(e) => setSlot({ ...slot, weekday: e.target.value })}>
              {DAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}
            </select>
          </label>
          <label style={fld}><span>{t("setup.startTime")}</span><input style={inp} type="time" required value={slot.startTime} onChange={(e) => setSlot({ ...slot, startTime: e.target.value })} /></label>
          <label style={fld}><span>{t("setup.endTime")}</span><input style={inp} type="time" required value={slot.endTime} onChange={(e) => setSlot({ ...slot, endTime: e.target.value })} /></label>
          <label style={fld}><span>{t("groom.capacity")}</span><input style={inp} type="number" min="1" value={slot.capacity} onChange={(e) => setSlot({ ...slot, capacity: e.target.value })} /></label>
        </div>
        <button className="btn-touch" type="submit">{t("common.add")}</button>
        {schedule.some((row) => row.overlapsWith?.length) ? <p className="ux-warn" data-testid="gh-overlap-note" style={{ margin: 0 }}>{t("gh.overlapNote")}</p> : null}
        {schedule.length === 0 ? <p className="ux-note" style={{ margin: 0 }}>{t("gh.empty")}</p> : null}
        {schedule.map((row) => hoursRow(row))}
      </form>
      <UxDialog
        open={Boolean(del)}
        testId="gh-delete-dialog"
        title={del ? t("gh.deleteTitle", { slot: slotText(del.row) }) : ""}
        cancelLabel={t("common.cancel")}
        confirmLabel={del?.bookings ? t("gh.deactivateInstead") : t("common.delete")}
        danger={!del?.bookings}
        confirmDisabled={del?.bookings == null || (Boolean(del?.bookings) && del?.row?.isActive === false)}
        busy={delBusy}
        error={delError}
        onCancel={() => { if (!delBusy) setDel(null); }}
        onConfirm={confirmDelete}
      >
        {del?.bookings == null ? (
          <p className="ux-note">{t("gh.checking")}</p>
        ) : del.bookings ? (
          <>
            <p className="ux-warn" data-testid="gh-delete-in-use">{t("gh.deleteInUse", { n: String(del.bookings) })}</p>
            <p className="ux-note">{del.row.isActive === false ? t("gh.alreadyInactive") : t("gh.deactivateHint")}</p>
          </>
        ) : (
          <p data-testid="gh-delete-body">{t("gh.deleteBody")}</p>
        )}
      </UxDialog>
      {dlg.element}
    </div>
  );
}
