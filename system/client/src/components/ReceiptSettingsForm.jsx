import React, { useEffect, useMemo, useState } from "react";
import { api, editErrorMessage, isStaleEdit } from "../api/client.js";
import { LocaleOverride, useI18n } from "../context/LanguageContext.jsx";
import { usePrintSettings } from "../context/PrintSettingsContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import { PRINT_PAPER_KEYS, isThermalPaper, printPaperClass } from "../utils/printPaper.js";
import { DEFAULT_RECEIPT, RECEIPT_TITLE_KINDS, setReceiptSettings } from "../utils/receiptSettings.js";
import { InvoicePrint } from "./InvoicePrint.jsx";
import { getMessage } from "../i18n/translations.js";

/**
 * fix-rcp: Settings → "Receipt content" (docs/testing/receipt-settings.md). Extra header lines, footer
 * message, return / exchange policy, contact line (EN / AR), what is shown on the receipt, the code of
 * the receipt number, the receipt titles, and the receipt paper of this terminal (the same setting as
 * Settings → Print → Retail, not a copy). Live preview on the receipt paper and on A4.
 * Settings → edit only; NFR-13 version; audited as RECEIPT_SETTINGS_UPDATE.
 */
const TEXTS = [
  ["header", 300, 5],
  ["footer", 300, 4],
  ["policy", 600, 8],
  ["contact", 160, 2],
];
const TOGGLES = ["showLogo", "showCashier", "showCustomer", "showPayments", "showSku", "showDiscounts", "showSavings"];
/** Built-in title of each receipt kind (translation key). */
const TITLE_KEYS = {
  sale: "invoice.title",
  refund: "co.refundReceipt",
  account: "accounts.collectionReceipt",
  order: "co.orderReceipt",
  booking: "co.bookingReceipt",
  transfer: "co.transferNote",
  vanReturn: "co.vanReturnNote",
  drawer: "hw.drawer.slipTitle",
};

function formOf(s) {
  const f = {};
  for (const [k] of TEXTS) {
    f[`${k}En`] = s?.[`${k}En`] || "";
    f[`${k}Ar`] = s?.[`${k}Ar`] || "";
  }
  for (const k of TOGGLES) f[k] = s ? Boolean(s[k]) : DEFAULT_RECEIPT[k];
  f.receiptCode = s?.receiptCode || "NONE";
  f.titles = Object.fromEntries(RECEIPT_TITLE_KINDS.map((k) => [k, { en: s?.titles?.[k]?.en || "", ar: s?.titles?.[k]?.ar || "" }]));
  return f;
}

/** Example sale for the preview: 3 lines (one with SKU), a discount and an offer, a customer. */
function sampleSale(locale) {
  const en = locale === "en";
  const items = [
    { id: "p1", product: { name: "طعام قطط مجفف 2 كغ", nameEn: "Dry cat food 2 kg", sku: "CF-2000", sellBy: "PIECE" }, quantity: 2, subtotal: 90 },
    { id: "p2", product: { name: "رمل قطط 10 لتر", nameEn: "Cat litter 10 L", sku: "CL-10", sellBy: "PIECE" }, quantity: 1, subtotal: 35 },
    { id: "p3", product: { name: "لعبة ريشة", nameEn: "Feather toy", sku: "TOY-7", sellBy: "PIECE" }, quantity: 1, subtotal: 12.5 },
  ];
  return {
    id: "sample",
    invoiceNumber: "INV-000123",
    createdAt: new Date().toISOString(),
    branch: { name: "الفرع الرئيسي", nameEn: "Main branch" },
    user: { name: "أحمد", nameEn: "Ahmed", email: "" },
    customer: { name: en ? "Sara" : "سارة", phone: "+974 5555 1234" },
    paymentMethod: "CASH",
    items,
    discountAmount: 5,
    promotionDiscount: 2.5,
    total: 130,
    amountPaid: 130,
    amountDue: 0,
  };
}

export default function ReceiptSettingsForm() {
  const { t, locale } = useI18n();
  const { showToast } = useToast();
  const { sizes, setSizes } = usePrintSettings();
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(formOf(null));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [previewLang, setPreviewLang] = useState(locale);

  const apply = (s) => {
    setSaved(s);
    setForm(formOf(s));
    setReceiptSettings(s);
  };
  const reload = () => api("/api/receipt-settings").then(apply);

  useEffect(() => {
    reload().catch((e) => setError(editErrorMessage(e, t)));
  }, []);
  useEffect(() => setPreviewLang(locale), [locale]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setTitle = (kind, lang, v) => setForm((f) => ({ ...f, titles: { ...f.titles, [kind]: { ...f.titles[kind], [lang]: v } } }));

  const save = async (e) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      apply(await api("/api/receipt-settings", { method: "PATCH", body: { ...form, version: saved?.version } }));
      showToast(t("rcp.saved"), "success");
    } catch (err) {
      setError(editErrorMessage(err, t));
      if (isStaleEdit(err)) await reload().catch(() => null);
    } finally {
      setBusy(false);
    }
  };

  const preview = useMemo(() => ({ ...DEFAULT_RECEIPT, ...form }), [form]);
  const sale = useMemo(() => sampleSale(previewLang), [previewLang]);
  const retail = sizes.retail;
  const thermalClass = printPaperClass(isThermalPaper(retail) ? retail : "thermal80");

  if (!saved) {
    return (
      <section className="settings-card" aria-labelledby="rcp-heading" data-testid="receipt-settings">
        <h2 id="rcp-heading">{t("rcp.title")}</h2>
        {error ? <div role="alert" className="fd-alert">{error}</div> : <p>{t("common.loading")}</p>}
      </section>
    );
  }

  return (
    <section className="settings-card rcp-settings" aria-labelledby="rcp-heading" data-testid="receipt-settings">
      <h2 id="rcp-heading">{t("rcp.title")}</h2>
      <p>{t("rcp.intro")}</p>
      {error ? <div role="alert" className="fd-alert" data-testid="rcp-error">{error}</div> : null}
      <form onSubmit={save}>
        {TEXTS.map(([k, max, lines]) => (
          <div key={k}>
            <h3 className="rcp-sub">{t(`rcp.${k}`)}</h3>
            <p className="rcp-hint">{t(`rcp.${k}Hint`, { n: lines })}</p>
            <div className="rcp-pairs">
              {["En", "Ar"].map((lang) => (
                <label key={lang}>
                  <span>{t(lang === "En" ? "rcp.english" : "rcp.arabic")}</span>
                  <textarea
                    name={`rcp-${k}${lang}`}
                    data-testid={`rcp-${k}${lang}`}
                    value={form[`${k}${lang}`]}
                    maxLength={max}
                    rows={Math.min(lines, 4)}
                    dir={lang === "Ar" ? "rtl" : "ltr"}
                    placeholder={t(`rcp.${k}Example${lang}`)}
                    onChange={(e) => set(`${k}${lang}`, e.target.value)}
                  />
                </label>
              ))}
            </div>
          </div>
        ))}
        <p className="rcp-hint">{t("rcp.fallbackHint")}</p>

        <h3 className="rcp-sub">{t("rcp.show")}</h3>
        <div className="rcp-toggles">
          {TOGGLES.map((k) => (
            <label key={k}>
              <input type="checkbox" data-testid={`rcp-${k}`} checked={form[k]} onChange={(e) => set(k, e.target.checked)} />
              <span>{t(`rcp.${k}`)}</span>
            </label>
          ))}
        </div>
        <div className="rcp-select-row">
          <label>
            <span>{t("rcp.code")}</span>
            <select value={form.receiptCode} data-testid="rcp-receiptCode" onChange={(e) => set("receiptCode", e.target.value)}>
              {["NONE", "BARCODE", "QR"].map((c) => <option key={c} value={c}>{t(`rcp.code.${c}`)}</option>)}
            </select>
          </label>
          <label>
            <span>{t("rcp.paper")}</span>
            <select value={retail} data-testid="rcp-paper" onChange={(e) => setSizes({ retail: e.target.value })}>
              {PRINT_PAPER_KEYS.map((k) => <option key={k} value={k}>{t(`printPaper.size.${k}`)}</option>)}
            </select>
            <small className="rcp-hint">{t("rcp.paperHint")}</small>
          </label>
        </div>

        <h3 className="rcp-sub">{t("rcp.titles")}</h3>
        <p className="rcp-hint">{t("rcp.titlesHint")}</p>
        <div className="rcp-titles-wrap">
          <table className="rcp-titles">
            <thead>
              <tr><th>{t("rcp.titleKind")}</th><th>{t("rcp.english")}</th><th>{t("rcp.arabic")}</th></tr>
            </thead>
            <tbody>
              {RECEIPT_TITLE_KINDS.map((kind) => (
                <tr key={kind}>
                  <td>{t(`rcp.kind.${kind}`)}</td>
                  <td>
                    <input dir="ltr" maxLength={60} data-testid={`rcp-title-${kind}-en`} aria-label={`${t(`rcp.kind.${kind}`)} — ${t("rcp.english")}`} value={form.titles[kind].en} placeholder={getDefaultTitle(kind, "en")} onChange={(e) => setTitle(kind, "en", e.target.value)} />
                  </td>
                  <td>
                    <input dir="rtl" maxLength={60} data-testid={`rcp-title-${kind}-ar`} aria-label={`${t(`rcp.kind.${kind}`)} — ${t("rcp.arabic")}`} value={form.titles[kind].ar} placeholder={getDefaultTitle(kind, "ar")} onChange={(e) => setTitle(kind, "ar", e.target.value)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="rcp-actions">
          <button type="submit" className="btn-touch biz-primary" disabled={busy} data-testid="rcp-save">{t("rcp.save")}</button>
          <button type="button" className="btn-touch" disabled={busy} data-testid="rcp-defaults" onClick={() => setForm(formOf(null))}>{t("rcp.defaults")}</button>
        </div>
      </form>

      <h3 className="rcp-sub">{t("rcp.preview")}</h3>
      <div className="rcp-select-row">
        <label>
          <span>{t("rcp.previewLang")}</span>
          <select value={previewLang} data-testid="rcp-preview-lang" onChange={(e) => setPreviewLang(e.target.value)}>
            <option value="en">English</option>
            <option value="ar">العربية</option>
          </select>
        </label>
      </div>
      <LocaleOverride locale={previewLang}>
        <div className="rcp-previews" data-print-preview="1">
          <figure>
            <figcaption>{t(retail === "thermal58" ? "rcp.preview58" : "rcp.preview80")}</figcaption>
            <div className="rcp-preview-box" dir={previewLang === "ar" ? "rtl" : "ltr"} lang={previewLang}>
              <div className={`print-invoice ${thermalClass}`} data-testid="rcp-preview-thermal">
                <InvoicePrint sale={sale} branchName={previewLang === "en" ? sale.branch.nameEn : sale.branch.name} settings={preview} />
              </div>
            </div>
          </figure>
          <figure className="rcp-preview-a4">
            <figcaption>{t("rcp.previewA4")}</figcaption>
            <div className="rcp-preview-box" dir={previewLang === "ar" ? "rtl" : "ltr"} lang={previewLang}>
              <div className="print-invoice print-paper--a4" data-testid="rcp-preview-a4">
                <InvoicePrint sale={sale} branchName={previewLang === "en" ? sale.branch.nameEn : sale.branch.name} settings={preview} />
              </div>
            </div>
          </figure>
        </div>
      </LocaleOverride>
    </section>
  );
}

/** Placeholder: the built-in title in that language (what prints while the box is empty). */
function getDefaultTitle(kind, lang) {
  return getMessage(lang, TITLE_KEYS[kind]);
}
