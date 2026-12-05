import React from "react";
import { useI18n } from "../context/LanguageContext.jsx";
import { branchDisplayName } from "../utils/displayLabels.js";
import { CompanyHeader } from "./docs/CompanyHeader.jsx";
import { ReceiptFooter, ReceiptHeaderLines } from "./docs/ReceiptParts.jsx";
import { receiptTitle, useReceiptSettings } from "../utils/receiptSettings.js";

const PAY_KEYS = {
  CASH: "payment.cash",
  CARD: "payment.card",
  ONLINE: "payment.online",
  SPLIT: "payment.split",
  ON_ACCOUNT: "payment.onAccount",
  ON_DELIVERY: "payment.onDelivery",
};

/**
 * Simple receipt for receivable collections (non-sale payments).
 */
export function PaymentReceiptPrint({ txn }) {
  const { t, locale } = useI18n();
  const rs = useReceiptSettings(); // fix-rcp: Settings → Receipt content
  if (!txn) return null;
  const loc = locale === "en" ? "en-US" : "ar-SA";

  return (
    <div>
      {/* fix-co: company block + logo on every receipt */}
      <CompanyHeader showLogo={rs.showLogo} />
      <ReceiptHeaderLines settings={rs} />
      <h2 style={{ margin: "0 0 16px", fontSize: 22 }} data-testid="receipt-title">{receiptTitle(rs, "account", locale, t("accounts.collectionReceipt"))}</h2>
      <div style={{ marginBottom: 12, fontSize: 13, lineHeight: 1.6 }}>
        <div style={{ fontWeight: 700 }}>
          {txn.branch ? branchDisplayName(txn.branch, locale) : "—"}
        </div>
        <div>
          {t("invoice.date")} {new Date(txn.createdAt).toLocaleString(loc)}
        </div>
        {rs.showPayments ? (
          <div>
            {t("invoice.payment")} {t(PAY_KEYS[txn.paymentMethod] || "payment.cash")}
          </div>
        ) : null}
        {txn.customer?.name && rs.showCustomer ? (
          <div>
            {t("invoice.customer")} {txn.customer.name}
          </div>
        ) : null}
        {txn.user?.name && rs.showCashier ? (
          <div>
            {t("invoice.cashier")} {txn.user.name}
          </div>
        ) : null}
        {txn.invoiceNumber ? (
          <div>
            {t("receivable.colSale")} {txn.invoiceNumber}
          </div>
        ) : null}
        {txn.note ? (
          <div>
            {t("receivable.note")}: {txn.note}
          </div>
        ) : null}
      </div>
      <div style={{ marginTop: 16, fontWeight: 800, fontSize: 18 }}>
        {t("invoice.total")} {Number(txn.amount ?? 0).toFixed(2)} {t("common.currency")}
      </div>
      {/* no receipt number is printed on a collection receipt, so no barcode / QR */}
      <ReceiptFooter settings={rs} code={null} />
    </div>
  );
}
