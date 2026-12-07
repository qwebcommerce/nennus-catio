/**
 * fix-tu: one global toast stack for the whole staff app (top-right, above dialogs and the till).
 *
 *   notify.success("Saved"), notify.error(message), notify.info(message)
 *
 * Works outside React too (the API client uses it). The <ToastProvider> in context/ToastContext.jsx
 * renders the stack; `useToast().showToast(message, type)` is the same thing for components.
 *
 * Automatic toasts from the API client are sent with `{ fallback: true }`: they only appear when the
 * screen does not show its own toast of the same kind for that action (see ToastContext).
 */
const listeners = new Set();
const early = [];

export function subscribeToasts(fn) {
  listeners.add(fn);
  // Messages sent before the provider mounted (rare) are shown once it does.
  while (early.length) fn(early.shift());
  return () => listeners.delete(fn);
}

function emit(type, message, opts = {}) {
  if (message == null || String(message).trim() === "") return;
  const ev = { type, message: String(message), opts };
  if (!listeners.size) {
    if (early.length < 10) early.push(ev);
    return;
  }
  for (const fn of listeners) fn(ev);
}

export const notify = {
  success: (message, opts) => emit("success", message, opts),
  error: (message, opts) => emit("error", message, opts),
  info: (message, opts) => emit("info", message, opts),
  show: (message, type = "info", opts) => emit(type, message, opts),
};

export default notify;

// For support and automated checks: `window.ncNotify.info("…")` shows a toast from the console.
if (typeof window !== "undefined") window.ncNotify = notify;
