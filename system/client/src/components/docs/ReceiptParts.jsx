import React, { useEffect, useMemo, useRef } from "react";
import JsBarcode from "jsbarcode";
import { useI18n } from "../../context/LanguageContext.jsx";
import { receiptLines, receiptText } from "../../utils/receiptSettings.js";
import { qrMatrix, qrSvgPath } from "../../utils/qrCode.js";

/**
 * fix-rcp: the parts of a receipt set in Settings → "Receipt content" (docs/testing/receipt-settings.md):
 * extra lines below the company block, and the footer (message, return / exchange policy, contact line,
 * barcode / QR of the receipt number). Nothing is drawn for empty settings, so the default receipt is
 * the receipt as it was before.
 */

/** Lines below the company block (VAT / TRN, opening hours, website / social). */
export function ReceiptHeaderLines({ settings, locale: forced }) {
  const { locale: ui } = useI18n();
  const lines = receiptLines(settings, "header", forced || ui);
  if (!lines.length) return null;
  return (
    <div className="rcp-head-lines" data-testid="receipt-header-lines">
      {lines.map((l, i) => <div key={i}><bdi>{l}</bdi></div>)}
    </div>
  );
}

/** Code 128 barcode of `value` as an SVG that scales to the receipt width. */
export function ReceiptBarcode({ value }) {
  const ref = useRef(null);
  useEffect(() => {
    const svg = ref.current;
    if (!svg || !value) return;
    try {
      JsBarcode(svg, value, { format: "CODE128", width: 2, height: 46, displayValue: true, fontSize: 16, margin: 0, background: "#ffffff", lineColor: "#000000" });
      const w = svg.getAttribute("width");
      const h = svg.getAttribute("height");
      if (w && h) {
        svg.setAttribute("viewBox", `0 0 ${parseFloat(w)} ${parseFloat(h)}`);
        svg.removeAttribute("width");
        svg.removeAttribute("height");
      }
    } catch {
      /* characters Code 128 cannot encode: no barcode */
    }
  }, [value]);
  return <svg ref={ref} className="rcp-barcode" role="img" aria-label={value} data-testid="receipt-barcode" data-value={value} />;
}

/** QR code of `value` (inline SVG, drawn at once — nothing to load before printing). */
export function ReceiptQr({ value }) {
  const m = useMemo(() => {
    try {
      return qrMatrix(value);
    } catch {
      return null;
    }
  }, [value]);
  if (!m) return null;
  const quiet = 2;
  const n = m.size + quiet * 2;
  return (
    <div className="rcp-qr-wrap">
      <svg className="rcp-qr" viewBox={`0 0 ${n} ${n}`} role="img" aria-label={value} data-testid="receipt-qr" data-value={value} data-version={m.version} data-mask={m.mask} shapeRendering="crispEdges">
        <rect width={n} height={n} fill="#fff" />
        <path d={qrSvgPath(m, quiet)} fill="#000" />
      </svg>
      <div className="rcp-qr-text"><bdi dir="ltr">{value}</bdi></div>
    </div>
  );
}

/** Footer: message, policy, contact line and the code of the receipt number (`code`). */
export function ReceiptFooter({ settings, code, locale: forced }) {
  const { locale: ui } = useI18n();
  const locale = forced || ui;
  const footer = receiptLines(settings, "footer", locale);
  const policy = receiptLines(settings, "policy", locale);
  const contact = receiptText(settings, "contact", locale);
  const kind = code ? settings?.receiptCode : "NONE";
  if (!footer.length && !policy.length && !contact && (!kind || kind === "NONE")) return null;
  return (
    <div className="rcp-foot" data-testid="receipt-footer">
      {footer.length ? (
        <div className="rcp-foot-msg" data-testid="receipt-footer-msg">{footer.map((l, i) => <div key={i}><bdi>{l}</bdi></div>)}</div>
      ) : null}
      {policy.length ? (
        <div className="rcp-foot-policy" data-testid="receipt-policy">{policy.map((l, i) => <div key={i}><bdi>{l}</bdi></div>)}</div>
      ) : null}
      {contact ? <div className="rcp-foot-contact" data-testid="receipt-contact">{contact.split("\n").map((l, i) => <div key={i}><bdi>{l}</bdi></div>)}</div> : null}
      {kind === "BARCODE" ? <ReceiptBarcode value={String(code)} /> : null}
      {kind === "QR" ? <ReceiptQr value={String(code)} /> : null}
    </div>
  );
}
