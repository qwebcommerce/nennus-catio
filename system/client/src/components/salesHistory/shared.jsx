import React, { useEffect, useState } from "react";
import { api, isStaleEdit } from "../../api/client.js";
import { apiErrorMessage } from "../../utils/apiError.js";

/** fix-sh: pieces shared by Sales history (list) and the sale page. */

export function money(n) {
  return Number(n || 0).toFixed(2);
}

const PAY_KEYS = {
  CASH: "payment.cash",
  CARD: "payment.card",
  ONLINE: "payment.online",
  FAWRAN: "payment.fawran",
  PAYMENT_LINK: "payment.link",
  SPLIT: "payment.split",
  ON_ACCOUNT: "payment.onAccount",
  ON_DELIVERY: "payment.onDelivery",
  BANK_TRANSFER: "payment.bankTransfer",
};

export function payLabel(t, method) {
  const m = String(method || "").toUpperCase();
  return PAY_KEYS[m] ? t(PAY_KEYS[m]) : method || "—";
}

export function personName(p, locale) {
  if (!p) return "—";
  return locale === "en" && p.nameEn?.trim() ? p.nameEn.trim() : p.name || "—";
}

/** Phone layout below 700 px (cards instead of the wide table). */
export function useNarrow(max = 700) {
  const q = `(max-width: ${max}px)`;
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia?.(q).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(q);
    if (!mq) return undefined;
    const on = () => setNarrow(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, [q]);
  return narrow;
}

/** Payment status badge (+ returns badge). */
export function StatusBadges({ row, t }) {
  const st = row.status;
  return (
    <span className="sh-badges">
      <span className={`sh-badge sh-badge--${String(st).toLowerCase()}`} data-testid="sh-status-badge">{t(`sh.st.${st}`)}</span>
      {row.returnState && row.returnState !== "NONE" && st !== "DELETED" ? (
        <span className="sh-badge sh-badge--returned" data-testid="sh-return-badge">{t(`sh.ret.${row.returnState}`)}</span>
      ) : null}
    </span>
  );
}

/** Opens the existing Returns screen prefilled with this sale (no second return engine). */
export function openSaleReturn(navigate, sale, t) {
  const items = (sale.items || [])
    .filter((it) => (it.productId || it.product?.id) && !it.isFree)
    .map((it) => ({ productId: it.productId || it.product?.id, saleItemId: it.id, quantity: String(it.quantity || 1) }));
  navigate("/returns", {
    state: {
      saleId: sale.id,
      invoiceNumber: sale.invoiceNumber || "",
      items,
      note: t("sales.refundNote", { inv: sale.invoiceNumber || sale.id.slice(0, 8) }),
    },
  });
}

/**
 * Delete (void) with a required reason, in an in-app dialog. Reads the sale's current version
 * first (NFR-13). Returns true when the sale was deleted.
 */
export async function voidSaleFlow({ dlg, t, sale, showToast }) {
  const inv = sale.invoiceNumber || sale.reference || sale.id.slice(0, 8);
  const res = await dlg.form({
    title: t("sh.del.title", { inv }),
    message: t("sh.del.msg"),
    danger: true,
    confirmLabel: t("sh.del.confirm"),
    testId: "sh-del",
    fields: [{ name: "reason", type: "text", label: t("sh.del.reason"), required: true, maxLength: 300 }],
    validate: (v) => (String(v.reason || "").trim().length < 3 ? { reason: t("dlg.required") } : null),
  });
  if (!res) return false;
  try {
    const fresh = await api(`/api/sales-history/${encodeURIComponent(sale.id)}`);
    await api(`/api/sales-history/${encodeURIComponent(sale.id)}/void`, { method: "POST", body: { version: fresh.sale.version, reason: res.reason.trim() } });
    showToast(t("sh.del.done"), "success");
    return true;
  } catch (e) {
    showToast(isStaleEdit(e) ? t("common.staleEdit") : apiErrorMessage(e, t), "error");
    return false;
  }
}
