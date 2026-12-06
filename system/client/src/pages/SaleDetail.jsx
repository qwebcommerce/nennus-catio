import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, isStaleEdit } from "../api/client.js";
import { InvoicePrint } from "../components/InvoicePrint.jsx";
import { ProofUpload, proofNeeded } from "../components/BizShared.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import { usePrintSettings } from "../context/PrintSettingsContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import useUxDialog from "../components/useUxDialog.jsx";
import { apiErrorMessage } from "../utils/apiError.js";
import { formatDateTime } from "../utils/qatarDate.js";
import { printDocument } from "../utils/printDocument.js";
import { branchDisplayName } from "../utils/displayLabels.js";
import { productDisplayName } from "../utils/productName.js";
import { lineDirhams, money2, toDirhams } from "../utils/money.js";
import { StatusBadges, payLabel, personName, useNarrow, money, openSaleReturn, voidSaleFlow } from "../components/salesHistory/shared.jsx";
import "../components/salesHistory/SalesHistory.css";

/**
 * fix-sh: one sale on its own page (/sales/:id): customer and contact, location, cashier, totals
 * and due, every line (searchable, paged — copes with hundreds of lines), payments, returns,
 * money given back, the change history, print / reprint, and the actions (Sale return, Edit,
 * Delete, Receive due payment) for staff who have the right.
 */
const LINES_PAGE = 50;

function variantLabel(it, locale) {
  if (!it.variant) return "";
  return ` · ${locale === "en" ? it.variant.labelEn || it.variant.label : it.variant.label}`;
}

function qtyText(qty, sellBy) {
  return sellBy === "WEIGHT" ? `${qty} g` : String(qty);
}

/** Product / customer search box with a drop-down list. */
function Picker({ placeholder, search, render, onPick, testId }) {
  const [text, setText] = useState("");
  const [list, setList] = useState([]);
  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) {
      setList([]);
      return undefined;
    }
    let off = false;
    const h = setTimeout(() => {
      search(q).then((rows) => !off && setList(rows || [])).catch(() => !off && setList([]));
    }, 250);
    return () => {
      off = true;
      clearTimeout(h);
    };
  }, [text, search]);
  return (
    <div className="sd-picker">
      <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} data-testid={testId} />
      {list.length ? (
        <div className="sd-picker__list" role="listbox">
          {list.map((row) => (
            <button
              key={row.key}
              type="button"
              role="option"
              aria-selected="false"
              onClick={() => {
                onPick(row);
                setText("");
                setList([]);
              }}
            >
              {render(row)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function EditPanel({ data, t, locale, onDone, onCancel, dlg, showToast }) {
  const sale = data.sale;
  const [lines, setLines] = useState(() =>
    sale.items.map((it) => ({
      key: it.id,
      id: it.id,
      productId: it.productId,
      variantId: it.variantId || null,
      name: `${productDisplayName(it.product, locale)}${variantLabel(it, locale)}`,
      sellBy: it.product?.sellBy,
      isFree: it.isFree,
      quantity: String(it.quantity),
      unitPrice: money(it.unitPrice),
      orig: { quantity: String(it.quantity), unitPrice: money(it.unitPrice), discount: toDirhams(it.discountAmount) },
    })),
  );
  const [customer, setCustomer] = useState(sale.customer ? { id: sale.customer.id, name: sale.customer.name, phone: sale.customer.phone } : null);
  const [note, setNote] = useState(sale.orderNote || "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const searchProducts = useCallback(
    async (q) => {
      const rows = await api(`/api/products?branchId=${encodeURIComponent(sale.branchId)}&search=${encodeURIComponent(q)}&pageSize=20`);
      const list = Array.isArray(rows) ? rows : rows?.items || rows?.rows || [];
      const out = [];
      for (const p of list) {
        if (p.isActive === false) continue;
        const active = (p.variants || []).filter((v) => v.isActive !== false);
        if (p.variants?.length) {
          for (const v of active) out.push({ key: `${p.id}:${v.id}`, productId: p.id, variantId: v.id, name: `${productDisplayName(p, locale)} · ${locale === "en" ? v.labelEn || v.label : v.label}`, price: v.price, sellBy: p.sellBy });
        } else out.push({ key: p.id, productId: p.id, variantId: null, name: productDisplayName(p, locale), price: p.price, sellBy: p.sellBy, sku: p.sku });
      }
      return out.slice(0, 20);
    },
    [sale.branchId, locale],
  );
  const searchCustomers = useCallback(async (q) => {
    const rows = await api(`/api/customers?q=${encodeURIComponent(q)}`);
    return (Array.isArray(rows) ? rows : []).slice(0, 20).map((c) => ({ key: c.id, id: c.id, name: c.name, phone: c.phone }));
  }, []);

  const total = useMemo(() => {
    let goods = 0;
    let offers = 0;
    for (const l of lines) {
      if (l.isFree) continue;
      goods += lineDirhams(l.unitPrice, l.quantity, l.sellBy);
      if (l.id && l.quantity === l.orig.quantity && toDirhams(l.unitPrice) === toDirhams(l.orig.unitPrice)) offers += l.orig.discount;
    }
    const manual = Math.min(toDirhams(sale.discountAmount), Math.max(0, goods - offers));
    return Math.max(0, goods - offers - manual) + toDirhams(sale.deliveryFee);
  }, [lines, sale.discountAmount, sale.deliveryFee]);

  const set = (key, patch) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const save = async (giveBack = false) => {
    setErr("");
    if (reason.trim().length < 3) {
      setErr(t("sh.e.reason") + ": " + t("dlg.required"));
      return;
    }
    setBusy(true);
    try {
      const body = {
        version: sale.version,
        reason: reason.trim(),
        orderNote: note,
        customerId: customer ? customer.id : null,
        lines: lines.map((l) => (l.id ? { id: l.id, quantity: Number(l.quantity), unitPrice: l.unitPrice } : { productId: l.productId, variantId: l.variantId, quantity: Number(l.quantity), unitPrice: l.unitPrice })),
        ...(giveBack ? { giveBack: true } : {}),
      };
      const out = await api(`/api/sales-history/${sale.id}`, { method: "PATCH", body });
      showToast(out.giveBack ? t("sh.e.gaveBack", { amount: out.giveBack }) : t("sh.e.saved"), "success");
      onDone();
    } catch (e) {
      if (e.code === "SALE_EDIT_OVERPAID" && !giveBack) {
        setBusy(false);
        const ok = await dlg.ask({ title: t("sh.e.giveBackTitle"), message: t("sh.e.giveBackMsg", { amount: e.data?.giveBack || "" }), confirmLabel: t("sh.e.giveBackOk"), testId: "sh-giveback" });
        if (ok) return save(true);
        return undefined;
      }
      const m = isStaleEdit(e) ? t("common.staleEdit") : apiErrorMessage(e, t);
      setErr(m);
      showToast(m, "error");
    } finally {
      setBusy(false);
    }
    return undefined;
  };

  return (
    <section className="card sd-section sd-edit" data-testid="sh-edit">
      <h2>{t("sh.e.title")}</h2>
      <p className="sh-muted sh-small" style={{ marginTop: 0 }}>{t("sh.e.hint")}</p>
      <div>
        {lines.map((l) => (
          <div key={l.key} className="sd-edit-row" data-testid="sh-edit-line">
            <div className="sd-edit-row__name">
              <b>{l.name}</b>
              {l.isFree ? <span className="sh-badge sh-badge--info" style={{ marginInlineStart: 6 }}>{t("sh.d.free")}</span> : null}
            </div>
            <label>
              <span className="sh-muted sh-small">{t("sh.d.qty")}{l.sellBy === "WEIGHT" ? " (g)" : ""}</span>
              <input className="sd-qty" inputMode="numeric" value={l.quantity} onChange={(e) => set(l.key, { quantity: e.target.value.replace(/[^\d]/g, "") })} data-testid="sh-edit-qty" />
            </label>
            <label>
              <span className="sh-muted sh-small">{t("sh.d.unitPrice")}</span>
              <input className="sd-price" inputMode="decimal" value={l.unitPrice} disabled={l.isFree} onChange={(e) => set(l.key, { unitPrice: e.target.value })} data-testid="sh-edit-price" />
            </label>
            <div className="sd-edit-row__total">{l.isFree ? money(0) : money2(lineDirhams(l.unitPrice, l.quantity, l.sellBy))}</div>
            <button type="button" className="btn-touch sh-btn" disabled={lines.length <= 1} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} data-testid="sh-edit-remove">
              {t("sh.e.remove")}
            </button>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 10 }}>
        <span className="sh-muted sh-small">{t("sh.e.addProduct")}</span>
        <Picker
          placeholder={t("sh.e.searchProduct")}
          search={searchProducts}
          testId="sh-edit-add"
          render={(r) => `${r.name} — ${money(r.price)}`}
          onPick={(r) =>
            setLines((ls) => [...ls, { key: `new:${r.key}:${Date.now()}`, productId: r.productId, variantId: r.variantId, name: r.name, sellBy: r.sellBy, isFree: false, quantity: r.sellBy === "WEIGHT" ? "1000" : "1", unitPrice: money(r.price), orig: null }])
          }
        />
      </div>
      <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", marginTop: 12 }}>
        <div>
          <span className="sh-muted sh-small">{t("sh.e.customer")}</span>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", minHeight: 44 }}>
            <b data-testid="sh-edit-customer">{customer ? `${customer.name}${customer.phone ? ` · ${customer.phone}` : ""}` : t("sh.e.noCustomer")}</b>
            {customer ? <button type="button" className="btn-touch sh-btn" onClick={() => setCustomer(null)}>{t("sh.e.noCustomer")}</button> : null}
          </div>
          <Picker placeholder={t("sh.e.searchCustomer")} search={searchCustomers} testId="sh-edit-customer-search" render={(c) => `${c.name}${c.phone ? ` · ${c.phone}` : ""}`} onPick={(c) => setCustomer(c)} />
        </div>
        <label>
          <span className="sh-muted sh-small">{t("sh.e.note")}</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} data-testid="sh-edit-note" />
        </label>
      </div>
      <label style={{ display: "block", marginTop: 12 }}>
        <span className="sh-muted sh-small">{t("sh.e.reason")} *</span>
        <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required data-testid="sh-edit-reason" />
      </label>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 12 }}>
        <span>
          {t("sh.e.newTotal")}: <b data-testid="sh-edit-total">{money2(total)}</b>
        </span>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn-touch sh-btn" onClick={onCancel} disabled={busy}>{t("common.cancel")}</button>
        <button type="button" className="btn-touch sh-btn sh-btn--primary" onClick={() => save(false)} disabled={busy} data-testid="sh-edit-save">{t("sh.e.save")}</button>
      </div>
      {err ? <p role="alert" className="sh-due" style={{ marginBottom: 0 }} data-testid="sh-edit-error">{err}</p> : null}
    </section>
  );
}

function PayPanel({ data, t, onDone, onCancel, showToast }) {
  const due = Number(data.figures.due || 0);
  const [amount, setAmount] = useState(money(due));
  const [method, setMethod] = useState("CASH");
  const [reference, setReference] = useState("");
  const [proofFileId, setProofFileId] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async (e) => {
    e.preventDefault();
    setErr("");
    if (proofNeeded(method) && !proofFileId) {
      setErr(t("so.proofRequired"));
      return;
    }
    setBusy(true);
    try {
      await api(`/api/sales-history/${data.sale.id}/payments`, { method: "POST", body: { amount, method, reference: reference || undefined, proofFileId: proofFileId || undefined } });
      showToast(t("sh.pay.done"), "success");
      onDone();
    } catch (ex) {
      const m = apiErrorMessage(ex, t);
      setErr(m);
      showToast(m, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card sd-section sd-edit" onSubmit={save} data-testid="sh-pay">
      <h2>{t("sh.pay.title")}</h2>
      <p className="sh-muted" style={{ marginTop: 0 }}>{t("sh.pay.left", { amount: money(due) })}</p>
      <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
        <label>
          <span className="sh-muted sh-small">{t("sh.pay.amount")}</span>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="sh-pay-amount" />
        </label>
        <label>
          <span className="sh-muted sh-small">{t("sh.pay.method")}</span>
          <select value={method} onChange={(e) => setMethod(e.target.value)} data-testid="sh-pay-method">
            {["CASH", "CARD", "BANK_TRANSFER"].map((m) => (
              <option key={m} value={m}>{payLabel(t, m)}</option>
            ))}
          </select>
        </label>
        <label>
          <span className="sh-muted sh-small">{t("sh.pay.reference")}</span>
          <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} data-testid="sh-pay-reference" />
        </label>
      </div>
      {proofNeeded(method) ? <ProofUpload value={proofFileId} onChange={setProofFileId} required /> : null}
      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 12, flexWrap: "wrap" }}>
        <button type="button" className="btn-touch sh-btn" onClick={onCancel} disabled={busy}>{t("common.cancel")}</button>
        <button type="submit" className="btn-touch sh-btn sh-btn--primary" disabled={busy} data-testid="sh-pay-save">{t("sh.pay.save")}</button>
      </div>
      {err ? <p role="alert" className="sh-due" style={{ marginBottom: 0 }}>{err}</p> : null}
    </form>
  );
}

export default function SaleDetail() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const { t, locale } = useI18n();
  const { showToast } = useToast();
  const { classFor } = usePrintSettings();
  const dlg = useUxDialog();
  const navigate = useNavigate();
  const narrow = useNarrow();
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [lineQ, setLineQ] = useState("");
  const [linePage, setLinePage] = useState(1);
  const [printSale, setPrintSale] = useState(null);
  const panel = params.get("edit") ? "edit" : params.get("pay") ? "pay" : "";

  const load = useCallback(async () => {
    setErr("");
    try {
      setData(await api(`/api/sales-history/${encodeURIComponent(id)}`));
    } catch (e) {
      setData(null);
      setErr(e.status === 404 ? t("sh.notFound") : apiErrorMessage(e, t, "sh.loadFailed"));
    }
  }, [id, t]);
  useEffect(() => {
    load();
  }, [load]);

  const closePanel = () => setParams({}, { replace: true });
  const openPanel = (p) => setParams({ [p]: "1" }, { replace: true });

  const lines = useMemo(() => {
    const items = data?.sale?.items || [];
    const q = lineQ.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => `${it.product?.name || ""} ${it.product?.nameEn || ""} ${it.product?.sku || ""} ${it.product?.barcode || ""} ${it.variant?.label || ""} ${it.variant?.labelEn || ""}`.toLowerCase().includes(q));
  }, [data, lineQ]);
  const linePages = Math.max(1, Math.ceil(lines.length / LINES_PAGE));
  const pageLines = lines.slice((linePage - 1) * LINES_PAGE, linePage * LINES_PAGE);
  useEffect(() => setLinePage(1), [lineQ]);

  if (err) {
    return (
      <div className="sh-page">
        <Link to="/sales">← {t("sh.back")}</Link>
        <div className="card" role="alert">{err}</div>
      </div>
    );
  }
  if (!data) return <div className="sh-page">{t("common.loading")}</div>;

  const { sale, figures, rights } = data;
  const inv = sale.invoiceNumber || sale.reference || sale.id.slice(0, 8);
  const deleted = figures.status === "DELETED";
  const active = !deleted && figures.status !== "CANCELLED";
  const changeable = active && figures.returnState === "NONE" && sale.orderChannel !== "WEBSITE";
  const canReturn = rights.refund && active && figures.returnState !== "FULL" && Number(figures.paid) > 0;
  const canPay = rights.receivePayment && active && Number(figures.due) > 0 && sale.customer && sale.orderChannel !== "WEBSITE";

  const print = async () => {
    try {
      const s = await api(`/api/sales/${encodeURIComponent(sale.id)}`);
      setPrintSale(s);
      printDocument({ delayMs: 200 });
    } catch (e) {
      showToast(apiErrorMessage(e, t, "sales.printFailed"), "error");
    }
  };
  const doReturn = () => openSaleReturn(navigate, sale, t);
  const doDelete = async () => {
    if (await voidSaleFlow({ dlg, t, sale, showToast })) load();
  };
  const row = { status: figures.status, returnState: figures.returnState };

  return (
    <div className="sh-page" data-testid="sh-detail">
      <Link to="/sales" style={{ fontSize: 14 }}>← {t("sh.back")}</Link>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <h1 style={{ margin: 0, overflowWrap: "anywhere" }}>{t("sh.d.title", { inv })}</h1>
        <StatusBadges row={row} t={t} />
        {Number(sale.revision) > 0 ? <span className="sh-badge sh-badge--info">{t("sh.edited")}</span> : null}
      </div>
      {deleted ? (
        <div className="sd-banner" data-testid="sh-deleted-banner">
          {t("sh.d.deletedBanner", { at: formatDateTime(sale.voidedAt, locale), by: personName(sale.voidedBy, locale), reason: sale.voidReason || "" })}
        </div>
      ) : null}

      <div className="sd-bar">
        <button type="button" className="btn-touch sh-btn" onClick={print} data-testid="sh-print">{t("sh.d.print")}</button>
        {canReturn ? <button type="button" className="btn-touch sh-btn sh-btn--warn" onClick={doReturn} data-testid="sh-return">{t("sh.saleReturn")}</button> : null}
        {canPay ? <button type="button" className="btn-touch sh-btn" onClick={() => openPanel("pay")} data-testid="sh-pay-open">{t("sh.receivePayment")}</button> : null}
        {rights.edit && changeable ? <button type="button" className="btn-touch sh-btn" onClick={() => openPanel("edit")} data-testid="sh-edit-open">{t("sh.edit")}</button> : null}
        {rights.edit && active && figures.returnState !== "NONE" ? <span className="sh-muted sh-small" style={{ alignSelf: "center" }}>{t("sh.e.blockedReturns")}</span> : null}
        {rights.delete && changeable ? <button type="button" className="btn-touch sh-btn sh-btn--danger" onClick={doDelete} data-testid="sh-delete">{t("sh.delete")}</button> : null}
      </div>

      <section className="card sd-section">
        <div className="sd-head">
          <div><span>{t("sh.d.customer")}</span><b data-testid="sh-d-customer">{sale.customer ? sale.customer.name : t("sh.walkIn")}</b></div>
          <div><span>{t("sh.d.contact")}</span><b dir="ltr" data-testid="sh-d-contact">{sale.customer?.phone || "—"}</b></div>
          <div><span>{t("sh.d.location")}</span><b>{branchDisplayName(sale.branch, locale) || "—"}</b></div>
          <div><span>{t("sh.d.cashier")}</span><b>{personName(sale.user, locale)}</b></div>
          <div><span>{t("sh.d.date")}</span><b>{formatDateTime(sale.createdAt, locale)}</b></div>
          <div><span>{t("sh.d.method")}</span><b>{payLabel(t, sale.paymentMethod)}</b></div>
          {sale.orderNote ? <div style={{ gridColumn: "1 / -1" }}><span>{t("sh.d.note")}</span><b>{sale.orderNote}</b></div> : null}
        </div>
        <div className="sd-money" style={{ marginTop: 12 }}>
          <div><span>{t("sh.d.total")}</span><b data-testid="sh-d-total">{money(sale.total)}</b></div>
          <div><span>{t("sh.d.paid")}</span><b data-testid="sh-d-paid">{money(figures.paid)}</b></div>
          <div><span>{t("sh.d.due")}</span><b className={Number(figures.due) > 0 ? "sh-due" : ""} data-testid="sh-d-due">{money(figures.due)}</b></div>
        </div>
      </section>

      {panel === "edit" && rights.edit && changeable ? (
        <EditPanel data={data} t={t} locale={locale} dlg={dlg} showToast={showToast} onCancel={closePanel} onDone={() => { closePanel(); load(); }} />
      ) : null}
      {panel === "pay" && canPay ? <PayPanel data={data} t={t} showToast={showToast} onCancel={closePanel} onDone={() => { closePanel(); load(); }} /> : null}

      <section className="card sd-section" data-testid="sh-lines">
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
          <h2 style={{ margin: 0 }}>{t("sh.d.lines", { n: String(sale.items.length) })}</h2>
          <span style={{ flex: 1 }} />
          {sale.items.length > 10 ? (
            <input type="search" value={lineQ} onChange={(e) => setLineQ(e.target.value)} placeholder={t("sh.d.linesSearch")} style={{ minHeight: 44, maxWidth: 280, width: "100%" }} data-testid="sh-lines-search" />
          ) : null}
        </div>
        <div className="sd-lines">
          {narrow ? (
            <ul className="sd-line-list">
              {pageLines.map((it) => (
                <li key={it.id} data-testid="sh-line">
                  <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                    <b>{productDisplayName(it.product, locale)}{variantLabel(it, locale)}</b>
                    <br />
                    <span className="sh-muted sh-small">{t("sh.lineAmount", { qty: qtyText(it.quantity, it.product?.sellBy), price: money(it.unitPrice) })}{Number(it.discountAmount) > 0 ? ` − ${money(it.discountAmount)}` : ""}</span>
                  </span>
                  <b className="sh-num">{it.isFree ? t("sh.d.free") : money(Number(it.subtotal) - Number(it.discountAmount || 0))}</b>
                </li>
              ))}
            </ul>
          ) : (
            <table className="sh-table">
              <thead>
                <tr>
                  <th>{t("sh.d.product")}</th>
                  <th className="sh-num">{t("sh.d.qty")}</th>
                  <th className="sh-num">{t("sh.d.unitPrice")}</th>
                  <th className="sh-num">{t("sh.d.discount")}</th>
                  <th className="sh-num">{t("sh.d.lineTotal")}</th>
                </tr>
              </thead>
              <tbody>
                {pageLines.map((it) => (
                  <tr key={it.id} data-testid="sh-line">
                    <td>
                      {productDisplayName(it.product, locale)}{variantLabel(it, locale)}
                      {it.isFree ? <span className="sh-badge sh-badge--info" style={{ marginInlineStart: 6 }}>{t("sh.d.free")}</span> : null}
                    </td>
                    <td className="sh-num">{qtyText(it.quantity, it.product?.sellBy)}</td>
                    <td className="sh-num">{money(it.unitPrice)}</td>
                    <td className="sh-num">{Number(it.discountAmount) > 0 ? money(it.discountAmount) : "—"}</td>
                    <td className="sh-num">{money(Number(it.subtotal) - Number(it.discountAmount || 0))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {linePages > 1 ? (
          <nav className="sh-pager" style={{ marginTop: 8 }} data-testid="sh-lines-pager">
            <button type="button" className="btn-touch sh-btn" disabled={linePage <= 1} onClick={() => setLinePage((p) => p - 1)}>{t("common.previous")}</button>
            <span data-testid="sh-lines-page">{t("sh.pageOf", { page: String(linePage), pages: String(linePages) })}</span>
            <button type="button" className="btn-touch sh-btn" disabled={linePage >= linePages} onClick={() => setLinePage((p) => p + 1)} data-testid="sh-lines-next">{t("common.next")}</button>
          </nav>
        ) : null}
      </section>

      <section className="card sd-section" data-testid="sh-payments">
        <h2>{t("sh.d.payments")}</h2>
        {!data.tillPayments.length && !data.duePayments.length ? <p className="sh-muted" style={{ margin: 0 }}>{t("sh.d.noPayments")}</p> : null}
        <ul className="sd-list">
          {data.tillPayments.map((p, i) => (
            <li key={`t${i}`}>
              <span>{t("sh.d.atTill")} · <b>{payLabel(t, p.method)}</b>{p.reference ? ` · ${t("sh.d.reference")}: ${p.reference}` : ""}</span>
              <b className="sh-num">{money(p.amount)}</b>
            </li>
          ))}
          {data.duePayments.map((p) => (
            <li key={p.id}>
              <span>
                {t("sh.d.duePayment")} · <b>{payLabel(t, p.method)}</b>{p.reference ? ` · ${t("sh.d.reference")}: ${p.reference}` : ""}
                <br />
                <span className="sh-muted sh-small">{formatDateTime(p.at, locale)} · {personName(p.by, locale)} · {t(`sh.d.confirm.${p.confirmStatus}`)}</span>
              </span>
              <b className="sh-num">{money(p.amount)}</b>
            </li>
          ))}
        </ul>
      </section>

      <section className="card sd-section" data-testid="sh-returns">
        <h2>{t("sh.d.returns")}</h2>
        {!data.returns.length ? <p className="sh-muted" style={{ margin: 0 }}>{t("sh.d.noReturns")}</p> : (
          <ul className="sd-list">
            {data.returns.map((r) => (
              <li key={r.id}>
                <span>
                  {formatDateTime(r.createdAt, locale)} · {payLabel(t, r.method)} · {personName(r.user, locale)}
                  <br />
                  <span className="sh-muted sh-small">{(r.items || []).map((it) => `${productDisplayName(it.product, locale)} ×${it.quantity}`).join(locale === "en" ? ", " : "، ")}</span>
                </span>
                <b className="sh-num">{money(r.total)}</b>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.moneyBack?.length ? (
        <section className="card sd-section" data-testid="sh-moneyback">
          <h2>{t("sh.d.moneyBack")}</h2>
          <ul className="sd-list">
            {data.moneyBack.map((m) => (
              <li key={m.id}>
                <span>{payLabel(t, m.method)} · <span className="sh-muted sh-small">{m.fromTill ? t("sh.d.fromTill") : t("sh.d.notFromTill")}</span></span>
                <b className="sh-num">{money(m.total)}</b>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="card sd-section" data-testid="sh-audit">
        <h2>{t("sh.d.audit")}</h2>
        <ul className="sd-list">
          {data.audit.map((a) => {
            const key = `sh.audit.${a.action}`;
            const label = t(key) === key ? a.action : t(key);
            return (
              <li key={a.id}>
                <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                  <b>{label}</b> · {personName(a.user, locale)}
                  {a.summary ? <><br /><span className="sh-muted sh-small" dir="auto">{a.summary}</span></> : null}
                </span>
                <span className="sh-muted sh-small sh-nowrap">{formatDateTime(a.at, locale)}</span>
              </li>
            );
          })}
        </ul>
      </section>

      <div className={`print-invoice ${classFor("retail")}`} aria-hidden={!printSale}>
        {printSale ? <InvoicePrint sale={printSale} branchName={printSale.branch?.name} /> : null}
      </div>
      {dlg.element}
    </div>
  );
}
