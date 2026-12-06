import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import "./UxDialog.css";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * fix-ux: in-app dialog used instead of the browser's confirm / prompt pop-ups. Escape or a click on the
 * backdrop cancels; the first field (or the cancel button) gets the focus; buttons are 44 px.
 * Children go inside a <form>, so Enter in a field confirms.
 * fix-dlg: Tab stays inside the dialog (focus trap), the focus goes back to what opened it, and
 * variant="shop" draws it in the customer website's theme (rendered inside .site-public).
 */
export default function UxDialog({
  open,
  title,
  children,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  danger = false,
  busy = false,
  confirmDisabled = false,
  error = "",
  testId = "ux-dialog",
  variant = "",
  focusConfirm = false,
  className = "",
}) {
  const ref = useRef(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement;
    const onKey = (e) => {
      if (e.key === "Escape" && !busyRef.current) {
        e.preventDefault();
        e.stopPropagation();
        cancelRef.current?.();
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
    const el = ref.current?.querySelector("input:not([type=hidden]):not([disabled]):not([type=checkbox]):not([type=radio]), select, textarea")
      || ref.current?.querySelector("input[type=radio]:checked:not([disabled]), input[type=checkbox]:not([disabled])")
      || (focusConfirm ? ref.current?.querySelector("[type=submit]:not([disabled])") : null)
      || ref.current?.querySelector("[data-ux-cancel]");
    el?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener && typeof opener.focus === "function" && document.contains(opener)) opener.focus();
    };
  }, [open]);
  if (!open) return null;
  const shop = variant === "shop";
  const host = (shop && document.querySelector(".site-public")) || document.body;
  const btn = shop ? "button ux-btn" : "btn-touch ux-btn";
  const confirmClass = danger ? "ux-btn--danger" : shop ? "button--primary" : "ux-btn--primary";
  return createPortal(
    <div className={`ux-dialog-overlay${shop ? " ux-dialog-overlay--shop" : ""}`} onClick={(e) => { if (e.target === e.currentTarget && !busy) onCancel?.(); }}>
      <form
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${testId}-title`}
        aria-describedby={`${testId}-body`}
        className={`${shop ? "ux-dialog ux-dialog--shop" : "card ux-dialog"}${className ? ` ${className}` : ""}`}
        data-testid={testId}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          // React events bubble through portals: never let this submit reach a page form.
          e.stopPropagation();
          if (!busy && !confirmDisabled) onConfirm?.();
        }}
      >
        <h3 id={`${testId}-title`} className="ux-dialog__title">{title}</h3>
        <div id={`${testId}-body`} className="ux-dialog__body">{children}</div>
        {error ? <div role="alert" className="ux-dialog__error" data-testid={`${testId}-error`}>{error}</div> : null}
        <div className="ux-dialog__actions">
          <button type="button" className={`${btn}${shop ? " button--secondary" : ""}`} data-ux-cancel data-testid={`${testId}-cancel`} onClick={() => onCancel?.()} disabled={busy}>
            {cancelLabel}
          </button>
          {onConfirm ? (
            <button
              type="submit"
              className={`${btn} ${confirmClass}`}
              disabled={busy || confirmDisabled}
              data-testid={`${testId}-confirm`}
            >
              {confirmLabel}
            </button>
          ) : null}
        </div>
      </form>
    </div>,
    host
  );
}
