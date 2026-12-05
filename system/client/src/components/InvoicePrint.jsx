import React from "react";
import { useI18n } from "../context/LanguageContext.jsx";
import { productDisplayName } from "../utils/productName.js";
import { riyals, toDirhams } from "../utils/money.js";
import { CompanyHeader } from "./docs/CompanyHeader.jsx";
import { ReceiptFooter, ReceiptHeaderLines } from "./docs/ReceiptParts.jsx";
import { receiptTitle, useReceiptSettings } from "../utils/receiptSettings.js";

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

/**
 * محتوى قابل للطباعة — يُعرض في نافذة الطباعة (window.print)
 *
 * fix-rcp: what is shown follows Settings → Receipt content (`settings` overrides the saved
 * settings: the live preview in that form). The defaults print the receipt as before.
 */
export function InvoicePrint({ sale, branchName, settings: override = null }) {
  const { t, locale } = useI18n();
  const rs = useReceiptSettings(override);
  if (!sale) return null;
  const loc = locale === "en" ? "en-US" : "ar-SA";
  const splits =
    sale.paymentMethod === "SPLIT" && Array.isArray(sale.paymentSplits)
      ? sale.paymentSplits
      : null;
  const linesSubtotal =
    sale.items ? riyals(sale.items.reduce((s, it) => s + toDirhams(it.subtotal), 0)) : Number(sale.total);
  const disc = Number(sale.discountAmount ?? 0);
  const offers = Number(sale.promotionDiscount ?? 0);
  const cur = t("common.currency");
  const saved = disc + offers;
  // Without the discount lines the subtotal is left out too, so the lines shown still add up.
  const showSubtotal = rs.showDiscounts || saved <= 0;
  /** Weight lines are stored in grams: print them as kg. */
  const qtyText = (it) => (it.product?.sellBy === "WEIGHT" ? `${(Number(it.quantity) / 1000).toFixed(3)} kg` : it.quantity);

  return (
    <div className="inv" data-testid="invoice-print">
      {/* fix-co: company block + logo on every receipt */}
      <CompanyHeader showLogo={rs.showLogo} />
      <ReceiptHeaderLines settings={rs} />
      <h2 className="inv-title" style={{ margin: "0 0 16px", fontSize: 22 }} data-testid="receipt-title">{receiptTitle(rs, "sale", locale, t("invoice.title"))}</h2>
      <div className="inv-meta" style={{ marginBottom: 12, fontSize: 13 }}>
        <div style={{ fontWeight: 700 }}>
          {branchName || sale.branch?.name || "—"}
        </div>
        <div>
          {t("invoice.date")} {new Date(sale.createdAt).toLocaleString(loc)}
        </div>
        <div>
          {t("invoice.id")} {sale.invoiceNumber || sale.id}
        </div>
        {rs.showCashier ? (
          <div data-testid="receipt-cashier">
            {t("invoice.cashier")}{" "}
            {locale === "en" && sale.user?.nameEn?.trim()
              ? sale.user.nameEn.trim()
              : sale.user?.name || "—"}
            {sale.user?.email ? ` (${sale.user.email})` : ""}
          </div>
        ) : null}
        {sale.deliveryAddress ? (
          <div>
            {t("invoice.deliveryAddress")}: {sale.deliveryAddress}
          </div>
        ) : null}
        {!rs.showPayments ? null : splits ? (
          <div data-testid="receipt-payment">
            <div>{t("invoice.payment")}</div>
            <ul style={{ margin: "4px 0 0", paddingInlineStart: 18, fontSize: 13 }}>
              {splits.map((row, idx) => (
                <li key={idx}>
                  {t(PAY_KEYS[row.method] || "payment.cash")}: {Number(row.amount).toFixed(2)} {t("common.currency")}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div data-testid="receipt-payment">
            {t("invoice.payment")} {t(PAY_KEYS[sale.paymentMethod] || "payment.cash")}
            {sale.paymentReference ? ` · ${sale.paymentReference}` : ""}
          </div>
        )}
        {sale.customer && rs.showCustomer ? (
          <div data-testid="receipt-customer">
            {t("invoice.customer")}{" "}
            {sale.customer.name}
            {sale.customer.phone ? ` — ${sale.customer.phone}` : ""}
          </div>
        ) : null}
        {sale.freeReason ? (
          <div>
            {t("so.freeReason")}: {sale.freeReason}
          </div>
        ) : null}
        {sale.paymentReference && rs.showPayments ? (
          <div>
            {t("so.reference")}: {sale.paymentReference}
          </div>
        ) : null}
        {sale.orderNote ? (
          <div>
            {t("invoice.orderNote")}: {sale.orderNote}
          </div>
        ) : null}
      </div>
      <table className="inv-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead>
          <tr style={{ borderBottom: "1px solid #ccc" }}>
            <th style={{ textAlign: "start", padding: 8 }}>{t("invoice.colProduct")}</th>
            <th style={{ padding: 8 }}>{t("invoice.colQty")}</th>
            <th style={{ textAlign: "end", padding: 8 }}>{t("invoice.colSubtotal")}</th>
          </tr>
        </thead>
        <tbody>
          {sale.items?.map((it) => (
            <tr key={it.id} style={{ borderBottom: "1px solid #eee" }}>
              <td style={{ padding: 8 }}>
                {productDisplayName(it.product, locale)}
                {rs.showSku && (it.variant?.sku || it.product?.sku) ? (
                  <div className="rcp-sku" data-testid="receipt-sku"><bdi dir="ltr">{t("rcp.sku")} {it.variant?.sku || it.product.sku}</bdi></div>
                ) : null}
              </td>
              <td style={{ padding: 8, textAlign: "center" }}>{qtyText(it)}</td>
              <td className="num" style={{ padding: 8 }}>{it.isFree ? t("so.free") : Number(it.subtotal).toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="inv-sums" style={{ marginTop: 12, fontSize: 14 }}>
        {showSubtotal ? (
          <div>
            {t("invoice.subtotal")} {linesSubtotal.toFixed(2)} {cur}
          </div>
        ) : null}
        {disc > 0 && rs.showDiscounts ? (
          <div data-testid="receipt-discount">
            {t("invoice.discount")} −{disc.toFixed(2)} {cur}
          </div>
        ) : null}
        {offers > 0 && rs.showDiscounts ? (
          <div data-testid="receipt-offers">
            {t("pos.offers")} −{offers.toFixed(2)} {cur}
          </div>
        ) : null}
      </div>
      <div className="inv-total" style={{ marginTop: 16, fontWeight: 800, fontSize: 16 }}>
        {t("invoice.total")} {Number(sale.total).toFixed(2)} {cur}
      </div>
      {Number(sale.amountDue ?? 0) > 0.001 ? (
        <div className="inv-due" style={{ marginTop: 10, fontSize: 14 }}>
          <div>
            {t("invoice.amountPaid")}: {Number(sale.amountPaid ?? sale.total).toFixed(2)} {cur}
          </div>
          <div style={{ fontWeight: 700 }}>
            {t("invoice.amountDueLine")}: {Number(sale.amountDue).toFixed(2)} {cur}
          </div>
        </div>
      ) : null}
      {rs.showSavings && saved > 0 ? (
        <div className="rcp-saved" data-testid="receipt-saved">{t("rcp.youSaved", { n: `${saved.toFixed(2)} ${cur}` })}</div>
      ) : null}
      <ReceiptFooter settings={rs} code={sale.invoiceNumber || sale.id} />
      {/* fix-hw: a little paper after the last line so the cutter never cuts through text */}
      <div className="inv-end" aria-hidden="true" />
    </div>
  );
}
