import React, { useState } from "react";
import { api } from "../api/client.js";
import { useI18n } from "../context/LanguageContext.jsx";
import { CompanyHeader } from "./docs/CompanyHeader.jsx";
import { ReceiptHeaderLines } from "./docs/ReceiptParts.jsx";
import { receiptTitle, useReceiptSettings } from "../utils/receiptSettings.js";

/**
 * fix-hw: "Open drawer (no sale)". The browser cannot pulse the cash drawer: the till prints this
 * small slip and the receipt printer's Windows driver ("open cash drawer when printing") opens the
 * drawer. The server records who, where, when and why (audit TILL_DRAWER_OPEN).
 */
export function DrawerSlip({ slip }) {
  const { t, locale } = useI18n();
  const rs = useReceiptSettings(); // fix-rcp: logo, extra header lines and title from Settings → Receipt content
  if (!slip) return null;
  const when = new Date(slip.at).toLocaleString(locale === "en" ? "en-GB" : "ar-QA", { timeZone: "Asia/Qatar" });
  const who = (locale === "en" && slip.user?.nameEn) || slip.user?.name || "—";
  const where = (locale === "en" && slip.branch?.nameEn) || slip.branch?.name || "—";
  return (
    <div className="inv" data-testid="drawer-slip">
      <CompanyHeader showLogo={rs.showLogo} />
      <ReceiptHeaderLines settings={rs} />
      <h2 className="inv-title">{receiptTitle(rs, "drawer", locale, t("hw.drawer.slipTitle"))}</h2>
      <div className="inv-meta">
        <div>{t("hw.drawer.when")}: <bdi>{when}</bdi></div>
        <div>{t("hw.drawer.cashier")}: <bdi>{who}</bdi></div>
        <div>{t("hw.drawer.location")}: <bdi>{where}</bdi></div>
        <div>{t("hw.drawer.reason")}: <bdi>{slip.reason}</bdi></div>
        <div>{t("hw.drawer.ref")}: <bdi dir="ltr">{String(slip.id || "").slice(-8).toUpperCase()}</bdi></div>
      </div>
      <div className="inv-total">{t("hw.drawer.noSale")}</div>
      <div className="inv-end" aria-hidden="true" />
    </div>
  );
}

/** Button + reason box. `onOpened(slip)` prints the slip (the caller owns the print block). */
export function OpenDrawerButton({ branchId, disabled = false, onOpened, className = "" }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async (e) => {
    e?.preventDefault?.();
    if (reason.trim().length < 3) {
      setErr(t("hw.drawer.reasonRequired"));
      return;
    }
    setBusy(true);
    setErr("");
    try {
      const slip = await api("/api/till/drawer-open", { method: "POST", body: { branchId, reason: reason.trim() } });
      setOpen(false);
      setReason("");
      onOpened?.(slip);
    } catch (ex) {
      setErr(ex.message || t("hw.drawer.failed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className={`btn-touch ${className}`.trim()}
        style={{ background: "var(--surface2)" }}
        disabled={disabled}
        onClick={() => {
          setErr("");
          setOpen(true);
        }}
        data-testid="open-drawer"
      >
        {t("hw.drawer.button")}
      </button>
      {open ? (
        <div className="hw-modal" role="dialog" aria-modal="true" aria-label={t("hw.drawer.button")}>
          <form className="card hw-modal__card" onSubmit={submit}>
            <strong>{t("hw.drawer.title")}</strong>
            <span style={{ fontSize: 13, color: "var(--muted)" }}>{t("hw.drawer.hint")}</span>
            <label style={{ display: "grid", gap: 4 }}>
              <span>{t("hw.drawer.reason")} *</span>
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t("hw.drawer.reasonPh")}
                maxLength={300}
                autoFocus
                data-testid="drawer-reason"
              />
            </label>
            {err ? <div role="alert" style={{ color: "var(--danger)" }}>{err}</div> : null}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="submit" className="btn-touch" style={{ background: "var(--accent)", color: "#fff" }} disabled={busy} data-testid="drawer-confirm">
                {t("hw.drawer.confirm")}
              </button>
              <button type="button" className="btn-touch" style={{ background: "var(--surface2)" }} onClick={() => setOpen(false)}>
                {t("common.cancel")}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </>
  );
}
