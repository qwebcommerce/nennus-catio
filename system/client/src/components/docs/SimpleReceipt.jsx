import React from "react";
import { useI18n } from "../../context/LanguageContext.jsx";
import { usePrintSettings } from "../../context/PrintSettingsContext.jsx";
import { DocFacts, DocFrame, DocHeader, money } from "./DocShared.jsx";

/**
 * fix-co: a small printable receipt for screens that had none (refund, online order, grooming
 * booking, stock transfer, van return). Same frame and company header as every other document;
 * printed on the "Retail" paper size from Settings → Print (A4 … 80 / 58 mm thermal).
 *
 *   facts: [[label, value], …]   lines: [{ name, qty, amount }]   total: number (riyals) or null
 */
export function SimpleReceipt({ docKey, title, reference, date, facts = [], lines = [], total = null, note = "", onClose, paper = "retail" }) {
  const { t } = useI18n();
  const { sizes, classFor } = usePrintSettings();
  const thermal = /thermal/.test(sizes[paper] || "");
  const withAmounts = lines.some((l) => l.amount != null);
  return (
    <DocFrame docKey={docKey} onClose={onClose} paperClass={thermal ? classFor(paper) : ""}>
      <DocHeader title={title} reference={reference} date={date} />
      <DocFacts rows={facts} />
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
    </DocFrame>
  );
}

export default SimpleReceipt;
