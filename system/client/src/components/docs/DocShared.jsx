import React, { useEffect, useRef, useState } from "react";
import { api, editErrorMessage } from "../../api/client.js";
import { useI18n } from "../../context/LanguageContext.jsx";
import { formatDate, formatDateTime } from "../../utils/qatarDate.js";
import { statusLabel } from "../../utils/statusLabels.js";
import { printDocument } from "../../utils/printDocument.js";
import { usePrintSettings } from "../../context/PrintSettingsContext.jsx";
import { CompanyHeader } from "./CompanyHeader.jsx";

/**
 * fix-rg: pieces shared by the printable documents (purchase order, status sheet / goods received,
 * supplier payment voucher, sales-order receipt and delivery note) and the payment / delivery badges.
 * A document is a `print-invoice` block: the print CSS (index.css, @media print) shows only it.
 */

export const money = (n) => Number(n || 0).toFixed(2);

export function dayText(day, locale) {
  return day ? formatDate(`${String(day).slice(0, 10)}T12:00:00Z`, locale) : "—";
}

export function personName(p, locale) {
  if (!p) return "—";
  return (locale === "en" ? p.nameEn || p.name : p.name || p.nameEn) || "—";
}

export function methodLabel(method, locale) {
  return statusLabel("payment", method, locale);
}

/** Item name in the UI language, or both languages ("Arabic / English") when `both`. */
export function itemName(l, locale, both = false) {
  const ar = `${l.productName || ""}${l.variant ? ` (${l.variant})` : ""}`;
  const en = `${l.productNameEn || l.productName || ""}${l.variantEn ? ` (${l.variantEn})` : ""}`;
  if (both) return ar === en ? en : locale === "en" ? `${en} / ${ar}` : `${ar} / ${en}`;
  return locale === "en" ? en : ar;
}

/** Quantity with its unit: weight goods are stored in grams and printed in kg. */
export function qtyText(l, n, t) {
  if (l.sellBy === "WEIGHT") return `${(Number(n || 0) / 1000).toFixed(3)} ${t("so.kg")}`;
  return String(n ?? 0);
}

/**
 * Company block (fix-co: the company profile — logo, name, address, contact; components/docs/CompanyHeader.jsx),
 * title, reference and the printed-on time. `business` is the profile copy a document API sent along.
 */
export function DocHeader({ title, reference, business, date, showLogo = true, below = null }) {
  const { t, locale } = useI18n();
  return (
    <header className="rg-doc-head">
      <div className="rg-doc-biz">
        <CompanyHeader profile={business} showLogo={showLogo} />
        {/* fix-rcp: receipts add the extra header lines from Settings → Receipt content */}
        {below}
      </div>
      <div className="rg-doc-title">
        <h2 data-testid="receipt-title">{title}</h2>
        {reference ? <div className="rg-doc-ref" data-testid="doc-ref">{reference}</div> : null}
        {date ? <div>{t("doc.date")}: {formatDate(date, locale)}</div> : null}
        <div className="rg-doc-small">{t("doc.printedOn")} {formatDateTime(new Date(), locale)}</div>
      </div>
    </header>
  );
}

/**
 * The document with its toolbar (print, close, extra tools). Only one document is open per screen so
 * printing never mixes two. `docKey` goes to data-doc for tests and print checks.
 */
/**
 * While a document is open, printing shows only it: its ancestors are marked `rg-print-path` and the
 * body `rg-doc-open`; the print CSS hides everything else with display:none (no blank pages left by
 * hidden content), and the document flows from the top of the page at A4 width (or the phone's).
 */
export function usePrintOnly() {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const marked = [];
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      n.classList.add("rg-print-path");
      marked.push(n);
    }
    document.body.classList.add("rg-doc-open");
    return () => {
      marked.forEach((n) => n.classList.remove("rg-print-path"));
      if (!document.querySelector(".rg-doc-live")) document.body.classList.remove("rg-doc-open");
    };
  });
  return ref;
}

/**
 * fix-rx: the paper classes of a document printed with the size set for `paper` in Settings → Print
 * ("retail", "other"): on 80 / 58 mm thermal paper the document becomes a receipt column
 * ("rg-doc--thermal print-paper--thermal80"); on A4 / A5 / Letter nothing changes ("").
 */
export function useDocPaper(paper) {
  const { sizes, classFor } = usePrintSettings();
  if (!paper || !/thermal/.test(sizes[paper] || "")) return "";
  return `rg-doc--thermal ${classFor(paper)}`;
}

export function DocFrame({ docKey, onClose, tools = null, error = "", loading = false, paperClass = "", paper = null, children }) {
  const { t } = useI18n();
  const ref = usePrintOnly();
  // fix-rx: receipts (sales-order receipt / delivery note, supplier voucher …) follow the paper size of `paper`.
  const fromPaper = useDocPaper(paperClass ? null : paper);
  const paperCls = paperClass ? ` rg-doc--thermal ${paperClass}` : fromPaper ? ` ${fromPaper}` : "";
  return (
    <section className="rg-doc-wrap" aria-label={docKey}>
      <div className="biz-actions rg-doc-tools">
        <button type="button" className="btn-touch biz-primary" onClick={() => printDocument()} disabled={loading || !!error}>{t("doc.print")}</button>
        {tools}
        <button type="button" className="btn-touch" onClick={onClose}>{t("doc.close")}</button>
      </div>
      {error ? <div role="alert" className="fd-alert">{error}</div> : null}
      {loading && !error ? <div className="card">{t("doc.loading")}</div> : null}
      {!loading && !error ? (
        <div ref={ref} className={`print-invoice biz-print-doc rg-doc rg-doc-live${paperCls}`} data-doc={docKey}>
          {children}
        </div>
      ) : null}
    </section>
  );
}

/** Loads one document's data; errors come back in both languages through editErrorMessage. */
export function useDocData(path) {
  const { t } = useI18n();
  const [state, setState] = useState({ data: null, error: "" });
  useEffect(() => {
    let alive = true;
    setState({ data: null, error: "" });
    api(path)
      .then((data) => alive && setState({ data, error: "" }))
      .catch((e) => alive && setState({ data: null, error: editErrorMessage(e, t) || e.message }));
    return () => {
      alive = false;
    };
  }, [path]);
  return state;
}

/** Two-column label / value rows. */
export function DocFacts({ rows }) {
  return (
    <dl className="rg-doc-facts">
      {rows.filter(Boolean).map(([label, value, testId]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd data-testid={testId || undefined}>{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function SignLines({ labels }) {
  return (
    <div className="rg-sign">
      {labels.map((l) => <div key={l}>{l}</div>)}
    </div>
  );
}

const PAY_TONE = { PAID: "ok", PART_PAID: "warn", UNPAID: "" };
const DEL_TONE = { DELIVERED: "ok", PART_DELIVERED: "warn", NOT_DELIVERED: "" };

/**
 * The two statuses side by side: payment (Unpaid / Partly paid / Paid, + awaiting confirmation) and
 * delivery (Not / Partly / Delivered; "received" for purchase orders), and a warning badge when one
 * side is ahead (paid, not delivered / delivered, not paid).
 */
export function StatusPair({ pair, po = false, amounts = false }) {
  const { t } = useI18n();
  if (!pair) return null;
  const awaiting = Number(pair.awaiting || 0);
  const ahead = pair.situation === "PAID_NOT_DELIVERED" || pair.situation === "DELIVERED_NOT_PAID";
  const cls = (tone) => `biz-badge rg-badge${tone ? ` biz-badge--${tone}` : ""}`;
  return (
    <span className="rg-pair">
      <span className={cls(PAY_TONE[pair.paymentState])} data-testid="st-pay" data-state={pair.paymentState}>
        {t("st.payment")}: {t(`st.pay.${pair.paymentState}`)}
      </span>
      {awaiting > 0 ? (
        <span className={cls("warn")} data-testid="st-await">{t("st.awaitingAmount", { n: money(awaiting) })}</span>
      ) : null}
      <span className={cls(DEL_TONE[pair.deliveryState])} data-testid="st-del" data-state={pair.deliveryState}>
        {t(po ? "st.receipt" : "st.delivery")}: {t(`${po ? "st.rcv" : "st.del"}.${pair.deliveryState}`)}
      </span>
      {ahead ? (
        <span className={cls("bad")} data-testid="st-sit" data-state={pair.situation}>
          {amounts
            ? pair.situation === "PAID_NOT_DELIVERED"
              ? t(po ? "st.paidAheadPo" : "st.paidAhead", { n: money(pair.paidAhead) })
              : t(po ? "st.receivedUnpaid" : "st.deliveredUnpaid", { n: money(pair.deliveredUnpaid) })
            : t(`${po ? "st.sitPo" : "st.sit"}.${pair.situation}`)}
        </span>
      ) : null}
    </span>
  );
}

/** List filters: payment, delivery (receipt) and situation; values go to ?payment= &delivery= &situation=. */
export function StatusFilters({ value, onChange, po = false }) {
  const { t } = useI18n();
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  return (
    <>
      <label>
        <span>{t("st.sit.label")}</span>
        <select value={value.situation || ""} onChange={set("situation")} aria-label={t("st.sit.label")}>
          <option value="">{t("st.filterAll")}</option>
          {["PAID_NOT_DELIVERED", "DELIVERED_NOT_PAID", "PARTIAL", "OPEN", "SETTLED"].map((s) => (
            <option key={s} value={s}>{t(`${po ? "st.sitPo" : "st.sit"}.${s}`)}</option>
          ))}
        </select>
      </label>
      <label>
        <span>{t("st.filterPayment")}</span>
        <select value={value.payment || ""} onChange={set("payment")} aria-label={t("st.filterPayment")}>
          <option value="">{t("st.filterAll")}</option>
          {["UNPAID", "PART_PAID", "PAID", ...(po ? [] : ["AWAITING"])].map((s) => <option key={s} value={s}>{t(`st.pay.${s}`)}</option>)}
        </select>
      </label>
      <label>
        <span>{t(po ? "st.filterReceipt" : "st.filterDelivery")}</span>
        <select value={value.delivery || ""} onChange={set("delivery")} aria-label={t(po ? "st.filterReceipt" : "st.filterDelivery")}>
          <option value="">{t("st.filterAll")}</option>
          {["NOT_DELIVERED", "PART_DELIVERED", "DELIVERED"].map((s) => <option key={s} value={s}>{t(`${po ? "st.rcv" : "st.del"}.${s}`)}</option>)}
        </select>
      </label>
    </>
  );
}

export function statusQuery(value) {
  const qs = new URLSearchParams();
  for (const k of ["payment", "delivery", "situation"]) if (value?.[k]) qs.set(k, value[k]);
  return qs.toString();
}
