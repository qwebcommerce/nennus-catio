import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import "./UxDialog.css";

/**
 * fix-ux: in-app dialog used instead of window.confirm / window.prompt. Escape or a click on the
 * backdrop cancels; the first field (or the cancel button) gets the focus; buttons are 44 px.
 * Children go inside a <form>, so Enter in a field confirms.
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
}) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onCancel?.();
      }
    };
    document.addEventListener("keydown", onKey);
    const el = ref.current?.querySelector("input:not([type=hidden]):not([disabled]), select, textarea") || ref.current?.querySelector("[data-ux-cancel]");
    el?.focus();
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (!open) return null;
  return createPortal(
    <div className="ux-dialog-overlay" onClick={(e) => { if (e.target === e.currentTarget && !busy) onCancel?.(); }}>
      <form
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${testId}-title`}
        className="card ux-dialog"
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
        <div className="ux-dialog__body">{children}</div>
        {error ? <div role="alert" className="ux-dialog__error" data-testid={`${testId}-error`}>{error}</div> : null}
        <div className="ux-dialog__actions">
          <button type="button" className="btn-touch ux-btn" data-ux-cancel onClick={() => onCancel?.()} disabled={busy}>
            {cancelLabel}
          </button>
          {onConfirm ? (
            <button
              type="submit"
              className={`btn-touch ux-btn ${danger ? "ux-btn--danger" : "ux-btn--primary"}`}
              disabled={busy || confirmDisabled}
              data-testid={`${testId}-confirm`}
            >
              {confirmLabel}
            </button>
          ) : null}
        </div>
      </form>
    </div>,
    document.body
  );
}
