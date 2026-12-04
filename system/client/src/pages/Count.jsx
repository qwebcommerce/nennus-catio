import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import { useActiveBranchId, useBranchContext } from "../context/BranchContext.jsx";
import { productDisplayName } from "../utils/productName.js";
import { scanBeep, useBarcodeScanner } from "../hooks/useBarcodeScanner.js";
import { normalizeBarcode, sameCode } from "../utils/barcode.js";
import { qatarDateTime } from "../utils/qatarTime.js";
import { PageTabs } from "../components/BizShared.jsx";

const inp = {
  padding: 10,
  borderRadius: 12,
  border: "1px solid var(--border)",
  background: "var(--bg)",
  color: "var(--text)",
};
const fld = { display: "flex", flexDirection: "column", gap: 4, minWidth: 0, fontSize: 14 };

/** fix-inv: preset reasons of an adjustment (the server keeps the same codes). */
const REASONS = ["DAMAGED", "EXPIRED", "LOST", "FOUND", "GIFT", "CORRECTION", "OTHER"];

/** One row per variant (stock is kept per variant), or per product when it has none, at `bid`. */
async function loadStockRows(bid, locale, { includeInactive = false } = {}) {
  const q = new URLSearchParams();
  q.set("branchId", bid);
  // Adjustment: draft (unpublished) products can hold stock too.
  if (includeInactive) q.set("includeInactive", "1");
  const list = await api(`/api/products?${q.toString()}`);
  const rows = [];
  for (const p of Array.isArray(list) ? list : []) {
    const vs = Array.isArray(p.variants) ? p.variants : [];
    if (vs.length) {
      for (const v of vs) {
        const st = (v.stocks || []).find((row) => row.branchId === bid);
        rows.push({ key: `${p.id}::${v.id}`, productId: p.id, variantId: v.id, product: p, variant: v, label: locale === "en" ? v.labelEn || v.label : v.label, qty: st?.quantity ?? 0 });
      }
    } else {
      const inv = (p.inventories || []).find((row) => row.branchId === bid) || p.inventories?.[0];
      rows.push({ key: p.id, productId: p.id, variantId: null, product: p, variant: null, label: "", qty: inv?.quantity ?? 0 });
    }
  }
  return rows;
}

const rowMatchesCode = (r, code) =>
  r.variant ? sameCode(r.variant.barcode, code) || sameCode(r.variant.sku, code) : sameCode(r.product?.barcode, code) || sameCode(r.product?.sku, code);

const rowHay = (r) =>
  [r.product?.name, r.product?.nameEn, r.product?.sku, r.product?.barcode, r.label, r.variant?.barcode, r.variant?.sku].filter(Boolean).join(" ").toLowerCase();

/** Stock units → what people read: grams as kg for weight goods. */
function shownQty(qty, sellBy) {
  const n = Number(qty) || 0;
  return sellBy === "WEIGHT" ? `${(n / 1000).toFixed(3)} kg` : String(n);
}

export default function Count() {
  const { t, locale } = useI18n();
  const { canModule } = useAuth();
  const branchId = useActiveBranchId();
  const [tab, setTab] = useState("count");
  const [products, setProducts] = useState([]);
  const [counts, setCounts] = useState({});
  const [msg, setMsg] = useState("");
  const [filter, setFilter] = useState("");
  const [countNote, setCountNote] = useState("");

  useEffect(() => {
    const bid = branchId;
    if (!bid) return;
    loadStockRows(bid, locale)
      .then((rows) => {
        setProducts(rows);
        const m = {};
        for (const r of rows) m[r.key] = String(r.qty);
        setCounts(m);
      })
      .catch(() => setProducts([]));
  }, [branchId]);

  // fix-hw: a scan shows that item's row and puts the cursor in its counted quantity (the scanner's
  // Enter never submits the count). Arabic keyboard layout / Arabic-Indic digits are handled.
  const onCountScan = (code) => {
    const hit = products.find((r) => rowMatchesCode(r, code));
    if (!hit) {
      scanBeep(false);
      setMsg(t("pos.barcodeMiss", { code }));
      return;
    }
    scanBeep(true);
    setMsg("");
    setFilter(code);
    setTimeout(() => {
      const el = document.querySelector(`[data-count-key="${CSS.escape(hit.key)}"]`);
      el?.focus();
      el?.select?.();
    }, 50);
  };
  // fix-inv: one scanner for both modes; in Adjustment a scan picks the product.
  const [adjScan, setAdjScan] = useState(null);
  useBarcodeScanner((code) => (tab === "adjust" ? setAdjScan({ code, at: Date.now() }) : onCountScan(code)), true);

  const submit = async (e) => {
    e.preventDefault();
    setMsg("");
    const bid = branchId;
    if (!bid) return;
    // Only counted rows that differ are sent; each becomes an ADJUSTMENT movement on the server.
    const lines = products
      .filter((r) => String(counts[r.key] ?? "") !== String(r.qty))
      .map((r) => ({
        productId: r.productId,
        ...(r.variantId ? { variantId: r.variantId } : {}),
        quantity: Math.max(0, parseInt(String(counts[r.key] ?? "0"), 10) || 0),
      }));
    if (!lines.length) {
      setMsg(t("count.done"));
      return;
    }
    try {
      // fix-inv: the note given with the count is the reason recorded in the audit log.
      await api("/api/inventory/reconcile", {
        method: "POST",
        body: { branchId: bid, lines, reason: countNote.trim() || "Stock count" },
      });
      setProducts((rows) => rows.map((r) => ({ ...r, qty: Number(counts[r.key] ?? r.qty) })));
      setCountNote("");
      setMsg(t("count.done"));
    } catch (x) {
      setMsg(x.message || t("count.failed"));
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
      <h1 style={{ margin: 0 }}>{t("count.title")}</h1>
      <PageTabs
        tabs={[
          { id: "count", label: t("inv.tabCount") },
          { id: "adjust", label: t("inv.tabAdjust") },
        ]}
        value={tab}
        onChange={(id) => { setTab(id); setMsg(""); }}
      />
      {tab === "adjust" ? (
        <Adjustment scan={adjScan} />
      ) : (
        <>
          <p style={{ margin: 0, color: "var(--muted)", fontSize: 14 }}>{t("count.intro")}</p>
          {canModule("returns", "view") ? (
            <p style={{ margin: 0, fontSize: 14 }}>
              <Link to="/damaged-stock" data-testid="damaged-link">{t("vr.damagedTitle")}</Link> — {t("vr.damagedCountHint")}
            </p>
          ) : null}

          <form className="card" onSubmit={submit}>
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.preventDefault(); // searching never submits the count
              }}
              placeholder={t("products.searchPlaceholder")}
              aria-label={t("products.searchPlaceholder")}
              style={{ ...inp, width: "100%", boxSizing: "border-box", marginBottom: 10 }}
            />
            <div style={{ overflowX: "auto", maxHeight: "60vh" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
                <thead>
                  <tr style={{ color: "var(--muted)", textAlign: "start" }}>
                    <th style={th}>{t("invoice.colProduct")}</th>
                    <th style={th}>{t("count.colQty")}</th>
                  </tr>
                </thead>
                <tbody>
                  {products.filter((p) => {
                    const needle = normalizeBarcode(filter).toLowerCase();
                    if (!needle) return true;
                    return rowHay(p).includes(needle);
                  }).map((p) => (
                    <tr key={p.key}>
                      <td style={td}>
                        {productDisplayName(p.product, locale)}
                        {p.label ? ` — ${p.label}` : ""}
                      </td>
                      <td style={td}>
                        <input
                          type="number"
                          min={0}
                          step={1}
                          aria-label={`${productDisplayName(p.product, locale)}${p.label ? ` — ${p.label}` : ""}`}
                          value={counts[p.key] ?? "0"}
                          data-count-key={p.key}
                          inputMode="numeric"
                          onChange={(e) => setCounts({ ...counts, [p.key]: e.target.value })}
                          style={{ ...inp, width: 100 }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <label style={{ ...fld, marginTop: 12, maxWidth: 480 }}>
              <span>{t("inv.countNote")}</span>
              <input
                value={countNote}
                maxLength={300}
                onChange={(e) => setCountNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
                placeholder={t("inv.countNotePh")}
                data-testid="count-note"
                style={inp}
              />
            </label>
            <button type="submit" className="btn-touch" style={{ background: "var(--accent)", color: "#fff", marginTop: 12, maxWidth: 280 }}>
              {t("count.submit")}
            </button>
            {msg ? (
              <div style={{ marginTop: 8, color: "var(--muted)" }}>{msg}</div>
            ) : null}
          </form>
        </>
      )}
    </div>
  );
}

/**
 * fix-inv: Add or Reduce the stock of one product / variant at a location, with a reason
 * (POST /api/stock-adjustments), and the adjustment history of that location.
 */
function Adjustment({ scan }) {
  const { t, locale } = useI18n();
  const { canModule } = useAuth();
  const activeBranchId = useActiveBranchId();
  const { branches = [] } = useBranchContext() || {};
  const canAdjust = canModule("warehouses", "edit");
  const [loc, setLoc] = useState(activeBranchId || "");
  const [rows, setRows] = useState([]);
  const [search, setSearch] = useState("");
  const [rowKey, setRowKey] = useState("");
  const [direction, setDirection] = useState("ADD");
  const [qty, setQty] = useState("");
  const [reasonCode, setReasonCode] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState([]);

  useEffect(() => {
    if (!loc && activeBranchId) setLoc(activeBranchId);
  }, [activeBranchId]);

  const loadHistory = (bid) =>
    api(`/api/stock-adjustments?branchId=${encodeURIComponent(bid)}&limit=50`)
      .then((list) => setHistory(Array.isArray(list) ? list : []))
      .catch(() => setHistory([]));

  useEffect(() => {
    if (!loc) return;
    loadStockRows(loc, locale, { includeInactive: true }).then(setRows).catch(() => setRows([]));
    loadHistory(loc);
  }, [loc]);

  useEffect(() => {
    if (!scan?.code) return;
    const hit = rows.find((r) => rowMatchesCode(r, scan.code));
    if (!hit) {
      scanBeep(false);
      setError(t("pos.barcodeMiss", { code: scan.code }));
      return;
    }
    scanBeep(true);
    setError("");
    setSearch("");
    setRowKey(hit.key);
    setTimeout(() => document.querySelector('[data-testid="adj-qty"]')?.focus(), 50);
  }, [scan]);

  const matches = useMemo(() => {
    const needle = normalizeBarcode(search).toLowerCase();
    const list = needle ? rows.filter((r) => rowHay(r).includes(needle)) : rows;
    return list.slice(0, 200);
  }, [rows, search]);

  const row = rows.find((r) => r.key === rowKey) || null;
  const weight = row?.product?.sellBy === "WEIGHT";
  const rowName = (r) => `${productDisplayName(r.product, locale)}${r.label ? ` — ${r.label}` : ""}`;

  // Quantity in stock units (grams for weight goods), or an error.
  const parsed = (() => {
    const raw = String(qty).trim().replace(",", ".");
    if (!raw) return { error: "" };
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return { error: t("inv.adj.errQty") };
    if (weight) {
      if (!/^\d+(\.\d{1,3})?$/.test(raw)) return { error: t("inv.adj.errKg") };
      const grams = Math.round(n * 1000);
      return grams >= 1 ? { base: grams } : { error: t("inv.adj.errQty") };
    }
    if (!Number.isInteger(n)) return { error: t("inv.adj.errWhole") };
    return { base: n };
  })();
  const onHand = row ? Number(row.qty) || 0 : null;
  const after = row && parsed.base != null ? onHand + (direction === "ADD" ? parsed.base : -parsed.base) : null;
  const belowZero = after != null && after < 0;

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    setDone("");
    if (!row) return setError(t("inv.adj.errProduct"));
    if (!String(qty).trim()) return setError(t("inv.adj.errQty"));
    if (parsed.error) return setError(parsed.error);
    if (belowZero) return setError(t("inv.adj.errBelowZero", { n: shownQty(onHand, row.product?.sellBy) }));
    if (!reasonCode) return setError(t("inv.adj.errReason"));
    if (reasonCode === "OTHER" && !note.trim()) return setError(t("inv.adj.errNote"));
    setBusy(true);
    try {
      const res = await api("/api/stock-adjustments", {
        method: "POST",
        body: {
          branchId: loc,
          productId: row.productId,
          ...(row.variantId ? { variantId: row.variantId } : {}),
          direction,
          quantity: String(qty).trim().replace(",", "."),
          unit: weight ? "KG" : "PIECE",
          reasonCode,
          note: note.trim(),
        },
      });
      setRows((list) => list.map((r) => (r.key === row.key ? { ...r, qty: res.after } : r)));
      setDone(t("inv.adj.done", { before: shownQty(res.before, res.sellBy), after: shownQty(res.after, res.sellBy) }));
      setQty("");
      setNote("");
      setReasonCode("");
      loadHistory(loc);
    } catch (x) {
      setError(x.message || t("count.failed"));
    } finally {
      setBusy(false);
    }
  };

  const reasonText = (code) => t(`inv.reason.${code}`);
  const dirBtn = (value, label) => (
    <button
      type="button"
      role="radio"
      aria-checked={direction === value}
      data-testid={`adj-dir-${value.toLowerCase()}`}
      onClick={() => setDirection(value)}
      className="btn-touch"
      style={{
        flex: "1 1 120px",
        border: `2px solid ${direction === value ? (value === "ADD" ? "var(--success, #15803d)" : "var(--danger)") : "var(--border)"}`,
        background: direction === value ? "var(--surface2)" : "transparent",
        color: "var(--text)",
        fontWeight: direction === value ? 700 : 400,
      }}
    >
      {value === "ADD" ? "+ " : "− "}{label}
    </button>
  );

  return (
    <>
      <p style={{ margin: 0, color: "var(--muted)", fontSize: 14 }}>{t("inv.adj.intro")}</p>
      {!loc ? <p className="card" style={{ margin: 0 }}>{t("inv.adj.noLocation")}</p> : null}
      {loc && canAdjust ? (
        <form className="card" onSubmit={submit} noValidate data-testid="adj-form" style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))", alignItems: "start", minWidth: 0 }}>
          <label style={fld}>
            <span>{t("inv.adj.location")}</span>
            <select value={loc} onChange={(e) => { setLoc(e.target.value); setRowKey(""); }} style={inp} data-testid="adj-location">
              {(branches.length ? branches : [{ id: loc, name: loc }]).map((b) => (
                <option key={b.id} value={b.id}>{locale === "en" ? b.nameEn || b.name : b.name}</option>
              ))}
            </select>
          </label>
          <div style={{ ...fld, gridColumn: "1 / -1" }}>
            <span>{t("inv.adj.product")}</span>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (matches.length === 1) setRowKey(matches[0].key);
                }
              }}
              placeholder={t("inv.adj.productPh")}
              aria-label={t("inv.adj.productPh")}
              data-testid="adj-search"
              style={inp}
            />
            <select value={rowKey} onChange={(e) => setRowKey(e.target.value)} style={inp} data-testid="adj-product" aria-label={t("inv.adj.product")}>
              <option value="">{t("inv.adj.pickProduct")}</option>
              {row && !matches.includes(row) ? <option value={row.key}>{rowName(row)}</option> : null}
              {matches.map((r) => (
                <option key={r.key} value={r.key}>{rowName(r)}</option>
              ))}
            </select>
          </div>
          <div style={{ ...fld, gridColumn: "1 / -1" }} role="radiogroup" aria-label={t("inv.adj.direction")}>
            <span>{t("inv.adj.direction")}</span>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {dirBtn("ADD", t("inv.adj.add"))}
              {dirBtn("REDUCE", t("inv.adj.reduce"))}
            </div>
          </div>
          <label style={fld}>
            <span>{weight ? t("inv.adj.qtyKg") : t("inv.adj.qtyPieces")}</span>
            <input
              type="text"
              inputMode={weight ? "decimal" : "numeric"}
              dir="ltr"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              placeholder={weight ? "0.000" : "0"}
              data-testid="adj-qty"
              style={inp}
            />
          </label>
          <label style={fld}>
            <span>{t("inv.adj.reason")}</span>
            <select value={reasonCode} onChange={(e) => setReasonCode(e.target.value)} style={inp} data-testid="adj-reason">
              <option value="">{t("inv.adj.pickReason")}</option>
              {REASONS.map((code) => <option key={code} value={code}>{reasonText(code)}</option>)}
            </select>
          </label>
          <label style={{ ...fld, gridColumn: "1 / -1" }}>
            <span>{t("inv.adj.note")}{reasonCode === "OTHER" ? " *" : ""}</span>
            <input
              value={note}
              maxLength={300}
              onChange={(e) => setNote(e.target.value)}
              placeholder={reasonCode === "OTHER" ? t("inv.adj.notePhOther") : t("inv.adj.notePh")}
              data-testid="adj-note"
              style={inp}
            />
          </label>
          {row ? (
            <div style={{ gridColumn: "1 / -1", display: "flex", gap: 16, flexWrap: "wrap", fontSize: 15 }} data-testid="adj-preview">
              <span>{t("inv.adj.onHand")}: <strong data-testid="adj-onhand" dir="ltr">{shownQty(onHand, row.product?.sellBy)}</strong></span>
              {after != null ? (
                <span style={{ color: belowZero ? "var(--danger)" : undefined }}>
                  {t("inv.adj.result")}: <strong data-testid="adj-result" dir="ltr">{belowZero ? "—" : shownQty(after, row.product?.sellBy)}</strong>
                </span>
              ) : null}
            </div>
          ) : null}
          {belowZero ? <div role="alert" style={{ gridColumn: "1 / -1", color: "var(--danger)" }} data-testid="adj-below-zero">{t("inv.adj.errBelowZero", { n: shownQty(onHand, row?.product?.sellBy) })}</div> : null}
          {error ? <div role="alert" style={{ gridColumn: "1 / -1", color: "var(--danger)" }} data-testid="adj-error">{error}</div> : null}
          {done ? <div role="status" style={{ gridColumn: "1 / -1", color: "var(--success, #15803d)" }} data-testid="adj-done">{done}</div> : null}
          <div style={{ gridColumn: "1 / -1" }}>
            <button type="submit" className="btn-touch" disabled={busy} data-testid="adj-submit" style={{ background: "var(--accent)", color: "#fff", width: "100%", maxWidth: 280 }}>
              {busy ? t("inv.adj.saving") : t("inv.adj.submit")}
            </button>
          </div>
        </form>
      ) : loc ? (
        <p className="card" style={{ margin: 0 }}>{t("inv.adj.readOnly")}</p>
      ) : null}

      {loc ? (
        <section className="card" style={{ minWidth: 0 }}>
          <h2 style={{ marginTop: 0, fontSize: 18 }}>{t("inv.adj.history")}</h2>
          {history.length ? (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }} data-testid="adj-history">
                <thead>
                  <tr style={{ color: "var(--muted)", textAlign: "start" }}>
                    <th style={th}>{t("inv.adj.colDate")}</th>
                    <th style={th}>{t("inv.adj.colProduct")}</th>
                    <th style={th}>{t("inv.adj.colChange")}</th>
                    <th style={th}>{t("inv.adj.colStock")}</th>
                    <th style={th}>{t("inv.adj.colReason")}</th>
                    <th style={th}>{t("inv.adj.colBy")}</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.id} data-testid="adj-row">
                      <td style={td}>{qatarDateTime(h.createdAt, locale)}</td>
                      <td style={td}>{locale === "en" ? h.productNameEn : h.productName}</td>
                      <td style={{ ...td, whiteSpace: "nowrap", color: h.direction === "ADD" ? "var(--success, #15803d)" : "var(--danger)" }} dir="ltr">
                        {h.direction === "ADD" ? "+" : "−"}{shownQty(h.quantity, h.sellBy)}
                      </td>
                      <td style={{ ...td, whiteSpace: "nowrap" }} dir="ltr">{shownQty(h.before, h.sellBy)} → {shownQty(h.after, h.sellBy)}</td>
                      <td style={td}>{reasonText(h.reasonCode)}{h.note ? ` — ${h.note}` : ""}</td>
                      <td style={td}>{h.userName || ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p style={{ margin: 0, color: "var(--muted)" }} data-testid="adj-history-empty">{t("inv.adj.historyEmpty")}</p>
          )}
        </section>
      ) : null}
    </>
  );
}

const th = { padding: 8, borderBottom: "1px solid var(--border)" };
const td = { padding: 8, borderBottom: "1px solid var(--border)" };
