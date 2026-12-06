import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, editErrorMessage, isStaleEdit } from "../api/client.js";
import { useI18n } from "../context/LanguageContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import { formatDate, formatDateTime } from "../utils/qatarDate.js";
import { branchDisplayName } from "../utils/displayLabels.js";
import { FileLink, ProofUpload } from "../components/BizShared.jsx";
import useUxDialog from "../components/useUxDialog.jsx";
import { PoDocument } from "../components/docs/PurchaseDocs.jsx";
import { DocFacts, DocFrame, DocHeader, SignLines, StatusPair, itemName, methodLabel, money, personName, qtyText, useDocData } from "../components/docs/DocShared.jsx";
import { PayBadge, receivedText } from "../components/PurchaseHistory.jsx";
import "../components/PurchaseHistory.css";

/**
 * fix-ph: one purchase on its own page (docs/testing/purchase-history.md): supplier, contact and
 * totals; every line (search + pages of 50, so hundreds of lines stay usable on a phone); bills,
 * payments, prepayments, freight, attachments, returns / edits / deletion with their printable note,
 * the audit trail and the purchase order / goods-received prints. Edit, delete and return to supplier
 * run from here (Purchasing → edit / delete); the server keeps stock, supplier balance and the
 * accounts in step and refuses what cannot be undone (goods already sold).
 */
const PAGE = 50;

/** Line amount the way the server counts it: weight goods are grams at a price per kg. */
function amountOf(line, qty, cost) {
  const c = Number(cost || 0);
  const q = Number(qty || 0);
  return line.sellBy === "WEIGHT" ? Math.round(c * q / 10) / 100 : Math.round(c * q * 100) / 100;
}

function unitHint(line, t) {
  return line.sellBy === "WEIGHT" ? ` (${t("po.grams")})` : "";
}

/** Filter + pages over a long line list. */
function usePagedLines(lines, locale) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return lines;
    return lines.filter((l) => [l.productName, l.productNameEn, l.variant, l.variantEn, l.sku].some((x) => x && String(x).toLowerCase().includes(s)));
  }, [lines, q]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const cur = Math.min(page, pages);
  useEffect(() => setPage(1), [q]);
  const shown = filtered.slice((cur - 1) * PAGE, cur * PAGE);
  return { q, setQ, page: cur, setPage, pages, shown, total: filtered.length, from: filtered.length ? (cur - 1) * PAGE + 1 : 0, to: (cur - 1) * PAGE + shown.length, locale };
}

function LinePager({ pg, testId }) {
  const { t } = useI18n();
  return (
    <div className="ph-lines-tools">
      <label className="ph-search">
        <span>{t("ph.filterLines")}</span>
        <input type="search" value={pg.q} onChange={(e) => pg.setQ(e.target.value)} data-testid={`${testId}-filter`} />
      </label>
      <span className="fd-muted" data-testid={`${testId}-showing`}>{t("ph.showing", { a: pg.from, b: pg.to, n: pg.total })}</span>
      {pg.pages > 1 ? (
        <span className="ph-pager">
          <button type="button" className="btn-touch" disabled={pg.page <= 1} onClick={() => pg.setPage(pg.page - 1)}>{t("ph.prev")}</button>
          <span>{t("ph.pageOf", { page: pg.page, pages: pg.pages })}</span>
          <button type="button" className="btn-touch" disabled={pg.page >= pg.pages} onClick={() => pg.setPage(pg.page + 1)} data-testid={`${testId}-next`}>{t("ph.next")}</button>
        </span>
      ) : null}
    </div>
  );
}

/** Refund choice for money that comes back from the supplier (credit / cash / bank with proof). */
function RefundChoice({ value, onChange, testId }) {
  const { t } = useI18n();
  const set = (patch) => onChange({ ...value, ...patch });
  return (
    <fieldset className="ph-refund" data-testid={testId}>
      {["CREDIT", "CASH", "BANK"].map((m) => (
        <label key={m} className="biz-check ph-radio">
          <input type="radio" name={`${testId}-method`} value={m} checked={value.method === m} onChange={() => set({ method: m })} data-testid={`${testId}-${m}`} />
          <span>{t(m === "CREDIT" ? "ph.refundCredit" : m === "CASH" ? "ph.refundCash" : "ph.refundBank")}</span>
        </label>
      ))}
      {value.method === "BANK" ? (
        <div className="ph-form-grid">
          <label className="ux-field">
            <span>{t("ph.refundRef")}</span>
            <input value={value.reference || ""} onChange={(e) => set({ reference: e.target.value })} data-testid={`${testId}-ref`} />
          </label>
          <ProofUpload value={value.proofFileId || ""} onChange={(id) => set({ proofFileId: id })} required label={t("ph.refundProof")} />
        </div>
      ) : null}
    </fieldset>
  );
}

function refundBody(r) {
  if (r.method === "BANK") return { method: "BANK", reference: r.reference || undefined, proofFileId: r.proofFileId || undefined };
  return { method: r.method };
}

// ------------------------------------------------------------------ return note (printable)

export function ChangeNote({ orderId, changeId, onClose }) {
  const { t, locale } = useI18n();
  const { data: c, error } = useDocData(`/api/purchase-orders/${orderId}/changes/${changeId}`);
  const title = c ? t(c.kind === "RETURN" ? "ph.note.title" : c.kind === "VOID" ? "ph.note.titleVoid" : "ph.note.titleEdit") : "";
  const neg = (n) => money(Math.abs(Number(n || 0)));
  return (
    <DocFrame docKey="purchase-change-note" onClose={onClose} error={error} loading={!c}>
      {c ? (
        <>
          <DocHeader title={title} reference={c.number} business={c.business} date={c.createdAt} />
          <div className="rg-doc-cols">
            <DocFacts
              rows={[
                [t("doc.po.supplier"), c.supplier?.name, "note-supplier"],
                c.supplier?.phone || c.supplier?.email ? [t("doc.tel"), <bdi dir="ltr">{[c.supplier.phone, c.supplier.email].filter(Boolean).join(" · ")}</bdi>] : null,
                c.supplier?.address ? [t("doc.address"), c.supplier.address] : null,
                [t("ph.location"), branchDisplayName(c.branch || {}, locale)],
              ]}
            />
            <DocFacts
              rows={[
                [t("ph.note.purchase"), c.purchaseNumber, "note-purchase"],
                [t("ph.date"), formatDateTime(c.createdAt, locale)],
                [t("ph.note.reason"), c.reason, "note-reason"],
                [t("ph.createdBy"), personName(c.by, locale)],
              ]}
            />
          </div>
          <table>
            <thead>
              <tr><th>#</th><th>{t("doc.product")}</th><th className="num">{t("ph.note.qty")}</th><th className="num">{t("doc.unitCost")}</th><th className="num">{t("ph.note.value")}</th></tr>
            </thead>
            <tbody>
              {c.lines.map((l, i) => (
                <tr key={`${l.lineId}-${i}`}>
                  <td>{i + 1}</td>
                  <td>{itemName(l, locale, true)}{l.sku ? <div className="rg-doc-small">{l.sku}</div> : null}</td>
                  <td className="num">{c.kind === "EDIT" && l.quantity > 0 ? "+" : ""}{qtyText(l, c.kind === "EDIT" ? l.quantity : Math.abs(l.quantity), t)}</td>
                  <td className="num">{money(l.unitCost)}{l.sellBy === "WEIGHT" ? ` ${t("doc.perKg")}` : ""}{l.costBefore != null && l.costAfter != null && l.costBefore !== l.costAfter ? <div className="rg-doc-small">{money(l.costBefore)} → {money(l.costAfter)}</div> : null}</td>
                  <td className="num">{c.kind === "EDIT" ? money(l.value) : neg(l.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="rg-doc-sum">
            <div className="rg-doc-total"><span>{t("ph.note.value")}</span><span data-testid="note-value">{c.kind === "EDIT" ? money(c.value) : neg(c.value)} {t("common.currency")}</span></div>
            {Number(c.creditApplied) ? <div><span>{t("ph.note.credit")}</span><span>{money(c.creditApplied)}</span></div> : null}
            {Number(c.supplierCredit) ? <div><span>{t("ph.note.keptCredit")}</span><span>{money(c.supplierCredit)}</span></div> : null}
            {Number(c.refundAmount) ? <div><span>{t("ph.note.refund", { m: methodLabel(c.refundMethod === "BANK" ? "BANK_TRANSFER" : c.refundMethod, locale) })}</span><span>{money(c.refundAmount)}{c.refundReference ? ` · ${c.refundReference}` : ""}</span></div> : null}
          </div>
          <SignLines labels={[`${t("ph.note.signUs")}: ${personName(c.by, locale)}`, t("ph.note.sign"), t("doc.stamp")]} />
        </>
      ) : null}
    </DocFrame>
  );
}

// ------------------------------------------------------------------ action panels

function ReturnPanel({ po, onDone, onCancel, dlg }) {
  const { t, locale } = useI18n();
  const { showToast } = useToast();
  const returnable = useMemo(() => po.lines.filter((l) => l.returnable > 0), [po.lines]);
  const pg = usePagedLines(returnable, locale);
  const [qty, setQty] = useState({});
  const [reason, setReason] = useState("");
  const [refund, setRefund] = useState({ method: "CREDIT" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const picked = returnable.filter((l) => Number(qty[l.id]) > 0);
  const value = picked.reduce((s, l) => s + amountOf(l, qty[l.id], l.unitCost), 0);
  const open = po.goodsBills.reduce((s, b) => s + Number(b.owed || 0), 0);
  const tooMuch = returnable.find((l) => Number(qty[l.id]) > l.returnable || (qty[l.id] && !/^\d+$/.test(String(qty[l.id]).trim())));
  const submit = async (e) => {
    e.preventDefault();
    setErr("");
    if (!picked.length) return setErr(t("ph.returnPickQty"));
    if (tooMuch) return setErr(t("ph.returnTooMuch", { n: tooMuch.returnable }));
    if (reason.trim().length < 3) return setErr(t("ph.reasonRequired"));
    const units = picked.reduce((s, l) => s + Number(qty[l.id]), 0);
    if (!(await dlg.ask({ title: t("ph.returnTitle"), message: t("ph.confirmReturn", { q: units, v: money(value) }), confirmLabel: t("ph.submitReturn"), cancelLabel: t("dlg.back"), testId: "dlg-ph-return" }))) return;
    setBusy(true);
    try {
      const r = await api(`/api/purchase-orders/${po.id}/returns`, { method: "POST", body: { version: po.version, reason: reason.trim(), lines: picked.map((l) => ({ lineId: l.id, quantity: Number(qty[l.id]) })), refund: refundBody(refund) } });
      showToast(t("ph.returned.ok", { n: r.number }), "success");
      onDone(r.id);
    } catch (ex) {
      setErr(editErrorMessage(ex, t) || ex.message);
      if (isStaleEdit(ex)) onDone(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card ph-panel" onSubmit={submit} data-testid="ph-return-form" noValidate>
      <h2>{t("ph.returnTitle")}</h2>
      <p className="fd-muted">{t("ph.returnIntro")}</p>
      <LinePager pg={pg} testId="ph-return-lines" />
      <div className="ph-return-lines">
        {pg.shown.map((l) => (
          <label key={l.id} className="ph-return-line" data-testid="ph-return-line" data-line={l.id}>
            <span className="ph-return-name">
              {itemName(l, locale)}
              <small className="fd-muted"> · {t("ph.canReturn", { n: qtyText(l, l.returnable, t) })} · {money(l.unitCost)}</small>
            </span>
            <input
              type="text"
              inputMode="numeric"
              dir="ltr"
              aria-label={`${t("ph.returnQty")}${unitHint(l, t)} ${itemName(l, locale)}`}
              placeholder="0"
              value={qty[l.id] ?? ""}
              onChange={(e) => setQty((p) => ({ ...p, [l.id]: e.target.value.replace(/[^\d]/g, "") }))}
              aria-invalid={Number(qty[l.id]) > l.returnable || undefined}
              data-testid="ph-return-qty"
            />
          </label>
        ))}
      </div>
      <label className="ux-field">
        <span>{t("ph.reason")} <b className="biz-req">*</b></span>
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("ph.reasonPh")} maxLength={300} data-testid="ph-return-reason" />
      </label>
      <div data-testid="ph-return-value"><strong>{t("ph.returnValue", { v: money(value) })}</strong></div>
      <p className="fd-muted">{t("ph.settleHint", { open: money(open) })}</p>
      <RefundChoice value={refund} onChange={setRefund} testId="ph-return-refund" />
      {err ? <div role="alert" className="vr-alert" data-testid="ph-return-error">{err}</div> : null}
      <div className="biz-actions">
        <button type="submit" className="btn-touch biz-primary" disabled={busy} data-testid="ph-return-submit">{t("ph.submitReturn")}</button>
        <button type="button" className="btn-touch" onClick={onCancel}>{t("ph.cancel")}</button>
      </div>
    </form>
  );
}

function EditPanel({ po, onDone, onCancel }) {
  const { t, locale } = useI18n();
  const { showToast } = useToast();
  const received = po.lines.some((l) => l.quantityReceived > 0) || ["PARTIALLY_RECEIVED", "RECEIVED"].includes(po.status);
  const [lines, setLines] = useState(() => po.lines.map((l) => ({ ...l, key: l.id, q: String(l.quantity), rec: String(l.quantityReceived), cost: String(l.unitCost) })));
  const [supplierId, setSupplierId] = useState(po.supplier?.id || "");
  const [note, setNote] = useState(po.note || "");
  const [expected, setExpected] = useState(po.expectedDate || "");
  const [terms, setTerms] = useState(po.paymentTermsDays == null ? "" : String(po.paymentTermsDays));
  const [reason, setReason] = useState("");
  const [suppliers, setSuppliers] = useState([]);
  const [products, setProducts] = useState([]);
  const [add, setAdd] = useState({ productId: "", variantId: "", q: "1", cost: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const pg = usePagedLines(lines, locale);
  useEffect(() => {
    if (received) return;
    api("/api/suppliers").then((r) => setSuppliers(r || [])).catch(() => {});
    api(`/api/products?includeInactive=1`).then((r) => setProducts(Array.isArray(r) ? r : r.items || [])).catch(() => {});
  }, [received]);
  const setLine = (key, patch) => setLines((p) => p.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const product = products.find((p) => p.id === add.productId);
  const addLine = () => {
    if (!product || (product.variants?.length && !add.variantId) || !(Number(add.q) > 0) || add.cost === "") return setErr(t("ph.chooseProduct"));
    const v = product.variants?.find((x) => x.id === add.variantId);
    setLines((p) => [...p, { key: `n${Date.now()}`, id: null, productId: product.id, variantId: add.variantId || null, productName: product.name, productNameEn: product.nameEn, variant: v?.label || null, variantEn: v?.labelEn || null, sku: v?.sku || product.sku, sellBy: product.sellBy, q: String(add.q), rec: "0", cost: String(add.cost), quantityReturned: 0 }]);
    setAdd({ productId: "", variantId: "", q: "1", cost: "" });
    setErr("");
  };
  const submit = async (e) => {
    e.preventDefault();
    setErr("");
    if (received && reason.trim().length < 3) return setErr(t("ph.reasonRequired"));
    const bad = lines.find((l) => !/^\d+$/.test(String(received ? l.rec : l.q).trim()) || !/^\d+(\.\d{1,2})?$/.test(String(l.cost).trim()));
    if (bad) return setErr(`${itemName(bad, locale)}: ${t("ph.chooseProduct")}`);
    const low = received && lines.find((l) => Number(l.rec) < (l.quantityReturned || 0));
    if (low) return setErr(`${itemName(low, locale)}: ${t("ph.minReceived", { n: low.quantityReturned })}`);
    const body = { version: po.version, note, lines: [] };
    if (received) {
      body.reason = reason.trim();
      body.lines = lines.map((l) => ({ id: l.id, quantity: Math.max(l.quantity, Number(l.rec)), quantityReceived: Number(l.rec), unitCost: l.cost }));
    } else {
      body.supplierId = supplierId;
      body.expectedDate = expected || null;
      body.paymentTermsDays = terms === "" ? null : Number(terms);
      if (reason.trim()) body.reason = reason.trim();
      body.lines = lines.map((l) => (l.id ? { id: l.id, quantity: Number(l.q), unitCost: l.cost } : { productId: l.productId, variantId: l.variantId, quantity: Number(l.q), unitCost: l.cost }));
    }
    setBusy(true);
    try {
      await api(`/api/purchase-orders/${po.id}`, { method: "PUT", body });
      showToast(t("ph.saved"), "success");
      onDone();
    } catch (ex) {
      setErr(editErrorMessage(ex, t) || ex.message);
      if (isStaleEdit(ex)) onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card ph-panel" onSubmit={submit} data-testid="ph-edit-form" noValidate>
      <h2>{t("ph.editTitle")}</h2>
      <p className="fd-muted">{t(received ? "ph.editReceivedIntro" : "ph.editOpenIntro")}</p>
      {!received ? (
        <div className="ph-form-grid">
          <label className="ux-field">
            <span>{t("ph.supplier")}</span>
            <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} data-testid="ph-edit-supplier">
              {!suppliers.some((s) => s.id === supplierId) && po.supplier ? <option value={po.supplier.id}>{po.supplier.name}</option> : null}
              {suppliers.filter((s) => s.isActive !== false && !s.isFreight).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label className="ux-field">
            <span>{t("ph.expected")}</span>
            <input type="date" value={expected} onChange={(e) => setExpected(e.target.value)} />
          </label>
          <label className="ux-field">
            <span>{t("ph.terms")}</span>
            <input type="text" inputMode="numeric" dir="ltr" value={terms} onChange={(e) => setTerms(e.target.value.replace(/[^\d]/g, ""))} data-testid="ph-edit-terms" />
          </label>
        </div>
      ) : null}
      <LinePager pg={pg} testId="ph-edit-lines" />
      <div className="ph-edit-lines">
        {pg.shown.map((l) => (
          <div key={l.key} className="ph-edit-line" data-testid="ph-edit-line" data-line={l.id || ""}>
            <div className="ph-return-name">
              {itemName(l, locale)}
              {received ? <small className="fd-muted"> · {t("ph.ordered")} {qtyText(l, l.quantity, t)}{l.quantityReturned ? ` · ${t("ph.returned")} ${qtyText(l, l.quantityReturned, t)}` : ""}</small> : null}
            </div>
            {received ? (
              <label className="ux-field">
                <span>{t("ph.receivedQty")}{unitHint(l, t)}</span>
                <input type="text" inputMode="numeric" dir="ltr" value={l.rec} onChange={(e) => setLine(l.key, { rec: e.target.value.replace(/[^\d]/g, "") })} data-testid="ph-edit-rec" />
              </label>
            ) : (
              <label className="ux-field">
                <span>{t("ph.ordered")}{unitHint(l, t)}</span>
                <input type="text" inputMode="numeric" dir="ltr" value={l.q} onChange={(e) => setLine(l.key, { q: e.target.value.replace(/[^\d]/g, "") })} data-testid="ph-edit-qty" />
              </label>
            )}
            <label className="ux-field">
              <span>{t("ph.unitCost")}{l.sellBy === "WEIGHT" ? ` (${t("pos.perKg")})` : ""}</span>
              <input type="text" inputMode="decimal" dir="ltr" value={l.cost} onChange={(e) => setLine(l.key, { cost: e.target.value.replace(",", ".") })} data-testid="ph-edit-cost" />
            </label>
            {!received && lines.length > 1 ? (
              <button type="button" className="btn-touch" onClick={() => setLines((p) => p.filter((x) => x.key !== l.key))} data-testid="ph-edit-remove">{t("ph.removeLine")}</button>
            ) : null}
          </div>
        ))}
      </div>
      {!received ? (
        <div className="ph-form-grid ph-add">
          <label className="ux-field">
            <span>{t("ph.product")}</span>
            <select value={add.productId} onChange={(e) => setAdd({ ...add, productId: e.target.value, variantId: "" })} data-testid="ph-add-product">
              <option value="">—</option>
              {products.map((p) => <option key={p.id} value={p.id}>{locale === "en" ? p.nameEn || p.name : p.name || p.nameEn}</option>)}
            </select>
          </label>
          {product?.variants?.length ? (
            <label className="ux-field">
              <span>{t("ph.variant")}</span>
              <select value={add.variantId} onChange={(e) => setAdd({ ...add, variantId: e.target.value })}>
                <option value="">—</option>
                {product.variants.map((v) => <option key={v.id} value={v.id}>{locale === "en" ? v.labelEn || v.label : v.label}</option>)}
              </select>
            </label>
          ) : null}
          <label className="ux-field">
            <span>{t("ph.ordered")}{product?.sellBy === "WEIGHT" ? ` (${t("po.grams")})` : ""}</span>
            <input type="text" inputMode="numeric" dir="ltr" value={add.q} onChange={(e) => setAdd({ ...add, q: e.target.value.replace(/[^\d]/g, "") })} data-testid="ph-add-qty" />
          </label>
          <label className="ux-field">
            <span>{t("ph.unitCost")}</span>
            <input type="text" inputMode="decimal" dir="ltr" value={add.cost} onChange={(e) => setAdd({ ...add, cost: e.target.value.replace(",", ".") })} data-testid="ph-add-cost" />
          </label>
          <button type="button" className="btn-touch" onClick={addLine} data-testid="ph-add-line">{t("ph.addLine")}</button>
        </div>
      ) : null}
      <label className="ux-field">
        <span>{t("ph.note")}</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </label>
      {received ? (
        <label className="ux-field">
          <span>{t("ph.reason")} <b className="biz-req">*</b></span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("ph.reasonPh")} maxLength={300} data-testid="ph-edit-reason" />
        </label>
      ) : null}
      {err ? <div role="alert" className="vr-alert" data-testid="ph-edit-error">{err}</div> : null}
      <div className="biz-actions">
        <button type="submit" className="btn-touch biz-primary" disabled={busy} data-testid="ph-edit-submit">{t("ph.save")}</button>
        <button type="button" className="btn-touch" onClick={onCancel}>{t("ph.cancel")}</button>
      </div>
    </form>
  );
}

function DeletePanel({ po, onDone, onCancel, dlg }) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const [reason, setReason] = useState("");
  const [refund, setRefund] = useState({ method: "CREDIT" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const hasGoods = po.lines.some((l) => l.returnable > 0);
  const hasPrepaid = po.prepayments.length > 0;
  const hasFreight = po.freightBills.length > 0;
  const submit = async (e) => {
    e.preventDefault();
    setErr("");
    if (!po.plainDraft && reason.trim().length < 3) return setErr(t("ph.reasonRequired"));
    if (!(await dlg.ask({ title: t("ph.deleteTitle"), message: t("ph.confirmDelete", { n: po.number }), confirmLabel: t("ph.submitDelete"), cancelLabel: t("dlg.back"), danger: true, testId: "dlg-ph-delete" }))) return;
    setBusy(true);
    try {
      const r = await api(`/api/purchase-orders/${po.id}`, { method: "DELETE", body: { version: po.version, reason: reason.trim() || undefined, refund: hasGoods ? refundBody(refund) : undefined } });
      showToast(t("ph.deleted.ok", { n: po.number }), "success");
      onDone(r);
    } catch (ex) {
      setErr(editErrorMessage(ex, t) || ex.message);
      if (isStaleEdit(ex)) onDone(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card ph-panel ph-panel--danger" onSubmit={submit} data-testid="ph-delete-form" noValidate>
      <h2>{t("ph.deleteTitle")}</h2>
      <p>{t(po.plainDraft ? "ph.deleteDraft" : "ph.deleteVoid")}</p>
      {!po.plainDraft && hasPrepaid ? <p className="fd-muted">{t("ph.deletePrepaid")}</p> : null}
      {!po.plainDraft && hasFreight ? <p className="fd-muted">{t("ph.deleteFreight")}</p> : null}
      {!po.plainDraft ? (
        <label className="ux-field">
          <span>{t("ph.reason")} <b className="biz-req">*</b></span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("ph.reasonPh")} maxLength={300} data-testid="ph-delete-reason" />
        </label>
      ) : null}
      {!po.plainDraft && hasGoods ? (
        <>
          <p className="fd-muted">{t("ph.settleHint", { open: money(po.goodsBills.reduce((s, b) => s + Number(b.owed || 0), 0)) })}</p>
          <RefundChoice value={refund} onChange={setRefund} testId="ph-delete-refund" />
        </>
      ) : null}
      {err ? <div role="alert" className="vr-alert" data-testid="ph-delete-error">{err}</div> : null}
      <div className="biz-actions">
        <button type="submit" className="btn-touch ph-danger" disabled={busy} data-testid="ph-delete-submit">{t("ph.submitDelete")}</button>
        <button type="button" className="btn-touch" onClick={onCancel}>{t("ph.cancel")}</button>
      </div>
    </form>
  );
}

// ------------------------------------------------------------------ page

function Bill({ b }) {
  const { t, locale } = useI18n();
  return (
    <li className="ph-bill" data-testid="ph-bill">
      <div>
        <strong>{b.kind === "FREIGHT" ? `${t("ph.freight")} · ${b.supplier}` : b.fromEdit ? t("ph.billFromEdit") : formatDate(b.createdAt, locale)}</strong>
        {" "}{t("ph.bill", { amount: money(b.amount), paid: money(b.amountPaid), owed: money(b.owed) })}
        {Number(b.credited) ? <span className="fd-muted"> · {t("ph.billCredited", { n: money(b.credited) })}</span> : null}
        {Number(b.prepaymentApplied) ? <span className="fd-muted"> · {t("ph.billPrepaid", { n: money(b.prepaymentApplied) })}</span> : null}
        {b.proofFile ? <> · <FileLink file={b.proofFile} /></> : null}
      </div>
      {b.payments.length ? (
        <ul className="ph-sub">
          {b.payments.map((p) => (
            <li key={p.id}>
              {formatDate(p.paidAt, locale)} · {money(p.amount)} · {methodLabel(p.method, locale)}{p.reference ? ` · ${p.reference}` : ""}{p.by ? ` · ${t("ph.by", { who: personName(p.by, locale) })}` : ""}
              {p.proofFile ? <> · <FileLink file={p.proofFile} /></> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export default function PurchaseDetail() {
  const { id } = useParams();
  const { t, locale } = useI18n();
  const dlg = useUxDialog();
  const [params, setParams] = useSearchParams();
  const action = params.get("action") || "";
  const [po, setPo] = useState(null);
  const [err, setErr] = useState("");
  const [gone, setGone] = useState(false);
  const [doc, setDoc] = useState(null);
  const panelRef = useRef(null);
  const load = useCallback(() => api(`/api/purchase-orders/${id}/detail`).then((d) => { setPo(d); setErr(""); }).catch((e) => setErr(editErrorMessage(e, t) || e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  const pg = usePagedLines(po?.lines || [], locale);
  const setAction = (a) => setParams(a ? { action: a } : {}, { replace: true });
  useEffect(() => {
    if (action && po) setTimeout(() => panelRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" }), 50);
  }, [action, !!po]);
  const openDoc = (d) => { setDoc(d); window.scrollTo?.(0, 0); };

  if (gone) {
    return (
      <div className="ph-page">
        <Link to="/purchase-orders?tab=history" className="ph-back">← {t("ph.back")}</Link>
        <div className="card" role="status" data-testid="ph-gone">{t("ph.deleted.ok", { n: gone })}</div>
      </div>
    );
  }
  if (err && !po) return <div className="ph-page"><Link to="/purchase-orders?tab=history" className="ph-back">← {t("ph.back")}</Link><div role="alert" className="vr-alert">{err}</div></div>;
  if (!po) return <div className="ph-page"><div className="card">{t("ph.loading")}</div></div>;

  const voided = Boolean(po.voidedAt);
  const canEdit = po.can.edit && !voided && po.status !== "CANCELLED";
  const canReturn = po.can.edit && !voided && po.lines.some((l) => l.returnable > 0);
  const canDelete = po.can.delete && !voided;
  const done = () => { setAction(""); load(); };

  return (
    <div className="ph-page" data-testid="purchase-detail" data-id={po.id}>
      <Link to="/purchase-orders?tab=history" className="ph-back" data-testid="ph-back">← {t("ph.back")}</Link>
      <header className="ph-title">
        <h1 data-testid="ph-number">{t("ph.detailTitle", { n: po.number })}</h1>
        <div className="ph-title-badges">
          <PayBadge row={po} />
          <span className="biz-badge" data-testid="ph-received">{receivedText(po, t)}</span>
        </div>
      </header>
      {voided ? (
        <div className="vr-alert ph-deleted" role="status" data-testid="ph-deleted-banner">
          {t("ph.deletedBanner", { date: formatDateTime(po.voidedAt, locale), who: personName(po.voidedBy, locale), reason: po.voidReason || "—" })}
        </div>
      ) : null}
      {err ? <div role="alert" className="vr-alert">{err}</div> : null}

      <div className="biz-actions ph-actions-bar">
        {canEdit ? <button type="button" className={`btn-touch${action === "edit" ? " biz-primary" : ""}`} onClick={() => setAction("edit")} data-testid="ph-act-edit">{t("ph.edit")}</button> : null}
        {canReturn ? <button type="button" className={`btn-touch${action === "return" ? " biz-primary" : ""}`} onClick={() => setAction("return")} data-testid="ph-act-return">{t("ph.return")}</button> : null}
        {canDelete ? <button type="button" className="btn-touch ph-danger" onClick={() => setAction("delete")} data-testid="ph-act-delete">{t("ph.delete")}</button> : null}
        <button type="button" className="btn-touch" onClick={() => openDoc({ type: "po" })} data-testid="ph-print-po">{t("ph.printPo")}</button>
        {po.status !== "DRAFT" ? <button type="button" className="btn-touch" onClick={() => openDoc({ type: "status" })} data-testid="ph-print-status">{t("ph.printStatus")}</button> : null}
      </div>

      {doc ? (
        doc.type === "note"
          ? <ChangeNote key={doc.id} orderId={po.id} changeId={doc.id} onClose={() => setDoc(null)} />
          : <PoDocument key={doc.type} orderId={po.id} mode={doc.type} onClose={() => setDoc(null)} />
      ) : null}

      <div ref={panelRef}>
        {action === "return" && canReturn ? <ReturnPanel key={po.version} po={po} dlg={dlg} onCancel={() => setAction("")} onDone={(changeId) => { done(); if (changeId) openDoc({ type: "note", id: changeId }); }} /> : null}
        {action === "edit" && canEdit ? <EditPanel key={po.version} po={po} onCancel={() => setAction("")} onDone={done} /> : null}
        {action === "delete" && canDelete ? <DeletePanel key={po.version} po={po} dlg={dlg} onCancel={() => setAction("")} onDone={(r) => { if (r?.deleted) setGone(po.number); else done(); }} /> : null}
      </div>

      <section className="card ph-summary">
        <DocFacts
          rows={[
            [t("ph.supplier"), po.supplier?.name || "—", "ph-supplier"],
            [t("ph.phone"), po.supplier?.phone ? <bdi dir="ltr">{po.supplier.phone}</bdi> : "—", "ph-phone"],
            po.supplier?.email ? [t("ph.email"), <bdi dir="ltr">{po.supplier.email}</bdi>] : null,
            po.supplier?.address ? [t("ph.address"), po.supplier.address] : null,
            [t("ph.location"), po.branch ? branchDisplayName(po.branch, locale) : "—"],
            [t("ph.date"), formatDateTime(po.createdAt, locale)],
            [t("ph.createdBy"), personName(po.createdBy, locale)],
            po.note ? [t("ph.note"), po.note] : null,
          ]}
        />
        <DocFacts
          rows={[
            [t("ph.total"), money(po.total), "ph-total"],
            [t("ph.paid"), money(po.paid), "ph-paid"],
            [t("ph.due"), money(po.due), "ph-due-now"],
            Number(po.returnedValue) ? [t("ph.returnedValue"), money(po.returnedValue), "ph-returned"] : null,
            Number(po.supplierCredit) ? [t("ph.supplierCredit"), money(po.supplierCredit), "ph-credit"] : null,
            Number(po.refunded) ? [t("ph.refunded"), money(po.refunded), "ph-refunded"] : null,
          ]}
        />
        <div><StatusPair pair={po.statusPair} po amounts /></div>
      </section>

      <section className="card" data-testid="ph-lines">
        <h2>{t("ph.lines", { n: po.lines.length })}</h2>
        <LinePager pg={pg} testId="ph-lines" />
        <div className="ph-table-wrap">
          <table className="ph-table ph-lines-table">
            <thead>
              <tr>
                <th>{t("ph.product")}</th>
                <th className="num">{t("ph.ordered")}</th>
                <th className="num">{t("ph.received")}</th>
                <th className="num">{t("ph.returned")}</th>
                <th className="num">{t("ph.unitCost")}</th>
                <th className="num">{t("ph.lineTotal")}</th>
              </tr>
            </thead>
            <tbody>
              {pg.shown.map((l) => (
                <tr key={l.id} data-testid="ph-line">
                  <td data-label={t("ph.product")}>{itemName(l, locale)}{l.sku ? <small className="fd-muted"> · {l.sku}</small> : null}</td>
                  <td data-label={t("ph.ordered")} className="num">{qtyText(l, l.quantity, t)}</td>
                  <td data-label={t("ph.received")} className="num">{qtyText(l, l.quantityReceived, t)}</td>
                  <td data-label={t("ph.returned")} className="num">{l.quantityReturned ? qtyText(l, l.quantityReturned, t) : "—"}</td>
                  <td data-label={t("ph.unitCost")} className="num">{money(l.unitCost)}{l.sellBy === "WEIGHT" ? ` ${t("pos.perKg")}` : ""}</td>
                  <td data-label={t("ph.lineTotal")} className="num">{money(l.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card" data-testid="ph-payments">
        <h2>{t("ph.payments")}</h2>
        {po.goodsBills.length ? <ul className="ph-list">{po.goodsBills.map((b) => <Bill key={b.id} b={b} />)}</ul> : <p className="fd-muted">{t("ph.noPayments")}</p>}
        {po.prepayments.length ? (
          <>
            <h3>{t("ph.prepayments")}</h3>
            <ul className="ph-list" data-testid="ph-prepayments">
              {po.prepayments.map((p) => (
                <li key={p.id}>
                  {formatDate(p.paidAt, locale)} · {money(p.amount)} · {methodLabel(p.method, locale)}{p.reference ? ` · ${p.reference}` : ""}
                  {p.proofFile ? <> · <FileLink file={p.proofFile} /></> : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {po.freightBills.length ? (
          <>
            <h3>{t("ph.freight")}</h3>
            <ul className="ph-list" data-testid="ph-freight">{po.freightBills.map((b) => <Bill key={b.id} b={b} />)}</ul>
          </>
        ) : null}
        {po.attachments.length ? (
          <>
            <h3>{t("ph.attachments")}</h3>
            <ul className="ph-list" data-testid="ph-attachments">{po.attachments.map((f) => <li key={f.id}><FileLink file={f} /></li>)}</ul>
          </>
        ) : null}
      </section>

      <section className="card" data-testid="ph-changes">
        <h2>{t("ph.changes")}</h2>
        {po.changes.length ? (
          <ul className="ph-list">
            {po.changes.map((c) => (
              <li key={c.id} data-testid="ph-change" data-kind={c.kind}>
                <div>
                  <strong>{c.number}</strong> · {t(`ph.kind.${c.kind}`)} · {formatDateTime(c.createdAt, locale)}{c.by ? ` · ${t("ph.by", { who: personName(c.by, locale) })}` : ""}
                </div>
                <div>{c.reason}</div>
                <div className="fd-muted">{t("ph.changeMoney", { v: money(c.value), c: money(c.creditApplied), r: Number(c.refundAmount) ? `${money(c.refundAmount)} ${methodLabel(c.refundMethod === "BANK" ? "BANK_TRANSFER" : c.refundMethod, locale)}` : money(0) })}{Number(c.supplierCredit) ? ` · ${t("ph.supplierCredit")} ${money(c.supplierCredit)}` : ""}</div>
                {c.refundProofFile ? <FileLink file={c.refundProofFile} /> : null}
                <button type="button" className="btn-touch" onClick={() => openDoc({ type: "note", id: c.id })} data-testid="ph-print-note">{t("ph.printNote")}</button>
              </li>
            ))}
          </ul>
        ) : <p className="fd-muted">{t("ph.noChanges")}</p>}
      </section>

      <section className="card" data-testid="ph-audit">
        <h2>{t("ph.audit")}</h2>
        <ul className="ph-list ph-audit">
          {po.audit.map((a) => (
            <li key={a.id}>
              <span className="fd-muted">{formatDateTime(a.createdAt, locale)}</span> · <strong>{a.user?.name || "—"}</strong> · <span dir="auto">{a.summary || a.action}</span>
            </li>
          ))}
        </ul>
      </section>
      {dlg.element}
    </div>
  );
}
