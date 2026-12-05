import React, { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import { useBranchContext } from "../context/BranchContext.jsx";
import { scanBeep, useBarcodeScanner } from "../hooks/useBarcodeScanner.js";
import { normalizeBarcode, sameCode } from "../utils/barcode.js";
import UxDialog from "./UxDialog.jsx";
import "./StockWriteOff.css";

/**
 * fix-wo: "Write off stock" dialog (docs/testing/stock-write-off.md). Location, product / variant
 * (search or barcode scan), quantity (whole pieces, or kg with up to 3 decimals; never more than on
 * hand), a required reason (Other needs a note), an optional note and photo. Shows on hand before
 * and after. One request id per opened dialog, so a double tap or a retry writes off once.
 * It can only reduce stock.
 */
export const WRITE_OFF_REASONS = ["DAMAGED", "EXPIRED", "LOST", "THEFT", "IN_STORE_USE", "OTHER"];

function newRequestId() {
  try {
    if (globalThis.crypto?.randomUUID) return `wo-${globalThis.crypto.randomUUID()}`;
  } catch {
    /* not a secure context */
  }
  return `wo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Entered quantity → stock units (pieces, or grams). Returns { base } or { error }. */
function parseQty(raw, sellBy) {
  const s = String(raw ?? "").trim().replace(",", ".").replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660));
  const n = Number(s);
  if (!s || !Number.isFinite(n) || n <= 0) return { error: "wo.err.qty" };
  if (sellBy === "WEIGHT") {
    if (!/^\d+(\.\d{1,3})?$/.test(s)) return { error: "wo.err.qtyKg" };
    const g = Math.round(n * 1000);
    return g < 1 ? { error: "wo.err.qty" } : { base: g };
  }
  if (!Number.isInteger(n)) return { error: "wo.err.qtyWhole" };
  return { base: n };
}

const shown = (base, sellBy) => (sellBy === "WEIGHT" ? (base / 1000).toFixed(3) : String(base));

export default function StockWriteOffDialog({ open, onClose, onSaved, branchId: initialBranch = "", item: initialItem = null }) {
  const { t, locale } = useI18n();
  const { user } = useAuth();
  const { showToast } = useToast();
  const { branches } = useBranchContext();
  const en = locale === "en";
  const nm = (ar, e) => (en ? e || ar : ar || e) || "";
  const tied = user?.role !== "ADMIN" && user?.branchId ? user.branchId : "";

  const [branchId, setBranchId] = useState("");
  const [stock, setStock] = useState(null);
  const [search, setSearch] = useState("");
  const [item, setItem] = useState(null);
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [photo, setPhoto] = useState(null); // { id, fileName }
  const [photoBusy, setPhotoBusy] = useState(false);
  const [errs, setErrs] = useState({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const requestId = useRef("");
  const photoRef = useRef(null);

  // Every time the dialog opens: a fresh form and a fresh request id.
  useEffect(() => {
    if (!open) return;
    requestId.current = newRequestId();
    setBranchId(tied || initialBranch || "");
    setItem(initialItem ? { ...initialItem } : null);
    setSearch("");
    setQty("");
    setReason("");
    setNote("");
    setPhoto(null);
    setErrs({});
    setError("");
    setBusy(false);
  }, [open]);

  // Items with stock at the chosen location (also refreshes the on-hand of a pre-chosen item).
  useEffect(() => {
    if (!open || !branchId) {
      setStock(null);
      return undefined;
    }
    let live = true;
    setStock(null);
    api(`/api/stock-writeoffs/stock?branchId=${encodeURIComponent(branchId)}`)
      .then((d) => {
        if (!live) return;
        setStock(d.rows || []);
        setItem((cur) => {
          if (!cur) return cur;
          const fresh = (d.rows || []).find((r) => r.key === cur.key);
          return fresh || null;
        });
      })
      .catch((e) => live && (setStock([]), setError(e.message)));
    return () => {
      live = false;
    };
  }, [open, branchId]);

  useBarcodeScanner(
    (code) => {
      const hit = (stock || []).find((r) => sameCode(r.barcode, code) || sameCode(r.sku, code));
      if (!hit) {
        scanBeep(false);
        setErrs((x) => ({ ...x, item: t("wo.scanMiss", { code }) }));
        return;
      }
      scanBeep(true);
      setItem(hit);
      setSearch("");
      setErrs((x) => ({ ...x, item: "" }));
    },
    open && !busy,
  );

  const matches = useMemo(() => {
    const needle = normalizeBarcode(search).toLowerCase().trim();
    if (!stock || !needle) return [];
    return stock
      .filter((r) => [r.name, r.nameEn, r.variantLabel, r.variantLabelEn, r.sku, r.barcode].filter(Boolean).join(" ").toLowerCase().includes(needle))
      .slice(0, 8);
  }, [stock, search]);

  const sellBy = item?.sellBy || "PIECE";
  const parsed = item ? parseQty(qty, sellBy) : {};
  const after = item && parsed.base != null ? item.onHand - parsed.base : null;
  const avg = item?.avgCost != null && item.avgCost !== "" ? Number(item.avgCost) : null;
  const value = avg != null && parsed.base != null ? (sellBy === "WEIGHT" ? (Math.round(avg * 100) * parsed.base) / 1000 / 100 : (Math.round(avg * 100) * parsed.base) / 100) : null;
  const itemName = (r) => `${nm(r.name, r.nameEn)}${r.variantLabel ? ` — ${nm(r.variantLabel, r.variantLabelEn)}` : ""}`;
  const unitText = sellBy === "WEIGHT" ? t("ops.sr.kg") : nm(item?.unitName, item?.unitNameEn) || t("ops.sr.pc");

  const validate = () => {
    const e = {};
    if (!branchId) e.location = t("wo.err.location");
    if (!item) e.item = t("wo.err.item");
    else if (parsed.error) e.qty = t(parsed.error);
    else if (parsed.base > item.onHand) e.qty = t("wo.err.qtyOver", { n: item.shown });
    if (!reason) e.reason = t("wo.err.reason");
    if (reason === "OTHER" && !note.trim()) e.note = t("wo.err.note");
    return e;
  };

  const pickPhoto = async (ev) => {
    const file = ev.target.files?.[0];
    setErrs((x) => ({ ...x, photo: "" }));
    if (!file) return;
    setPhotoBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const saved = await api("/api/stock-writeoffs/photo", { method: "POST", body: fd });
      setPhoto({ id: saved.id, fileName: saved.fileName });
    } catch (e) {
      setPhoto(null);
      setErrs((x) => ({ ...x, photo: e.message }));
      if (photoRef.current) photoRef.current.value = "";
    } finally {
      setPhotoBusy(false);
    }
  };

  const submit = async () => {
    if (busy) return;
    const e = validate();
    setErrs(e);
    setError("");
    if (Object.values(e).some(Boolean)) {
      const first = ["location", "item", "qty", "reason", "note"].find((k) => e[k]);
      document.querySelector(`[data-wo-field="${first}"]`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const saved = await api("/api/stock-writeoffs", {
        method: "POST",
        body: {
          clientMutationId: requestId.current,
          branchId,
          productId: item.productId,
          variantId: item.variantId || undefined,
          quantity: String(qty).trim().replace(",", ".").replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)),
          unit: sellBy === "WEIGHT" ? "KG" : "PIECE",
          reasonCode: reason,
          note: note.trim() || undefined,
          photoFileId: photo?.id || undefined,
        },
      });
      showToast(t("wo.saved", { qty: `${saved.shown} ${unitText}`, name: en ? saved.productNameEn : saved.productName }), "success");
      onSaved?.(saved);
      onClose?.();
    } catch (ex) {
      const field = ex.data?.field;
      const map = { quantity: "qty", reason: "reason", note: "note", product: "item", photo: "photo" };
      if (field && map[field]) setErrs((x) => ({ ...x, [map[field]]: ex.message }));
      else setError(ex.message);
      showToast(ex.message, "error");
      // A refused write-off saved nothing: the next try may use a new id (the first was not used).
      if (ex.status && ex.status < 500 && ex.status !== 409) requestId.current = newRequestId();
    } finally {
      setBusy(false);
    }
  };

  const req = <b className="wo-req" aria-hidden="true"> *</b>;
  const fieldClass = (k) => `ux-field${errs[k] ? " ux-field--invalid wo-invalid" : ""}`;
  const errLine = (k) => (errs[k] ? <small className="wo-err" role="alert" data-testid={`wo-err-${k}`}>{errs[k]}</small> : null);
  const locList = branches.filter((b) => (b.isActive !== false || b.id === branchId) && (!tied || b.id === tied));

  return (
    <UxDialog
      open={open}
      title={t("wo.dialogTitle")}
      confirmLabel={busy ? t("wo.saving") : t("wo.confirm")}
      cancelLabel={t("common.cancel")}
      onConfirm={submit}
      onCancel={() => !busy && onClose?.()}
      danger
      busy={busy || photoBusy}
      error={error}
      testId="wo-dialog"
    >
      <p className="ux-note">{t("wo.dialogIntro")}</p>
      <p className="ux-note">{t("wo.required")}</p>
      <label className={fieldClass("location")}>
        <span>{t("wo.location")}{req}</span>
        <select
          value={branchId}
          onChange={(e) => { setBranchId(e.target.value); setItem(null); setErrs((x) => ({ ...x, location: "" })); }}
          disabled={Boolean(tied)}
          data-testid="wo-location"
          data-wo-field="location"
          aria-invalid={Boolean(errs.location)}
        >
          <option value="">—</option>
          {locList.map((b) => <option key={b.id} value={b.id}>{nm(b.name, b.nameEn)}</option>)}
        </select>
        {errLine("location")}
      </label>

      <div className={fieldClass("item")}>
        <span id="wo-item-label">{t("wo.item")}{req}</span>
        {item ? (
          <div className="wo-picked" data-testid="wo-picked" data-key={item.key}>
            <span className="wo-picked__name">{itemName(item)}</span>
            <button type="button" className="btn-touch ux-btn" onClick={() => setItem(null)} data-testid="wo-item-change">{t("wo.itemChange")}</button>
          </div>
        ) : (
          <>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("wo.itemSearch")}
              aria-labelledby="wo-item-label"
              disabled={!branchId}
              data-testid="wo-search"
              data-wo-field="item"
              aria-invalid={Boolean(errs.item)}
            />
            {search.trim() && stock ? (
              matches.length ? (
                <ul className="wo-matches" data-testid="wo-matches">
                  {matches.map((r) => (
                    <li key={r.key}>
                      <button type="button" className="wo-match" onClick={() => { setItem(r); setSearch(""); setErrs((x) => ({ ...x, item: "" })); }} data-testid="wo-match" data-key={r.key}>
                        <span>{itemName(r)}</span>
                        <span className="wo-match__qty" dir="ltr">{r.shown}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <small className="ux-note" data-testid="wo-no-match">{t("wo.itemNone")}</small>
              )
            ) : null}
          </>
        )}
        {errLine("item")}
      </div>

      <label className={fieldClass("qty")}>
        <span>{sellBy === "WEIGHT" ? t("wo.quantityKg") : t("wo.quantity")}{req}</span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={qty}
          onChange={(e) => { setQty(e.target.value); setErrs((x) => ({ ...x, qty: "" })); }}
          data-testid="wo-qty"
          data-wo-field="qty"
          aria-invalid={Boolean(errs.qty)}
        />
        {errLine("qty")}
      </label>

      {item ? (
        <div className="wo-stock" data-testid="wo-stock">
          <div><span>{t("wo.onHand")}</span><strong dir="ltr" data-testid="wo-before">{item.shown} {unitText}</strong></div>
          <div><span>{t("wo.after")}</span><strong dir="ltr" data-testid="wo-after" className={after != null && after < 0 ? "wo-neg" : undefined}>{after == null ? "—" : `${shown(after, sellBy)} ${unitText}`}</strong></div>
          {value != null ? <div><span>{t("wo.value")}</span><strong dir="ltr" data-testid="wo-value">{value.toFixed(2)}</strong></div> : null}
        </div>
      ) : null}

      <fieldset className={`wo-reasons${errs.reason ? " wo-invalid" : ""}`} data-testid="wo-reasons">
        <legend>{t("wo.reasonLabel")}{req}</legend>
        <div className="wo-reasons__grid">
          {WRITE_OFF_REASONS.map((code, i) => (
            <label key={code} className={`wo-reason${reason === code ? " wo-reason--on" : ""}`}>
              <input
                type="radio"
                name="wo-reason"
                value={code}
                checked={reason === code}
                onChange={() => { setReason(code); setErrs((x) => ({ ...x, reason: "", note: "" })); }}
                data-testid={`wo-reason-${code}`}
                {...(i === 0 ? { "data-wo-field": "reason" } : {})}
              />
              <span>{t(`wo.reason.${code}`)}</span>
            </label>
          ))}
        </div>
        {errLine("reason")}
      </fieldset>

      <label className={fieldClass("note")}>
        <span>{reason === "OTHER" ? <>{t("wo.noteRequired")}{req}</> : <>{t("wo.note")} <span className="ux-note">({t("wo.optional")})</span></>}</span>
        <textarea
          rows={2}
          maxLength={300}
          value={note}
          onChange={(e) => { setNote(e.target.value); setErrs((x) => ({ ...x, note: "" })); }}
          data-testid="wo-note"
          data-wo-field="note"
          aria-invalid={Boolean(errs.note)}
        />
        {errLine("note")}
      </label>

      <label className={fieldClass("photo")}>
        <span>{t("wo.photo")} <span className="ux-note">({t("wo.optional")})</span></span>
        <input ref={photoRef} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={pickPhoto} data-testid="wo-photo" />
        {photoBusy ? <small className="ux-note">{t("wo.photoUploading")}</small> : null}
        {photo ? (
          <span className="wo-photo-ok" data-testid="wo-photo-ok">
            ✓ {t("wo.photoReady")}
            <button type="button" className="btn-touch ux-btn" onClick={() => { setPhoto(null); if (photoRef.current) photoRef.current.value = ""; }}>{t("wo.photoRemove")}</button>
          </span>
        ) : null}
        {errLine("photo")}
      </label>
    </UxDialog>
  );
}
