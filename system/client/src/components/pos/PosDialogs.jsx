import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import UxDialog from "../UxDialog.jsx";
import { api, editErrorMessage, isStaleEdit } from "../../api/client.js";
import { PRINT_PAPER_KEYS } from "../../utils/printPaper.js";
import { receiptText, refreshReceiptSettings, setReceiptSettings, useReceiptSettings } from "../../utils/receiptSettings.js";
import { productDisplayName } from "../../utils/productName.js";

const money = (n) => Number(n || 0).toFixed(2);

/** fix-pui: cart discount (amount + reason) and coupon; offers are priced by the server quote. */
export function DiscountDialog({ open, onClose, t, currencyLabel, discountInput, setDiscountInput, discountNum, discountReason, setDiscountReason, couponInput, setCouponInput, couponValid, promoDiscount, subtotal, amountDue }) {
  return (
    <UxDialog open={open} title={t("pui.discount.title")} cancelLabel={t("common.close")} confirmLabel={t("pui.done")} onConfirm={onClose} onCancel={onClose} testId="pos-discount" className="pui-dialog">
      <label className="ux-field">
        <span>{t("pos.discountLabel")}</span>
        <input type="text" inputMode="decimal" value={discountInput} onChange={(e) => setDiscountInput(e.target.value)} placeholder="0" data-testid="pos-discount-amount" />
      </label>
      {discountNum > 0 ? (
        <label className="ux-field">
          <span>{t("pos.discountReason")}</span>
          <input type="text" value={discountReason} onChange={(e) => setDiscountReason(e.target.value)} placeholder={t("pos.discountReasonPh")} data-testid="pos-discount-reason" />
        </label>
      ) : null}
      <label className="ux-field">
        <span>{t("pos.couponCode")}</span>
        <input type="text" value={couponInput} onChange={(e) => setCouponInput(e.target.value)} autoCapitalize="characters" data-testid="pos-coupon" />
      </label>
      {couponValid === false ? <p className="ux-warn" role="alert">{t("pos.couponInvalid")}</p> : null}
      <dl className="pui-sum-list">
        <div><dt>{t("pos.subtotal")}</dt><dd>{money(subtotal)} {currencyLabel}</dd></div>
        {discountNum > 0 ? <div><dt>{t("invoice.discount")}</dt><dd>−{money(discountNum)} {currencyLabel}</dd></div> : null}
        {promoDiscount > 0 ? <div><dt>{t("pos.offers")}</dt><dd>−{money(promoDiscount)} {currencyLabel}</dd></div> : null}
        <div className="is-total"><dt>{t("pos.afterDiscount")}</dt><dd data-testid="pos-discount-due">{money(amountDue)} {currencyLabel}</dd></div>
      </dl>
    </UxDialog>
  );
}

/** fix-pui: settings of this till: receipt paper (Settings → Print → Retail), auto-print, default customer. */
export function SettingsDialog({ open, onClose, t, sizes, setSizes, terminal, setTerminal, customers, isManager, canEditSettings }) {
  return (
    <UxDialog open={open} title={t("pui.settings.title")} cancelLabel={t("common.close")} onCancel={onClose} testId="pos-settings" className="pui-dialog">
      <label className="ux-field">
        <span>{t("pui.settings.paper")}</span>
        <select value={sizes.retail} onChange={(e) => setSizes({ retail: e.target.value })} data-testid="pos-settings-paper">
          {PRINT_PAPER_KEYS.map((k) => (
            <option key={k} value={k}>
              {t(`pui.paper.${k}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="pui-check">
        <input type="checkbox" checked={terminal.autoPrint} onChange={(e) => setTerminal({ autoPrint: e.target.checked })} data-testid="pos-settings-autoprint" />
        <span>{t("pui.settings.autoPrint")}</span>
      </label>
      <label className="ux-field">
        <span>{t("pui.settings.defaultCustomer")}</span>
        <select value={terminal.defaultCustomerId} onChange={(e) => setTerminal({ defaultCustomerId: e.target.value })} data-testid="pos-settings-customer">
          <option value="">{t("pos.walkIn")}</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.phone ? ` — ${c.phone}` : ""}
            </option>
          ))}
        </select>
      </label>
      <p className="ux-note">{t("pui.settings.note")}</p>
      <div className="pui-links">
        {isManager ? <Link to="/settings/devices" data-testid="pos-settings-devices">{t("hw.devices.short")}</Link> : null}
        {canEditSettings ? <Link to="/settings" data-testid="pos-settings-receipt">{t("pui.settings.receiptLink")}</Link> : null}
      </div>
    </UxDialog>
  );
}

/**
 * fix-pui: the receipt's terms (return / exchange policy from Settings → Receipt content). Read here by
 * everyone; edited here only with Settings → edit (same PATCH, NFR-13 version, audited by the server).
 */
export function TermsDialog({ open, onClose, t, locale, canEdit, showToast }) {
  const rs = useReceiptSettings();
  const [en, setEn] = useState("");
  const [ar, setAr] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    setError("");
    refreshReceiptSettings(true);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    setEn(rs.policyEn || "");
    setAr(rs.policyAr || "");
  }, [open, rs.policyEn, rs.policyAr]);
  const text = receiptText(rs, "policy", locale);
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const next = await api("/api/receipt-settings", { method: "PATCH", body: { policyEn: en, policyAr: ar, version: rs.version } });
      setReceiptSettings(next);
      showToast?.(t("pui.terms.saved"), "success");
      onClose();
    } catch (e) {
      setError(editErrorMessage(e, t));
      if (isStaleEdit(e)) refreshReceiptSettings(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <UxDialog
      open={open}
      title={t("pui.terms.title")}
      cancelLabel={t("common.close")}
      confirmLabel={canEdit ? t("common.save") : undefined}
      onConfirm={canEdit ? save : undefined}
      onCancel={onClose}
      busy={busy}
      error={error}
      testId="pos-terms"
      className="pui-dialog"
    >
      {canEdit ? (
        <>
          <p className="ux-note">{t("pui.terms.editHint")}</p>
          <label className="ux-field">
            <span>{t("pui.terms.en")}</span>
            <textarea rows={4} dir="ltr" maxLength={600} value={en} onChange={(e) => setEn(e.target.value)} data-testid="pos-terms-en" />
          </label>
          <label className="ux-field">
            <span>{t("pui.terms.ar")}</span>
            <textarea rows={4} dir="rtl" maxLength={600} value={ar} onChange={(e) => setAr(e.target.value)} data-testid="pos-terms-ar" />
          </label>
        </>
      ) : text ? (
        <div className="pui-terms" data-testid="pos-terms-text">{text}</div>
      ) : (
        <p className="ux-note" data-testid="pos-terms-text">{t("pui.terms.none")}</p>
      )}
      {!canEdit ? <p className="ux-note">{t("pui.terms.readOnly")}</p> : null}
    </UxDialog>
  );
}

/** fix-pui: hold the cart under an optional label (the held carts are listed in their own modal). */
export function HoldDialog({ open, onClose, t, holdLabel, setHoldLabel, onHold, loading, canHold, heldCount, onOpenHeld, msg }) {
  return (
    <UxDialog open={open} title={t("pos.held.holdTitle")} cancelLabel={t("common.close")} onCancel={onClose} testId="pos-hold" className="pui-dialog pos-checkout-column">
      <input placeholder={t("pos.holdLabel")} value={holdLabel} onChange={(e) => setHoldLabel(e.target.value)} aria-label={t("pos.holdLabel")} data-testid="pos-hold-label" />
      <div className="pui-row-btns">
        <button type="button" className="btn-touch ux-btn ux-btn--primary" disabled={loading || !canHold} onClick={onHold} data-testid="pos-hold-save">
          {t("pos.holdCart")} / {t("pos.holdSave")}
        </button>
        <button type="button" className="btn-touch ux-btn" onClick={onOpenHeld}>
          {t("pos.held.open", { n: heldCount })}
        </button>
      </div>
      {msg ? <p className="ux-warn" role="alert">{msg}</p> : null}
    </UxDialog>
  );
}

/** fix-pui: quick-add customer (name, phone, address) from the till; the new customer is selected. */
export function AddCustomerDialog({ open, onClose, t, onCreated, defaultAddress = "" }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    setName("");
    setPhone("");
    setAddress(defaultAddress || "");
    setError("");
  }, [open]);
  const save = async () => {
    const n = name.trim();
    if (!n) {
      setError(t("pui.customer.nameRequired"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const c = await api("/api/customers", {
        method: "POST",
        body: { name: n, ...(phone.trim() ? { phone: phone.trim() } : {}), ...(address.trim() ? { address: address.trim() } : {}) },
      });
      onCreated(c);
      onClose();
    } catch (e) {
      setError(e.message || t("pos.saleFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <UxDialog open={open} title={t("pui.addCustomer")} cancelLabel={t("common.cancel")} confirmLabel={t("pos.quickCustomerBtn")} onConfirm={save} onCancel={onClose} busy={busy} error={error} testId="pos-add-customer" className="pui-dialog">
      <label className="ux-field">
        <span>{t("customers.name")} *</span>
        <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" data-testid="pos-add-customer-name" />
      </label>
      <label className="ux-field">
        <span>{t("customers.phone")}</span>
        <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="off" data-testid="pos-add-customer-phone" />
      </label>
      <label className="ux-field">
        <span>{t("pos.deliveryAddress")}</span>
        <input value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" data-testid="pos-add-customer-address" />
      </label>
    </UxDialog>
  );
}

/** Variant / weight entry before a product goes in the cart (same rules as before, now a dialog). */
export function ItemPromptDialog({ product, onClose, onAdd, t, locale, variantId, setVariantId, kg, setKg }) {
  const variants = (product?.variants || []).filter((v) => v.isActive !== false);
  return (
    <UxDialog
      open={Boolean(product)}
      title={product ? productDisplayName(product, locale) : ""}
      cancelLabel={t("common.cancel")}
      confirmLabel={t("pos.addToCart")}
      onConfirm={onAdd}
      onCancel={onClose}
      testId="pos-item-prompt"
      className="pui-dialog"
    >
      {variants.length ? (
        <label className="ux-field">
          <span>{t("pos.variant")}</span>
          <select value={variantId} onChange={(e) => setVariantId(e.target.value)} data-testid="pos-item-variant">
            {variants.map((v) => (
              <option key={v.id} value={v.id}>
                {locale === "en" ? v.labelEn || v.label : v.label} · {Number(v.price).toFixed(2)} · {t("pos.inStock", { n: v.stocks?.[0]?.quantity ?? 0 })}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {product?.sellBy === "WEIGHT" ? (
        <label className="ux-field">
          <span>{t("pos.weightKg")}</span>
          <input value={kg} inputMode="decimal" onChange={(e) => setKg(e.target.value)} data-testid="pos-item-kg" />
        </label>
      ) : null}
    </UxDialog>
  );
}

/** Today's grooming appointments at this location (was a card above the till). */
export function GroomingDialog({ open, onClose, t, locale, rows, error }) {
  return (
    <UxDialog open={open} title={t("pos.todayGrooming")} cancelLabel={t("common.close")} onCancel={onClose} testId="pos-grooming" className="pui-dialog">
      {error ? <p className="ux-warn" role="alert">{error}</p> : null}
      {rows.length ? (
        <ul className="pui-groom">
          {rows.map((row) => (
            <li key={row.id}>
              {new Date(row.startAt).toLocaleTimeString(locale === "en" ? "en-GB" : "ar-QA", { timeZone: "Asia/Qatar", hour: "2-digit", minute: "2-digit" })}
              {" · "}
              {row.customer?.name || "—"}
              {row.petName ? ` · ${row.petName}` : ""}
              {row.service?.name ? ` · ${row.service.name}` : ""}
            </li>
          ))}
        </ul>
      ) : !error ? (
        <p className="ux-note">{t("pui.groomingNone")}</p>
      ) : null}
    </UxDialog>
  );
}

export { money };
