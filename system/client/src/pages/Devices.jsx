import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client.js";
import { useI18n } from "../context/LanguageContext.jsx";
import { usePrintSettings } from "../context/PrintSettingsContext.jsx";
import { useActiveBranchId } from "../context/BranchContext.jsx";
import { PRINT_PAPER_KEYS } from "../utils/printPaper.js";
import { printDocument } from "../utils/printDocument.js";
import { normalizeBarcode } from "../utils/barcode.js";
import { scanBeep, useBarcodeScanner } from "../hooks/useBarcodeScanner.js";
import { CompanyHeader } from "../components/docs/CompanyHeader.jsx";
import { DrawerSlip, OpenDrawerButton } from "../components/TillDrawer.jsx";
import { ReceiptFooter, ReceiptHeaderLines } from "../components/docs/ReceiptParts.jsx";
import { useReceiptSettings } from "../utils/receiptSettings.js";
import { getMessage } from "../i18n/translations.js";
import QuickSetupGuide from "../components/QuickSetupGuide.jsx";

/**
 * fix-hw: Settings → Devices & till setup (admin / supervisor). Test print (EN / AR), cash drawer
 * (no-sale slip), scanner test with keyboard-layout detection, screen / PWA facts, setup checklist.
 * docs/shop-hardware-setup.md has the full step-by-step guide.
 */

/** Test receipt in one language, whatever the screen language is. */
function TestReceipt({ lang }) {
  const tr = (key) => getMessage(lang, key);
  const rs = useReceiptSettings(); // fix-rcp: the test print shows the owner's header / footer too
  const now = new Date().toLocaleString(lang === "en" ? "en-GB" : "ar-QA", { timeZone: "Asia/Qatar" });
  return (
    <div className="inv" dir={lang === "ar" ? "rtl" : "ltr"} lang={lang} data-testid={`test-receipt-${lang}`}>
      <CompanyHeader showLogo={rs.showLogo} />
      <ReceiptHeaderLines settings={rs} locale={lang} />
      <h2 className="inv-title">{tr("hw.test.title")}</h2>
      <div className="inv-meta">
        <div><bdi>{now}</bdi></div>
        <div>{tr("hw.test.line")}</div>
        <div>{tr("hw.test.arabic")}</div>
      </div>
      <table className="inv-table">
        <thead>
          <tr>
            <th style={{ textAlign: "start" }}>{tr("invoice.colProduct")}</th>
            <th>{tr("invoice.colQty")}</th>
            <th className="num">{tr("invoice.colSubtotal")}</th>
          </tr>
        </thead>
        <tbody>
          <tr><td>{tr("hw.test.item1")}</td><td style={{ textAlign: "center" }}>2</td><td className="num">90.00</td></tr>
          <tr><td>{tr("hw.test.item2")}</td><td style={{ textAlign: "center" }}>1</td><td className="num">1,250.50</td></tr>
        </tbody>
      </table>
      <div className="inv-total">{tr("invoice.total")} 1,340.50 {tr("common.currency")}</div>
      <div className="inv-meta" style={{ marginTop: 6 }}>
        <div>{tr("hw.test.grey")}</div>
        <div>{tr("hw.test.check")}</div>
      </div>
      <ReceiptFooter settings={rs} code="TEST-0001" locale={lang} />
      <div style={{ textAlign: "center", fontWeight: 700, marginTop: 6 }}>{tr("hw.test.cut")}</div>
      <div className="inv-end" aria-hidden="true" />
    </div>
  );
}

function guessType(code) {
  if (/^\d{13}$/.test(code)) return "EAN-13";
  if (/^\d{12}$/.test(code)) return "UPC-A";
  if (/^\d{8}$/.test(code)) return "EAN-8 / UPC-E";
  if (/^[0-9A-Z\-. $/+%]+$/.test(code)) return "Code 39 / Code 128";
  return "Code 128";
}

export default function Devices() {
  const { t, locale } = useI18n();
  const { sizes, setSizes, classFor } = usePrintSettings();
  const branchId = useActiveBranchId();
  const [printing, setPrinting] = useState(null); // { kind: "test", lang } | { kind: "slip", slip }
  const [scans, setScans] = useState([]);
  const [box, setBox] = useState("");
  const [lastPage, setLastPage] = useState("");
  const [screenInfo, setScreenInfo] = useState(() => readScreen());

  useEffect(() => {
    const onResize = () => setScreenInfo(readScreen());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const doPrint = async (what) => {
    setPrinting(what);
    await printDocument({ delayMs: 250 });
    const el = document.querySelector("[data-print-page]");
    setLastPage(el?.dataset?.printPage || "");
  };

  const onScan = useCallback(async (code, info) => {
    const row = { code: normalizeBarcode(code), at: Date.now(), layoutDiffers: Boolean(info?.layoutDiffers), product: undefined };
    setScans((prev) => [row, ...prev].slice(0, 5));
    try {
      const list = await api(`/api/products?search=${encodeURIComponent(row.code)}&pageSize=5`);
      const arr = Array.isArray(list) ? list : list?.items || [];
      const hit = arr.find((p) => p.barcode === row.code || p.sku === row.code || (p.variants || []).some((v) => v.barcode === row.code || v.sku === row.code));
      scanBeep(Boolean(hit));
      setScans((prev) => prev.map((r) => (r.at === row.at ? { ...r, product: hit || null } : r)));
    } catch {
      setScans((prev) => prev.map((r) => (r.at === row.at ? { ...r, product: null } : r)));
    }
  }, []);
  useBarcodeScanner(onScan, true, { minInFieldLength: 4 });

  const last = scans[0];
  const productLabel = (p) => (locale === "en" && p?.nameEn) || p?.name || "";
  const yesNo = (v) => (v ? t("hw.screen.yes") : t("hw.screen.no"));

  return (
    <div className="hw-devices" style={{ display: "flex", flexDirection: "column", gap: 16, width: "100%" }}>
      <h1 style={{ margin: 0 }}>{t("hw.devices.title")}</h1>
      <p style={{ margin: 0, color: "var(--muted)", fontSize: 14 }}>{t("hw.devices.intro")}</p>

      {/* fix-rcp: the short setup guide (docs/shop-quick-setup.md) as collapsible steps */}
      <QuickSetupGuide />

      <section className="card hw-section" aria-labelledby="hw-printer">
        <h2 id="hw-printer">{t("hw.printer.title")}</h2>
        <label className="page-form-field">
          <span style={{ fontWeight: 700, color: "var(--text)" }}>{t("hw.printer.paper")}</span>
          <span style={{ fontSize: 12 }}>{t("hw.printer.paperHint")}</span>
          <select value={sizes.retail} onChange={(e) => setSizes({ retail: e.target.value })} aria-label={t("hw.printer.paper")} data-testid="hw-paper">
            {PRINT_PAPER_KEYS.map((k) => (
              <option key={k} value={k}>{t(`printPaper.size.${k}`)}</option>
            ))}
          </select>
        </label>
        <div className="hw-actions">
          <button type="button" className="btn-touch biz-primary" onClick={() => doPrint({ kind: "test", lang: "en" })} data-testid="hw-test-en">{t("hw.printer.testEn")}</button>
          <button type="button" className="btn-touch biz-primary" onClick={() => doPrint({ kind: "test", lang: "ar" })} data-testid="hw-test-ar">{t("hw.printer.testAr")}</button>
        </div>
        <p className="hw-note">{t("hw.printer.kiosk")}</p>
        {lastPage ? <p className="hw-note" data-testid="hw-last-page">{t("hw.printer.lastPage")}: <bdi dir="ltr">{lastPage.replace("x", " × ")} mm</bdi></p> : null}
      </section>

      <section className="card hw-section" aria-labelledby="hw-drawer">
        <h2 id="hw-drawer">{t("hw.drawerTest.title")}</h2>
        <p className="hw-note">{t("hw.drawerTest.hint")}</p>
        {branchId ? (
          <OpenDrawerButton branchId={branchId} onOpened={(slip) => doPrint({ kind: "slip", slip })} />
        ) : (
          <p role="alert">{t("hw.drawerTest.noLocation")}</p>
        )}
      </section>

      <section className="card hw-section" aria-labelledby="hw-scanner">
        <h2 id="hw-scanner">{t("hw.scanner.title")}</h2>
        <p className="hw-note">{t("hw.scanner.hint")}</p>
        <input
          className="hw-scan-box"
          value={box}
          onChange={(e) => setBox(e.target.value)}
          placeholder={t("hw.scanner.box")}
          aria-label={t("hw.scanner.box")}
          autoComplete="off"
          data-testid="hw-scan-box"
        />
        {last ? (
          <dl className="hw-scan-result" data-testid="hw-scan-result">
            <div><dt>{t("hw.scanner.code")}</dt><dd><bdi dir="ltr" data-testid="hw-scan-code">{last.code}</bdi></dd></div>
            <div><dt>{t("hw.scanner.length")}</dt><dd>{last.code.length}</dd></div>
            <div><dt>{t("hw.scanner.type")}</dt><dd>{guessType(last.code)}</dd></div>
            <div><dt>{t("hw.scanner.product")}</dt><dd>{last.product === undefined ? "…" : last.product ? productLabel(last.product) : t("hw.scanner.noProduct")}</dd></div>
            <div className="hw-span" data-testid="hw-scan-layout" data-layout={last.layoutDiffers ? "ar" : "ok"}>
              {last.layoutDiffers ? t("hw.scanner.layoutAr") : t("hw.scanner.layoutOk")}
            </div>
          </dl>
        ) : (
          <p className="hw-note">{t("hw.scanner.none")}</p>
        )}
        {scans.length > 1 ? (
          <ul className="hw-scan-list">
            {scans.slice(1).map((s) => <li key={s.at}><bdi dir="ltr">{s.code}</bdi></li>)}
          </ul>
        ) : null}
      </section>

      <section className="card hw-section" aria-labelledby="hw-screen">
        <h2 id="hw-screen">{t("hw.screen.title")}</h2>
        <dl className="hw-scan-result" data-testid="hw-screen">
          <div><dt>{t("hw.screen.viewport")}</dt><dd><bdi dir="ltr">{screenInfo.vw} × {screenInfo.vh}</bdi></dd></div>
          <div><dt>{t("hw.screen.screen")}</dt><dd><bdi dir="ltr">{screenInfo.sw} × {screenInfo.sh}</bdi></dd></div>
          <div><dt>{t("hw.screen.scale")}</dt><dd><bdi dir="ltr">{Math.round(screenInfo.dpr * 100)}%</bdi></dd></div>
          <div><dt>{t("hw.screen.touch")}</dt><dd>{yesNo(screenInfo.touch)}</dd></div>
          <div><dt>{t("hw.screen.installed")}</dt><dd data-testid="hw-installed">{yesNo(screenInfo.standalone)}</dd></div>
        </dl>
        {!screenInfo.standalone ? <p className="hw-note">{t("hw.screen.installHint")}</p> : null}
      </section>

      <section className="card hw-section" aria-labelledby="hw-check">
        <h2 id="hw-check">{t("hw.check.title")}</h2>
        <ol className="hw-checklist">
          {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <li key={n}>{t(`hw.check.${n}`)}</li>)}
        </ol>
        <p className="hw-note"><Link to="/pos">{t("nav.pos")}</Link></p>
      </section>

      <div className={`print-invoice ${classFor("retail")}`} style={{ position: "fixed", left: -99999, top: 0, width: 400 }} aria-hidden="true">
        {printing?.kind === "test" ? <TestReceipt lang={printing.lang} /> : null}
        {printing?.kind === "slip" ? <DrawerSlip slip={printing.slip} /> : null}
      </div>
    </div>
  );
}

function readScreen() {
  const mq = (q) => (typeof window.matchMedia === "function" ? window.matchMedia(q).matches : false);
  return {
    vw: window.innerWidth,
    vh: window.innerHeight,
    sw: window.screen?.width || 0,
    sh: window.screen?.height || 0,
    dpr: window.devicePixelRatio || 1,
    touch: (navigator.maxTouchPoints || 0) > 0,
    standalone: mq("(display-mode: standalone)") || mq("(display-mode: fullscreen)") || window.navigator.standalone === true,
  };
}
