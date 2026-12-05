import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { qatarDateTime, qatarTime, qatarToday } from "../utils/qatarTime.js";
import "./UxDialog.css";
import "./HeldCartsDialog.css";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function heldWhen(value, locale) {
  if (!value) return "—";
  const day = new Date(new Date(value).getTime() + 3 * 3600e3).toISOString().slice(0, 10);
  return day === qatarToday() ? qatarTime(value, locale) : qatarDateTime(value, locale);
}

/**
 * fix-pos: held carts on the till, in a modal (was a card in the checkout column).
 * Each cart: label, customer, item count, total, when and by whom it was held; Resume / Delete.
 * Delete asks inside the modal; resuming over a cart that has items asks before replacing it.
 * Escape (or the backdrop, or ×) closes; Escape first cancels an open question.
 */
export default function HeldCartsDialog({
  open,
  onClose,
  carts,
  customers,
  currentCount,
  onResume,
  onDelete,
  t,
  locale,
  currencyLabel,
}) {
  const ref = useRef(null);
  const [ask, setAsk] = useState(null); // { id, kind: "delete" | "replace" }
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const askRef = useRef(ask);
  askRef.current = ask;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const busyRef = useRef(busyId);
  busyRef.current = busyId;

  useEffect(() => {
    if (!open) {
      setAsk(null);
      setError("");
      return undefined;
    }
    const opener = document.activeElement;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (busyRef.current) return;
        if (askRef.current) setAsk(null);
        else closeRef.current?.();
        return;
      }
      if (e.key === "Tab" && ref.current) {
        const items = [...ref.current.querySelectorAll(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        const inside = ref.current.contains(document.activeElement);
        if (e.shiftKey && (document.activeElement === first || !inside)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    ref.current?.querySelector("[data-held-close]")?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener && typeof opener.focus === "function" && document.contains(opener)) opener.focus();
    };
  }, [open]);

  if (!open) return null;

  const customerName = (id) => {
    if (!id) return t("pos.held.walkIn");
    const c = (customers || []).find((x) => x.id === id);
    return c ? c.name || c.companyName || c.phone || "—" : "—";
  };
  const itemCount = (h) => {
    const n = Number(h.lineCount ?? h.payload?.items?.length ?? 0);
    return n === 1 ? t("pos.held.itemsOne") : t("pos.held.itemsValue", { n });
  };
  const userName = (u) => (locale === "en" ? u?.nameEn || u?.name : u?.name || u?.nameEn) || "—";

  const run = async (id, fn) => {
    setBusyId(id);
    setError("");
    try {
      await fn();
      setAsk(null);
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setBusyId("");
    }
  };

  const resume = (row) => {
    if (currentCount > 0 && !(ask && ask.id === row.id && ask.kind === "replace")) {
      setAsk({ id: row.id, kind: "replace" });
      return;
    }
    run(row.id, () => onResume(row));
  };

  return createPortal(
    <div
      className="ux-dialog-overlay pos-held-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busyId) onClose?.();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pos-held-title"
        className="card ux-dialog pos-held-dialog"
        data-testid="held-dialog"
      >
        <div className="pos-held-dialog__head">
          <h3 id="pos-held-title" className="ux-dialog__title">
            {t("pos.held.title")} <span className="pos-held-dialog__n">({carts.length})</span>
          </h3>
          <button
            type="button"
            className="btn-touch ux-btn pos-held-dialog__x"
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={() => onClose?.()}
            disabled={Boolean(busyId)}
            data-held-close
            data-testid="held-close"
          >
            ×
          </button>
        </div>
        {error ? (
          <div role="alert" className="ux-dialog__error" data-testid="held-error">
            {error}
          </div>
        ) : null}
        <div className="pos-held-dialog__body" data-testid="held-list">
          {carts.length === 0 ? (
            <p className="ux-note" data-testid="held-empty">{t("pos.heldEmpty")}</p>
          ) : (
            <>
              <p className="ux-note pos-held-dialog__hint">{t("pos.held.hint")}</p>
              <ul className="pos-held-list">
                {carts.map((h) => {
                  const pending = ask && ask.id === h.id ? ask.kind : "";
                  const busy = busyId === h.id;
                  return (
                    <li key={h.id} className={`pos-held-row${pending ? " is-asking" : ""}`} data-testid="held-row" data-id={h.id}>
                      <div className="pos-held-row__main">
                        <div className="pos-held-row__label" data-testid="held-label">
                          {h.label || t("pos.held.untitled", { id: h.id.slice(-6) })}
                        </div>
                        <dl className="pos-held-row__facts">
                          <div>
                            <dt>{t("pos.held.customer")}</dt>
                            <dd data-testid="held-customer">{customerName(h.payload?.customerId)}</dd>
                          </div>
                          <div>
                            <dt>{t("pos.held.items")}</dt>
                            <dd data-testid="held-items">{itemCount(h)}</dd>
                          </div>
                          <div>
                            <dt>{t("pos.held.total")}</dt>
                            <dd data-testid="held-total" className="pos-held-row__total">
                              {Number(h.subtotal).toFixed(2)} {currencyLabel}
                            </dd>
                          </div>
                          <div>
                            <dt>{t("pos.held.heldAt")}</dt>
                            <dd data-testid="held-when">
                              {heldWhen(h.createdAt, locale)} · {t("pos.held.heldBy", { name: userName(h.user) })}
                            </dd>
                          </div>
                        </dl>
                      </div>
                      {pending ? (
                        <div className="pos-held-row__ask" role="group" data-testid={`held-ask-${pending}`}>
                          <span className="pos-held-row__q">
                            {pending === "delete"
                              ? t("pos.held.confirmDelete")
                              : t("pos.held.confirmReplace", { n: currentCount })}
                          </span>
                          <div className="pos-held-row__actions">
                            <button type="button" className="btn-touch ux-btn" onClick={() => setAsk(null)} disabled={busy} data-testid="held-ask-no">
                              {t("pos.held.keep")}
                            </button>
                            <button
                              type="button"
                              className={`btn-touch ux-btn ${pending === "delete" ? "ux-btn--danger" : "ux-btn--primary"}`}
                              disabled={busy}
                              data-testid="held-ask-yes"
                              onClick={() => (pending === "delete" ? run(h.id, () => onDelete(h.id)) : resume(h))}
                            >
                              {pending === "delete" ? t("pos.held.confirmDeleteYes") : t("pos.held.confirmReplaceYes")}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="pos-held-row__actions">
                          <button
                            type="button"
                            className="btn-touch ux-btn ux-btn--primary"
                            disabled={Boolean(busyId)}
                            onClick={() => resume(h)}
                            data-testid="held-resume"
                          >
                            {t("pos.held.resume")}
                          </button>
                          <button
                            type="button"
                            className="btn-touch ux-btn ux-btn--danger"
                            disabled={Boolean(busyId)}
                            onClick={() => setAsk({ id: h.id, kind: "delete" })}
                            data-testid="held-delete"
                          >
                            {t("pos.held.delete")}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
