import React, { useEffect, useState } from "react";
import { api } from "../api/client.js";
import { useI18n } from "../context/LanguageContext.jsx";
import useUxDialog from "../components/useUxDialog.jsx";
import { statusLabel } from "../utils/statusLabels.js";
import { formatDateTime } from "../utils/qatarDate.js";
import { money2, riyals, toDirhams } from "../utils/money.js";
import { productDisplayName } from "../utils/productName.js";
import { SimpleReceipt } from "../components/docs/SimpleReceipt.jsx";

const NEXT = {
  CONFIRMED: ["PREPARING", "CANCELLED"],
  PREPARING: ["OUT_FOR_DELIVERY", "READY_FOR_PICKUP", "CANCELLED"],
  OUT_FOR_DELIVERY: ["DELIVERED", "CANCELLED"],
  READY_FOR_PICKUP: ["COLLECTED", "CANCELLED"],
};

export default function OnlineOrders() {
  const { t, locale } = useI18n();
  const dlg = useUxDialog();
  const [rows, setRows] = useState([]);
  const [msg, setMsg] = useState("");
  const [day, setDay] = useState("");
  const [search, setSearch] = useState("");
  const [reviewOnly, setReviewOnly] = useState(false);
  // fix-co: printable order receipt (company header + logo)
  const [printOrder, setPrintOrder] = useState(null);
  const load = () => {
    const q = new URLSearchParams();
    if (day) q.set("day", day);
    if (search.trim()) q.set("q", search.trim());
    if (reviewOnly) q.set("review", "1");
    return api(`/api/online-orders${q.toString() ? `?${q}` : ""}`).then(setRows).catch((e) => setMsg(e.message));
  };
  useEffect(() => { load(); }, [day, reviewOnly]);
  const refunded = (row) => riyals((row.refunds || []).reduce((sum, r) => sum + toDirhams(r.total), 0));
  const resolve = (row, accept) =>
    api(`/api/online-orders/${row.id}/resolve-payment`, { method: "POST", body: { accept } }).then(load).catch((e) => setMsg(e.message));
  /** FR-76: the server asks the gateway; a paid result confirms through the webhook's checks. */
  const checkPayment = (row) =>
    api(`/api/online-orders/${row.id}/check-payment`, { method: "POST", body: {} })
      .then((r) => { setMsg(t("shop.checkPaymentResult", { status: r.gatewayStatus, outcome: r.outcome })); return load(); })
      .catch((e) => setMsg(e.message));
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <h1>{t("shop.staffOrders")}</h1>
      {msg ? <div role="status" className="card" style={{ padding: "8px 12px" }}>{msg}</div> : null}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          {t("shop.deliveryDay")}
          <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
        </label>
        <form onSubmit={(e) => { e.preventDefault(); load(); }}>
          <input placeholder={t("shop.searchReference")} aria-label={t("shop.searchReference")} value={search} onChange={(e) => setSearch(e.target.value)} />
        </form>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <input type="checkbox" checked={reviewOnly} onChange={(e) => setReviewOnly(e.target.checked)} /> {t("shop.reviewOnly")}
        </label>
      </div>
      {printOrder ? (
        <SimpleReceipt
          docKey="online-order-receipt"
          kind="order"
          title={t("co.orderReceipt")}
          reference={printOrder.reference || printOrder.id}
          date={printOrder.createdAt}
          facts={[
            [t("co.date"), printOrder.createdAt ? formatDateTime(printOrder.createdAt, locale) : "—"],
            [t("co.customer"), `${printOrder.customer?.name || "—"}${printOrder.customer?.phone ? ` · ${printOrder.customer.phone}` : ""}`, "", "customer"],
            [t("co.status"), `${statusLabel("order", printOrder.webStatus, locale)} · ${statusLabel("fulfillment", printOrder.fulfillment, locale)}`],
            printOrder.deliveryDate ? [t("shop.deliveryDay"), `${String(printOrder.deliveryDate).slice(0, 10)}${printOrder.deliveryAddress ? ` · ${printOrder.deliveryAddress}` : ""}`] : null,
            [t("co.paid"), `${Number(printOrder.amountPaid || 0).toFixed(2)} ${t("common.currency")}`, "", "payment"],
          ]}
          lines={(printOrder.items || []).map((it) => ({
            name: `${productDisplayName(it.product, locale)}${it.variant ? ` · ${locale === "en" ? it.variant.labelEn || it.variant.label : it.variant.label}` : ""}`,
            qty: it.product?.sellBy === "WEIGHT" ? `${(Number(it.quantity) / 1000).toFixed(3)} kg` : it.quantity,
            amount: it.subtotal,
          }))}
          total={printOrder.total}
          onClose={() => setPrintOrder(null)}
        />
      ) : null}
      {rows.map((row) => (
        <article key={row.id} className="card">
          <strong>{row.reference || row.id} · {row.customer?.name || "—"} · {statusLabel("order", row.webStatus, locale)} · {statusLabel("fulfillment", row.fulfillment, locale)}</strong>
          {row.createdAt ? <div>{formatDateTime(row.createdAt, locale)}</div> : null}
          <div>
            {Number(row.total).toFixed(2)} QAR
            {Number(row.amountPaid) > 0 ? ` · ${t("shop.paid")} ${Number(row.amountPaid).toFixed(2)}` : ""}
            {refunded(row) > 0 ? ` · ${t("shop.refunds")} ${refunded(row).toFixed(2)}` : ""}
          </div>
          {row.customer?.phone ? <div>{row.customer.phone}</div> : null}
          {/* What to prepare: the order lines. */}
          {(row.items || []).map((it) => (
            <div key={it.id} style={{ fontSize: 14 }}>
              {productDisplayName(it.product, locale)}
              {it.variant ? ` · ${locale === "en" ? it.variant.labelEn || it.variant.label : it.variant.label}` : ""}
              {" × "}
              {it.product?.sellBy === "WEIGHT" ? `${(Number(it.quantity) / 1000).toFixed(3)} kg` : it.quantity}
            </div>
          ))}
          {row.deliveryDate ? <div>{String(row.deliveryDate).slice(0, 10)} · {row.deliveryAddress}</div> : null}
          {row.fleetwizReference ? <div>FleetWiz {row.fleetwizReference} · {row.fleetwizStatus}</div> : null}
          {row.gatewayPaymentId && (row.webStatus === "PENDING_PAYMENT" || row.paymentReview) ? (
            <button type="button" onClick={() => checkPayment(row)}>{t("shop.checkPayment")}</button>
          ) : null}
          {row.paymentReview ? (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", color: "var(--danger, #b42318)" }}>
              <strong>{t("shop.paymentReview")}: {t(`shop.reviewReason.${row.paymentReviewReason || "AMOUNT_MISMATCH"}`)}</strong>
              {(row.payments || []).filter((p) => p.status === "REVIEW").map((p) => (
                <span key={p.id}>{Number(p.amount).toFixed(2)} QAR</span>
              ))}
              <button type="button" onClick={() => resolve(row, true)}>{t("shop.keepPayment")}</button>
              <button type="button" onClick={() => resolve(row, false)}>{t("shop.refundPayment")}</button>
            </div>
          ) : null}
          {row.gatewayPaymentId && Number(row.amountPaid) > refunded(row) ? (
            <button type="button" onClick={async () => {
              // One dialog: the amount (checked against what is still refundable) and, unless the order
              // is already cancelled, whether the goods go back to stock.
              const max = money2(toDirhams(row.amountPaid) - toDirhams(refunded(row)));
              const v = await dlg.form({
                title: t("dlg.refundTitle", { ref: row.reference || row.id }),
                fields: [
                  { name: "amount", type: "money", label: t("shop.refundAmount"), max, defaultValue: max },
                  ...(row.webStatus !== "CANCELLED" ? [{ name: "restock", type: "checkbox", label: t("dlg.restock"), defaultValue: false }] : []),
                ],
                confirmLabel: t("shop.refund"),
                danger: true,
                testId: "dlg-order-refund",
              });
              if (!v) return;
              const amount = v.amount;
              const restock = row.webStatus !== "CANCELLED" && Boolean(v.restock);
              api(`/api/online-orders/${row.id}/refund`, { method: "POST", body: { amount: Number(amount), restock } }).then(load).catch((e) => setMsg(e.message));
            }}>{t("shop.refund")}</button>
          ) : null}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" data-testid="order-print" onClick={() => setPrintOrder(row)}>{t("co.printReceipt")}</button>
            {row.fulfillment === "DELIVERY" && !["PENDING_PAYMENT", "CANCELLED"].includes(row.webStatus) ? (
              <button type="button" onClick={() => api(`/api/online-orders/${row.id}/dispatch`, { method: "POST", body: {} }).then(load).catch((e) => setMsg(e.message))}>FleetWiz</button>
            ) : null}
            {(NEXT[row.webStatus] || []).map((status) => (
              <button key={status} type="button" onClick={() => api(`/api/online-orders/${row.id}/status`, { method: "POST", body: { status } }).then(() => { setMsg(`${row.reference || ""} · ${statusLabel("order", status, locale)}`); return load(); }).catch((e) => setMsg(e.message))}>
                {statusLabel("order", status, locale)}
              </button>
            ))}
          </div>
        </article>
      ))}
      {dlg.element}
    </div>
  );
}
