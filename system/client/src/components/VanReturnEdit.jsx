import React, { useEffect, useMemo, useState } from "react";
import { api, isStaleEdit } from "../api/client.js";
import { useI18n } from "../context/LanguageContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import { branchDisplayName } from "../utils/displayLabels.js";
import { formatDateTime } from "../utils/qatarDate.js";
import StockLineEditor, { baseQuantity, productName, readProofFile } from "./StockLineEditor.jsx";
import { NumberInput, parseNumberInput } from "./NumberInput.jsx";
import UxDialog from "./UxDialog.jsx";
import "./VanReturnEdit.css";

/**
 * fix-rx: change or delete a van return, always with a reason (docs/testing/receipts-inputs-van-returns.md).
 *
 * Who (the server checks the same):
 *  - still in the van: whoever may record returns (returns → create); van staff only their own
 *    returns (recorded or collected by them);
 *  - received at the warehouse: returns → delete ("Change or delete a return after it was
 *    received"), never van staff;
 *  - the payment to the customer: also returns → refund.
 * Deleting never removes the return: it stays in the history as "Deleted" with who, when and why.
 */
export function vanReturnRights(row, { user, canModule, ownVanId }) {
  if (!row || row.status === "VOIDED") return { change: false, money: false };
  const money = canModule("returns", "refund");
  if (row.status === "IN_VAN") {
    if (!canModule("returns", "create")) return { change: false, money: false };
    if (ownVanId) {
      const mine = user?.id && (row.createdByUserId === user.id || row.collectedByUserId === user.id || row.createdBy?.id === user.id || row.collectedBy?.id === user.id);
      if (ownVanId !== row.vanBranch?.id || !mine) return { change: false, money: false };
    }
    return { change: true, money };
  }
  if (ownVanId || !canModule("returns", "delete")) return { change: false, money: false };
  return { change: true, money };
}

const REASON_MIN = 3;

function ReasonField({ value, onChange, label, error, testId }) {
  const { t } = useI18n();
  return (
    <label className="vr-field rx-vr-reason">
      <span>{label}</span>
      <textarea value={value} onChange={(e) => onChange(e.target.value)} rows={2} maxLength={500} required data-testid={testId} aria-invalid={error ? "true" : undefined} />
      {error ? <small className="num-input__error" role="alert">{t("rx.vr.reasonNeeded")}</small> : null}
    </label>
  );
}

/** The edit form: lines (with condition and photo), customer, amount owed, payment, reason. */
export function VanReturnEditForm({ row, detail, rights, onSaved, onCancel }) {
  const { t, locale } = useI18n();
  const { showToast } = useToast();
  const [products, setProducts] = useState([]);
  const [lines, setLines] = useState(() =>
    (detail?.lines || []).map((l) => ({
      key: l.id,
      id: l.id,
      productId: l.product?.id,
      variantId: l.variant?.id || "",
      unit: l.unit,
      quantity: String(l.enteredQty),
      condition: l.condition,
      photo: null,
      photoUrl: l.photoUrl || null,
    })),
  );
  const [customerName, setCustomerName] = useState(row.customerName || "");
  const [customerPhone, setCustomerPhone] = useState(row.customerPhone || "");
  const [note, setNote] = useState(detail?.note || row.note || "");
  const [amount, setAmount] = useState(String(Number(row.amountOwed || 0)));
  const [amountErr, setAmountErr] = useState("");
  const [payment, setPayment] = useState("KEEP");
  const [payRef, setPayRef] = useState(row.paidReference || "");
  const [proof, setProof] = useState(null);
  const [reason, setReason] = useState("");
  const [reasonErr, setReasonErr] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const received = row.status === "RECEIVED";

  useEffect(() => {
    api("/api/products").then((rows) => setProducts((rows || []).filter((p) => p.takesStock !== false))).catch(() => setProducts([]));
  }, []);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    const r = reason.trim();
    setReasonErr(r.length < REASON_MIN);
    const a = parseNumberInput(amount, { decimals: 2, min: 0 });
    setAmountErr(a.error || "");
    if (r.length < REASON_MIN || a.error) return setError(t("rx.fixFields"));
    const out = [];
    for (const l of lines) {
      const p = byId.get(l.productId);
      if (!p) continue;
      const v = (p.variants || []).find((x) => x.id === l.variantId) || null;
      if (p.variants?.length && !v) return setError(t("transfer.pickVariant", { name: productName(p, locale) }));
      if (baseQuantity(l, p, v) == null) return setError(t("transfer.badQty", { name: productName(p, locale) }));
      if (l.condition === "DAMAGED" && !l.photo && !l.photoUrl) return setError(t("vr.photoRequired", { name: productName(p, locale) }));
      out.push({
        ...(l.id ? { id: l.id } : {}),
        productId: l.productId,
        variantId: l.variantId || null,
        unit: l.unit,
        quantity: String(l.quantity).replace(",", "."),
        condition: l.condition || "GOOD",
        ...(l.condition === "DAMAGED" && l.photo ? { photo: { dataBase64: l.photo } } : {}),
      });
    }
    if (!out.length) return setError(t("returns.needLines"));
    const method = payment === "KEEP" ? null : payment;
    if (method === "BANK" && !proof && !(row.paidMethod === "BANK" && row.proofUrl)) return setError(t("vr.proofMissing"));
    // Payment: a new choice, or the same paid method with a new reference / proof.
    const keepPaid = !method && row.paymentStatus === "PAID" && (proof || payRef !== (row.paidReference || ""));
    const payBody = !rights.money ? null : method ? { method, reference: payRef, ...(proof ? { proof } : {}) } : keepPaid ? { method: row.paidMethod, reference: payRef, ...(proof ? { proof } : {}) } : null;
    setBusy(true);
    try {
      const saved = await api(`/api/van-returns/${row.id}`, {
        method: "PATCH",
        body: {
          version: row.version,
          reason: r,
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          note,
          ...(rights.money ? { amountOwed: String(a.value) } : {}),
          lines: out,
          ...(payBody ? { payment: payBody } : {}),
        },
      });
      showToast(t("rx.vr.saved", { ref: row.reference }), "success");
      await onSaved(saved);
    } catch (x) {
      const msg = isStaleEdit(x) ? t("common.staleEdit") : x.message;
      setError(msg);
      showToast(msg, "error");
      if (isStaleEdit(x)) await onSaved(null);
    } finally {
      setBusy(false);
    }
  };

  const proofKept = row.proofUrl && row.paidMethod === "BANK" ? row.proofName : null;
  return (
    <form className="vr-sub rx-vr-edit" onSubmit={submit} data-testid="return-edit-form" noValidate>
      <h3>{t("rx.vr.editTitle", { ref: row.reference })}</h3>
      <p className="vr-muted" data-testid="return-edit-hint">
        {received ? t("rx.vr.editHintReceived") : t("rx.vr.editHintInVan")}
        {received && row.receivedBranch ? ` (${branchDisplayName(row.receivedBranch, locale)})` : ""}
      </p>
      {error ? <div role="alert" className="vr-alert" data-testid="return-edit-error">{error}</div> : null}
      <div className="vr-grid">
        <label className="vr-field">
          <span>{t("vr.customerName")}</span>
          <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} data-testid="edit-customer-name" />
        </label>
        <label className="vr-field">
          <span>{t("vr.customerPhone")}</span>
          <input type="tel" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} data-testid="edit-customer-phone" />
        </label>
      </div>
      <strong>{t("returns.lines")}</strong>
      <StockLineEditor products={products} lines={lines} setLines={setLines} t={t} locale={locale} withCondition onMessage={setInfo} />
      {info ? <div className="vr-muted" role="status">{info}</div> : null}
      <div className="vr-grid">
        {rights.money ? (
          <>
            <label className="vr-field">
              <span>{t("vr.amountOwed")}</span>
              <NumberInput value={amount} onChange={setAmount} decimals={2} error={amountErr} errorTestId="edit-amount-error" data-testid="edit-amount" />
            </label>
            <label className="vr-field">
              <span>{t("rx.vr.payment")}</span>
              <select value={payment} onChange={(e) => setPayment(e.target.value)} data-testid="edit-payment">
                <option value="KEEP">{t("rx.vr.payKeep")} · {row.paymentStatus === "PAID" ? `${t("vr.paid")} · ${t(`vr.method.${row.paidMethod}`)}` : t("vr.unpaid")}</option>
                {row.paymentStatus === "PAID" ? <option value="NONE">{t("rx.vr.payUnpaid")}</option> : null}
                <option value="CASH">{t("rx.vr.payCash")}</option>
                <option value="BANK">{t("rx.vr.payBank")}</option>
              </select>
            </label>
            {payment === "CASH" || payment === "BANK" || row.paymentStatus === "PAID" ? (
              <label className="vr-field">
                <span>{t("vr.payReference")}</span>
                <input value={payRef} onChange={(e) => setPayRef(e.target.value)} data-testid="edit-pay-reference" />
              </label>
            ) : null}
            {payment === "BANK" || (payment === "KEEP" && row.paidMethod === "BANK") ? (
              <label className="vr-field">
                <span>{proofKept ? t("vr.proofOptional") : t("vr.proofRequired")}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  aria-label={t("vr.proof")}
                  data-testid="edit-proof"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    try {
                      setProof(file ? await readProofFile(file) : null);
                    } catch {
                      setError(t("vr.proofBad"));
                    }
                  }}
                />
                {proof ? <span className="vr-muted">{t("vr.proofReady", { name: proof.fileName })}</span> : proofKept ? <span className="vr-muted">{t("rx.vr.keepProof", { name: proofKept })}</span> : null}
              </label>
            ) : null}
          </>
        ) : null}
        <label className="vr-field">
          <span>{t("transfer.note")}</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} data-testid="edit-note" />
        </label>
      </div>
      <ReasonField value={reason} onChange={(v) => { setReason(v); if (v.trim().length >= REASON_MIN) { setReasonErr(false); setError(""); } }} label={t("rx.vr.reason")} error={reasonErr} testId="edit-reason" />
      <div className="vr-actions">
        <button type="submit" className="btn-touch vr-btn vr-btn--primary" disabled={busy} data-testid="edit-save">{busy ? t("common.loading") : t("rx.vr.saveChanges")}</button>
        <button type="button" className="btn-touch vr-btn vr-btn--ghost" onClick={onCancel} disabled={busy}>{t("common.cancel")}</button>
      </div>
    </form>
  );
}

/** Delete (void) with a required reason, in the app's own dialog. */
export function VanReturnDeleteDialog({ row, open, onDone, onCancel }) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const [reason, setReason] = useState("");
  const [reasonErr, setReasonErr] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) { setReason(""); setReasonErr(false); setError(""); }
  }, [open]);
  const confirm = async () => {
    const r = reason.trim();
    if (r.length < REASON_MIN) { setReasonErr(true); return; }
    setBusy(true);
    setError("");
    try {
      await api(`/api/van-returns/${row.id}/void`, { method: "POST", body: { version: row.version, reason: r } });
      showToast(t("rx.vr.deleted", { ref: row.reference }), "success");
      await onDone(true);
    } catch (x) {
      const msg = isStaleEdit(x) ? t("common.staleEdit") : x.message;
      setError(msg);
      showToast(msg, "error");
      if (isStaleEdit(x)) await onDone(false);
    } finally {
      setBusy(false);
    }
  };
  const extra = [];
  if (row.status === "RECEIVED") extra.push(t("rx.vr.deleteReceived"));
  if (row.paymentStatus === "PAID") extra.push(t("rx.vr.deletePaid", { amount: `${Number(row.amountOwed || 0).toFixed(2)} ${t("common.currency")}` }));
  return (
    <UxDialog
      open={open}
      title={t("rx.vr.deleteTitle", { ref: row.reference })}
      confirmLabel={t("rx.vr.deleteConfirm")}
      cancelLabel={t("common.cancel")}
      onConfirm={confirm}
      onCancel={onCancel}
      danger
      busy={busy}
      error={error}
      testId="return-delete-dialog"
    >
      <p>{t("rx.vr.deleteBody")}</p>
      {extra.map((x) => <p key={x} className="vr-muted">{x}</p>)}
      <ReasonField value={reason} onChange={(v) => { setReason(v); if (v.trim().length >= REASON_MIN) setReasonErr(false); }} label={t("rx.vr.reasonDelete")} error={reasonErr} testId="delete-reason" />
    </UxDialog>
  );
}

/** "Deleted by … · when · why" and the change history of a return. */
export function VanReturnVoidInfo({ row }) {
  const { t, locale } = useI18n();
  if (row.status !== "VOIDED") return null;
  const who = row.voidedBy ? (locale === "en" ? row.voidedBy.nameEn || row.voidedBy.name : row.voidedBy.name || row.voidedBy.nameEn) : "—";
  return (
    <p className="rx-vr-voided" data-testid="return-voided-info">
      <strong>{t("rx.vr.deletedBy")}:</strong> {who} · {formatDateTime(row.voidedAt, locale)}
      {row.voidReason ? <> · <strong>{t("rx.vr.deleteReason")}:</strong> {row.voidReason}</> : null}
    </p>
  );
}

const ACTION_KEYS = {
  VAN_RETURN_CREATE: "rx.vr.hist.CREATE",
  VAN_RETURN_EDIT: "rx.vr.hist.EDIT",
  VAN_RETURN_PAY: "rx.vr.hist.PAY",
  VAN_RETURN_RECEIVE: "rx.vr.hist.RECEIVE",
  VAN_RETURN_VOID: "rx.vr.hist.VOID",
};

export function VanReturnHistory({ row }) {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState(null);
  useEffect(() => {
    api(`/api/van-returns/${row.id}/history`).then(setRows).catch(() => setRows([]));
  }, [row.id, row.version]);
  if (!rows || rows.length < 2) return null;
  return (
    <details className="rx-vr-history" data-testid="return-history">
      <summary>{t("rx.vr.history")} ({rows.length})</summary>
      <ol>
        {rows.map((h) => (
          <li key={h.id}>
            <strong>{t(ACTION_KEYS[h.action] || h.action)}</strong> · {formatDateTime(h.at, locale)} · {h.by ? (locale === "en" ? h.by.nameEn || h.by.name : h.by.name || h.by.nameEn) : "—"}
            {h.reason ? <> · <em>{h.reason}</em></> : null}
          </li>
        ))}
      </ol>
    </details>
  );
}
