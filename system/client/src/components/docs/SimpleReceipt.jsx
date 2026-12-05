import React from "react";
import { useI18n } from "../../context/LanguageContext.jsx";
import { usePrintSettings } from "../../context/PrintSettingsContext.jsx";
import { DocFacts, DocFrame, DocHeader, money } from "./DocShared.jsx";
import { ReceiptFooter, ReceiptHeaderLines } from "./ReceiptParts.jsx";
import { receiptTitle, useReceiptSettings } from "../../utils/receiptSettings.js";

/**
 * fix-co: a small printable receipt for screens that had none (refund, online order, grooming
 * booking, stock transfer, van return). Same frame and company header as every other document;
 * printed on the "Retail" paper size from Settings → Print (A4 … 80 / 58 mm thermal).
 *
 *   facts: [[label, value, testId?, role?], …]   lines: [{ name, qty, amount }]   total: number (riyals) or null
 *
 * fix-rcp: Settings → Receipt content — `kind` (refund, order, booking, transfer, vanReturn) picks the
 * title the owner may have changed; facts with role "cashier" / "customer" / "payment" follow the
 * show toggles; extra header lines, footer and the barcode / QR of `reference` are added.
 */
export function SimpleReceipt({ docKey, kind = "", title, reference, date, facts = [], lines = [], total = null, note = "", onClose, paper = "retail" }) {
  const { t, locale } = useI18n();
  const rs = useReceiptSettings();
  const shown = { cashier: rs.showCashier, customer: rs.showCustomer, payment: rs.showPayments };
  const rows = facts.filter((f) => f && (!f[3] || shown[f[3]] !== false));
  const { sizes, classFor } = usePrintSettings();
  const thermal = /thermal/.test(sizes[paper] || "");
  const withAmounts = lines.some((l) => l.amount != null);
  return (
    <DocFrame docKey={docKey} onClose={onClose} paperClass={thermal ? classFor(paper) : ""}>
      <DocHeader title={kind ? receiptTitle(rs, kind, locale, title) : title} reference={reference} date={date} showLogo={rs.showLogo} below={<ReceiptHeaderLines settings={rs} />} />
      <DocFacts rows={rows} />
      {lines.length ? (
        <table className="fd-table">
          <thead>
            <tr>
              <th>{t("co.item")}</th>
              <th className="num">{t("co.qty")}</th>
              {withAmounts ? <th className="num">{t("co.amount")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>{l.name}</td>
                <td className="num">{l.qty}</td>
                {withAmounts ? <td className="num">{l.amount != null ? money(l.amount) : ""}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {total != null ? (
        <div className="rg-doc-sum">
          <div className="rg-doc-total"><span>{t("co.total")}</span><span data-testid="doc-total">{money(total)} {t("common.currency")}</span></div>
        </div>
      ) : null}
      {note ? <p className="rg-doc-small">{t("co.note")}: {note}</p> : null}
      <ReceiptFooter settings={rs} code={reference} />
    </DocFrame>
  );
}

export default SimpleReceipt;
