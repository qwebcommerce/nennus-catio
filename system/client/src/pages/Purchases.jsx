import React, { useEffect, useState } from "react";
import { api, editErrorMessage, isStaleEdit } from "../api/client.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import "./Ops.css";
import useUxDialog from "../components/useUxDialog.jsx";
import { formatDateTime } from "../utils/qatarDate.js";
import { useActiveBranchId } from "../context/BranchContext.jsx";
import { scanBeep, useBarcodeScanner } from "../hooks/useBarcodeScanner.js";
import { sameCode } from "../utils/barcode.js";

const inp = {
  boxSizing: "border-box",
  minWidth: 0,
  padding: 12,
  borderRadius: 12,
  border: "1px solid var(--border)",
  background: "var(--bg)",
  color: "var(--text)",
};

export default function Purchases() {
  const { t, locale } = useI18n();
  const dlg = useUxDialog();
  const { user } = useAuth();
  const { showToast } = useToast();
  const nameOf = (row) => (locale === "en" ? row?.nameEn || row?.name : row?.name || row?.nameEn) || "";
  const branchId = useActiveBranchId();
  const [suppliers, setSuppliers] = useState([]);
  const [supplierId, setSupplierId] = useState("");
  const [products, setProducts] = useState([]);
  const [lines, setLines] = useState([{ productId: "", quantity: "1", unitCost: "" }]);
  // fix-hw: a scanned product goes into the receiving lines (same product again: quantity + 1); the
  // scanner's Enter never submits the purchase. Works with the Arabic keyboard layout.
  const [scanMsg, setScanMsg] = useState("");
  useBarcodeScanner((code) => {
    let key = "";
    for (const p of products) {
      const v = (p.variants || []).find((x) => x.isActive !== false && (sameCode(x.barcode, code) || sameCode(x.sku, code)));
      if (v) { key = `${p.id}::${v.id}`; break; }
      if (!(p.variants || []).length && (sameCode(p.barcode, code) || sameCode(p.sku, code))) { key = p.id; break; }
    }
    if (!key) {
      scanBeep(false);
      setScanMsg(t("pos.barcodeMiss", { code }));
      return;
    }
    scanBeep(true);
    setScanMsg("");
    setLines((prev) => {
      const same = prev.findIndex((l) => l.productId === key);
      if (same >= 0) return prev.map((l, i) => (i === same ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l));
      const empty = prev.findIndex((l) => !l.productId);
      if (empty >= 0) return prev.map((l, i) => (i === empty ? { ...l, productId: key } : l));
      return [...prev, { productId: key, quantity: "1", unitCost: "" }];
    });
  }, true);
  const [note, setNote] = useState("");
  const [updateProductCost, setUpdateProductCost] = useState(true);
  const [list, setList] = useState([]);
  const [msg, setMsg] = useState("");
  const [newSupplier, setNewSupplier] = useState({ name: "", phone: "", isFreight: false, paymentTermsDays: "" });
  const [editingSupplierId, setEditingSupplierId] = useState("");
  const [editSupplier, setEditSupplier] = useState({ name: "", phone: "" });
  // fix-ops: field errors of the quick-supplier form ({ name, paymentTermsDays, form }) and of the row editor.
  const [supErr, setSupErr] = useState({});
  const [supBusy, setSupBusy] = useState(false);
  const [editErr, setEditErr] = useState({});
  /** fix-ops: success is the app's toast (as in Settings); a failure is a toast plus the alert at the top. */
  const ok = (text) => { setMsg(""); showToast(text, "success"); };
  const fail = (text) => { setMsg(text); showToast(text, "error"); };
  /** Client checks of a supplier form, the same rules as the server. */
  const checkSupplier = (f) => {
    const e = {};
    if (!String(f.name || "").trim()) e.name = t("ops.sup.nameRequired");
    const terms = String(f.paymentTermsDays ?? "").trim();
    if (terms !== "" && (!/^\d+$/.test(terms) || Number(terms) > 365)) e.paymentTermsDays = t("ops.sup.termsInvalid");
    return e;
  };
  /** A server refusal goes under its field when it names one, else above the form. */
  const supplierError = (err) => (err?.code === "TERMS_INVALID" ? { paymentTermsDays: err.message } : { form: err?.message || t("purchases.failed") });

  useEffect(() => {
    api("/api/suppliers")
      .then(setSuppliers)
      .catch(() => setSuppliers([]));
  }, []);

  useEffect(() => {
    const bid = branchId;
    if (!bid) return;
    const q = new URLSearchParams();
    q.set("branchId", bid);
    api(`/api/products?${q.toString()}`)
      .then(setProducts)
      .catch(() => setProducts([]));
  }, [branchId]);

  const loadPurchases = () => {
    const bid = branchId;
    const p = new URLSearchParams();
    if (bid) p.set("branchId", bid);
    return api(`/api/purchases?${p.toString()}`).then(setList);
  };

  useEffect(() => {
    loadPurchases().catch(() => setList([]));
  }, [branchId]);

  const addSupplier = async (e) => {
    e.preventDefault();
    const errs = checkSupplier(newSupplier);
    setSupErr(errs);
    if (Object.keys(errs).length) {
      // Focus the first field that needs attention.
      setTimeout(() => document.querySelector(".ops-sup-form .ux-field--invalid input")?.focus(), 0);
      return;
    }
    setMsg("");
    setSupBusy(true);
    try {
      const s = await api("/api/suppliers", {
        method: "POST",
        body: {
          name: newSupplier.name.trim(),
          phone: newSupplier.phone.trim() || undefined,
          isFreight: newSupplier.isFreight,
          paymentTermsDays: newSupplier.paymentTermsDays === "" ? null : Number(newSupplier.paymentTermsDays),
        },
      });
      setSuppliers((prev) => [...prev, s].sort((a, b) => a.name.localeCompare(b.name)));
      setSupplierId(s.id);
      setNewSupplier({ name: "", phone: "", isFreight: false, paymentTermsDays: "" });
      setSupErr({});
      ok(t("ops.sup.added", { name: s.name }));
    } catch (err) {
      const fe = supplierError(err);
      setSupErr(fe);
      showToast(fe.form || fe.paymentTermsDays, "error");
    } finally {
      setSupBusy(false);
    }
  };

  /** A supplier with purchase history cannot be deleted: it is paused instead (and hidden from new purchases). */
  const toggleSupplier = async (s) => {
    setMsg("");
    try {
      const row = await api(`/api/suppliers/${s.id}`, { method: "PATCH", body: { isActive: s.isActive === false, version: s.version } });
      setSuppliers((prev) => prev.map((x) => (x.id === row.id ? row : x)));
      if (row.isActive === false && supplierId === row.id) setSupplierId("");
      ok(t(row.isActive === false ? "ops.sup.deactivated" : "ops.sup.activated", { name: row.name }));
    } catch (err) {
      fail(editErrorMessage(err, t));
      if (isStaleEdit(err)) api("/api/suppliers").then(setSuppliers).catch(() => {});
    }
  };

  const startEditSupplier = (s) => {
    setEditErr({});
    setEditingSupplierId(s.id);
    setEditSupplier({ name: s.name || "", phone: s.phone || "", isFreight: Boolean(s.isFreight), paymentTermsDays: s.paymentTermsDays ?? "", version: s.version });
  };

  const saveSupplier = async () => {
    if (!editingSupplierId) return;
    const errs = checkSupplier(editSupplier);
    setEditErr(errs);
    if (Object.keys(errs).length) return;
    let s;
    try {
      s = await api(`/api/suppliers/${editingSupplierId}`, {
        method: "PATCH",
        body: {
          name: editSupplier.name.trim(),
          phone: editSupplier.phone.trim() || null,
          isFreight: Boolean(editSupplier.isFreight),
          paymentTermsDays: editSupplier.paymentTermsDays === "" ? null : Number(editSupplier.paymentTermsDays),
          version: editSupplier.version,
        },
      });
    } catch (err) {
      if (isStaleEdit(err)) fail(editErrorMessage(err, t));
      else {
        const fe = supplierError(err);
        setEditErr(fe);
        showToast(fe.form || fe.paymentTermsDays, "error");
      }
      if (isStaleEdit(err)) {
        // NFR-13: reload the supplier someone else saved and show it in the form again.
        const rows = await api("/api/suppliers").catch(() => null);
        if (Array.isArray(rows)) {
          setSuppliers(rows);
          const fresh = rows.find((row) => row.id === editingSupplierId);
          if (fresh) startEditSupplier(fresh);
        }
      }
      return;
    }
    setSuppliers((prev) =>
      prev.map((row) => (row.id === s.id ? s : row)).sort((a, b) => a.name.localeCompare(b.name)),
    );
    setEditingSupplierId("");
    setEditErr({});
    ok(t("ops.sup.saved", { name: s.name }));
  };

  const deleteSupplier = async (id) => {
    if (!(await dlg.ask({ title: t("dlg.deleteSupplierTitle"), message: t("purchases.deleteSupplierConfirm"), confirmLabel: t("common.delete"), danger: true, testId: "dlg-supplier-delete" }))) return;
    setMsg("");
    try {
      await api(`/api/suppliers/${id}`, { method: "DELETE" });
    } catch (err) {
      fail(err.message || t("purchases.failed"));
      return;
    }
    const gone = suppliers.find((s) => s.id === id);
    setSuppliers((prev) => prev.filter((s) => s.id !== id));
    if (supplierId === id) setSupplierId("");
    if (editingSupplierId === id) setEditingSupplierId("");
    ok(t("ops.sup.deleted", { name: gone?.name || "" }));
  };

  const submit = async (e) => {
    e.preventDefault();
    setMsg("");
    const bid = branchId;
    if (!bid) {
      fail(t("purchases.needBranch"));
      return;
    }
    const items = [];
    for (const l of lines) {
      if (!l.productId) continue;
      const unitCost = Number.parseFloat(String(l.unitCost).replace(",", "."));
      if (!Number.isFinite(unitCost) || unitCost < 0) {
        fail(t("purchases.invalidCost"));
        return;
      }
      const [productId, variantId] = String(l.productId).split("::");
      items.push({
        productId,
        ...(variantId ? { variantId } : {}),
        quantity: Math.max(1, parseInt(String(l.quantity), 10) || 1),
        unitCost,
      });
    }
    if (!items.length) {
      fail(t("purchases.needLines"));
      return;
    }
    if (!supplierId) {
      fail(t("purchases.needSupplier"));
      return;
    }
    try {
      await api("/api/purchases/receive", {
        method: "POST",
        body: {
          branchId: bid,
          supplierId,
          note: note.trim() || undefined,
          updateProductCost,
          items,
        },
      });
      setLines([{ productId: "", quantity: "1", unitCost: "" }]);
      setNote("");
      await loadPurchases();
      ok(t("purchases.done"));
    } catch (x) {
      fail(x.message || t("purchases.failed"));
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <h1 style={{ margin: 0 }}>{t("purchases.title")}</h1>
      <p style={{ margin: 0, color: "var(--muted)", fontSize: 14 }}>{t("purchases.intro")}</p>
      {msg ? <div role="alert" className="vr-alert" data-testid="purchases-msg">{msg}</div> : null}

      <form className="card ops-sup-form" onSubmit={addSupplier} noValidate data-testid="supplier-form">
        <strong>{t("purchases.newSupplier")}</strong>
        <p className="ops-sup-form__note">{t("ops.sup.requiredNote")}</p>
        {supErr.form ? <div role="alert" className="vr-alert" data-testid="supplier-form-error">{supErr.form}</div> : null}
        <label className={`ux-field${supErr.name ? " ux-field--invalid" : ""}`}>
          <span>{t("purchases.supplierName")}<span className="ops-req" aria-hidden="true">*</span></span>
          <input
            value={newSupplier.name}
            onChange={(e) => { setNewSupplier({ ...newSupplier, name: e.target.value }); if (supErr.name) setSupErr({ ...supErr, name: "" }); }}
            aria-required="true"
            aria-invalid={supErr.name ? "true" : "false"}
            aria-describedby={supErr.name ? "sup-name-err" : undefined}
            data-testid="supplier-name"
          />
          {supErr.name ? <span id="sup-name-err" className="ops-field-error" role="alert" data-testid="supplier-name-error">{supErr.name}</span> : null}
        </label>
        <label className="ux-field">
          <span>{t("customers.phone")}</span>
          <input
            type="tel"
            value={newSupplier.phone}
            onChange={(e) => setNewSupplier({ ...newSupplier, phone: e.target.value })}
            data-testid="supplier-phone"
          />
        </label>
        <label className={`ux-field${supErr.paymentTermsDays ? " ux-field--invalid" : ""}`}>
          <span>{t("so.termsDays")}</span>
          <input
            type="number"
            min="0"
            max="365"
            inputMode="numeric"
            value={newSupplier.paymentTermsDays}
            onChange={(e) => { setNewSupplier({ ...newSupplier, paymentTermsDays: e.target.value }); if (supErr.paymentTermsDays) setSupErr({ ...supErr, paymentTermsDays: "" }); }}
            aria-invalid={supErr.paymentTermsDays ? "true" : "false"}
            data-testid="supplier-terms"
          />
          {supErr.paymentTermsDays ? <span className="ops-field-error" role="alert" data-testid="supplier-terms-error">{supErr.paymentTermsDays}</span> : null}
        </label>
        <label className="biz-check ops-sup-form__check">
          <input type="checkbox" checked={newSupplier.isFreight} onChange={(e) => setNewSupplier({ ...newSupplier, isFreight: e.target.checked })} />
          <span>{t("so.isFreight")}</span>
        </label>
        <div className="ops-sup-form__actions">
          <button type="submit" className="btn-touch ux-btn ux-btn--primary" disabled={supBusy} data-testid="supplier-add">
            {supBusy ? t("pos.processing") : t("ops.sup.add")}
          </button>
        </div>
      </form>

      {suppliers.length ? (
        <div className="card" style={{ overflowX: "auto" }}>
          <strong>{t("purchases.editSupplier")}</strong>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, marginTop: 10 }}>
            <tbody>
              {suppliers.map((s) => (
                <tr key={s.id} style={{ borderTop: "1px solid var(--border)" }}>
                  {editingSupplierId === s.id ? (
                    <>
                      <td style={{ padding: 6 }}>
                        <input
                          value={editSupplier.name}
                          onChange={(e) => setEditSupplier({ ...editSupplier, name: e.target.value })}
                          style={{ ...inp, minHeight: 44, ...(editErr.name ? { borderColor: "var(--danger)" } : {}) }}
                          aria-label={t("purchases.supplierName")}
                          aria-invalid={editErr.name ? "true" : "false"}
                          data-testid="supplier-edit-name"
                        />
                        {editErr.name ? <div className="ops-field-error" role="alert" data-testid="supplier-edit-name-error">{editErr.name}</div> : null}
                        {editErr.form ? <div className="ops-field-error" role="alert">{editErr.form}</div> : null}
                      </td>
                      <td style={{ padding: 6 }}>
                        <input
                          value={editSupplier.phone}
                          onChange={(e) => setEditSupplier({ ...editSupplier, phone: e.target.value })}
                          style={{ ...inp, minHeight: 44, width: 140 }}
                          aria-label={t("customers.phone")}
                        />
                      </td>
                      <td style={{ padding: 6 }}>
                        <input
                          type="number"
                          min="0"
                          max="365"
                          aria-label={t("so.termsDays")}
                          placeholder={t("so.termsDays")}
                          value={editSupplier.paymentTermsDays}
                          onChange={(e) => setEditSupplier({ ...editSupplier, paymentTermsDays: e.target.value })}
                          style={{ ...inp, minHeight: 44, width: 90, ...(editErr.paymentTermsDays ? { borderColor: "var(--danger)" } : {}) }}
                        />
                        {editErr.paymentTermsDays ? <div className="ops-field-error" role="alert">{editErr.paymentTermsDays}</div> : null}
                        <label className="biz-check" style={{ display: "inline-flex" }}>
                          <input type="checkbox" checked={Boolean(editSupplier.isFreight)} onChange={(e) => setEditSupplier({ ...editSupplier, isFreight: e.target.checked })} />
                          <span>{t("so.isFreight")}</span>
                        </label>
                      </td>
                      <td style={{ padding: 6, whiteSpace: "nowrap" }}>
                        <button type="button" className="btn-touch ux-btn ux-btn--primary" onClick={saveSupplier} style={{ marginInlineEnd: 6 }} data-testid="supplier-edit-save">
                          {t("common.save")}
                        </button>
                        <button type="button" className="btn-touch ux-btn" onClick={() => setEditingSupplierId("")}>
                          {t("common.cancel")}
                        </button>
                      </td>
                    </>
                  ) : (
                    <>
                      <td style={{ padding: 6, opacity: s.isActive === false ? 0.55 : 1 }}>
                        {s.name}
                        {s.isActive === false ? ` · ${t("setup.inactive")}` : ""}
                      </td>
                      <td style={{ padding: 6 }}>{s.phone || "—"}</td>
                      <td style={{ padding: 6 }}>
                        {s.isFreight ? <span className="biz-badge">{t("so.freightCompany")}</span> : null}
                        {s.paymentTermsDays != null ? <span className="biz-badge">{t("so.netDays", { n: s.paymentTermsDays })}</span> : null}
                      </td>
                      <td style={{ padding: 6, whiteSpace: "nowrap" }}>
                        <button type="button" className="btn-touch ux-btn" onClick={() => startEditSupplier(s)} style={{ marginInlineEnd: 6 }}>
                          {t("common.edit")}
                        </button>
                        <button type="button" className="btn-touch ux-btn" onClick={() => toggleSupplier(s)} style={{ marginInlineEnd: 6 }}>
                          {s.isActive === false ? t("shop.activate") : t("shop.deactivate")}
                        </button>
                        <button
                          type="button"
                          className="btn-touch"
                          onClick={() => deleteSupplier(s.id)}
                          style={{ background: "var(--danger)", color: "#fff" }}
                        >
                          {t("common.delete")}
                        </button>
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <form className="card" onSubmit={submit} style={{ display: "grid", gap: 12 }}>
        <div className="page-form-grid">
          <label className="page-form-field">
            <span>{t("purchases.supplier")}</span>
            <select required value={supplierId} onChange={(e) => setSupplierId(e.target.value)} style={{ ...inp, minHeight: 44 }}>
              <option value="">{t("common.none")}</option>
              {suppliers.filter((s) => s.isActive !== false).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="page-form-field">
            <span>{t("returns.note")}</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} style={inp} />
          </label>
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
          <input type="checkbox" checked={updateProductCost} onChange={(e) => setUpdateProductCost(e.target.checked)} />
          {t("purchases.updateCost")}
        </label>
        <strong>{t("purchases.lines")}</strong>
        {scanMsg ? <div role="alert" style={{ color: "var(--danger)" }} data-testid="purchase-scan-msg">{scanMsg}</div> : null}
        {lines.map((line, i) => (
          <div key={i} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <select
              value={line.productId}
              onChange={(e) => {
                const next = [...lines];
                next[i] = { ...next[i], productId: e.target.value };
                setLines(next);
              }}
              style={{ ...inp, flex: 1, minWidth: 180, minHeight: 44 }}
            >
              <option value="">{t("returns.pickProduct")}</option>
              {products.flatMap((p) =>
                Array.isArray(p.variants) && p.variants.length
                  ? p.variants
                      .filter((v) => v.isActive !== false)
                      .map((v) => (
                        <option key={`${p.id}::${v.id}`} value={`${p.id}::${v.id}`}>
                          {nameOf(p)} — {locale === "en" ? v.labelEn || v.label : v.label}
                        </option>
                      ))
                  : [
                      <option key={p.id} value={p.id}>
                        {nameOf(p)}
                      </option>,
                    ],
              )}
            </select>
            <input
              type="number"
              min={1}
              placeholder={`${t("invoice.colQty")}${products.find((p) => p.id === String(line.productId).split("::")[0])?.sellBy === "WEIGHT" ? ` (${t("po.grams")})` : ""}`}
              value={line.quantity}
              onChange={(e) => {
                const next = [...lines];
                next[i] = { ...next[i], quantity: e.target.value };
                setLines(next);
              }}
              style={{ ...inp, width: 80, minHeight: 44 }}
            />
            <input
              type="text"
              inputMode="decimal"
              placeholder={`${t("purchases.unitCost")}${products.find((p) => p.id === String(line.productId).split("::")[0])?.sellBy === "WEIGHT" ? ` (${t("pos.perKg")})` : ""}`}
              value={line.unitCost}
              onChange={(e) => {
                const next = [...lines];
                next[i] = { ...next[i], unitCost: e.target.value };
                setLines(next);
              }}
              style={{ ...inp, width: 120, minHeight: 44 }}
            />
            <button
              type="button"
              className="btn-touch"
              onClick={() => setLines(lines.filter((_, j) => j !== i))}
              disabled={lines.length < 2}
            >
              {t("returns.removeLine")}
            </button>
          </div>
        ))}
        <button
          type="button"
          className="btn-touch"
          onClick={() => setLines([...lines, { productId: "", quantity: "1", unitCost: "" }])}
          style={{ background: "var(--surface2)", maxWidth: 200 }}
        >
          {t("returns.addLine")}
        </button>
        <button type="submit" className="btn-touch" style={{ background: "var(--accent)", color: "#fff", maxWidth: 320 }}>
          {t("purchases.submit")}
        </button>
      </form>

      <div className="card" style={{ overflowX: "auto" }}>
        <strong>{t("purchases.recent")}</strong>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14, marginTop: 12 }}>
          <thead>
            <tr style={{ color: "var(--muted)", textAlign: "start" }}>
              <th style={th}>{t("returns.colDate")}</th>
              <th style={th}>{t("purchases.colSupplier")}</th>
              <th style={th}>{t("returns.colItems")}</th>
            </tr>
          </thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td style={td}>{formatDateTime(p.createdAt, locale)}</td>
                <td style={td}>{p.supplier?.name || "—"}</td>
                <td style={td}>
                  {p.items?.map((it) => `${nameOf(it.product) || "?"} ×${it.quantity} @${Number(it.unitCost).toFixed(2)}`).join(locale === "en" ? ", " : "، ")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {dlg.element}
    </div>
  );
}

const th = { padding: "8px 6px", borderBottom: "1px solid var(--border)" };
const td = { padding: "8px 6px", borderBottom: "1px solid var(--border)" };
