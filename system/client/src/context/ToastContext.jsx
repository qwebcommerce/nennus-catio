import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Info, X, XCircle } from "lucide-react";
import { useI18n } from "./LanguageContext.jsx";
import { notify, subscribeToasts } from "../lib/notify.js";

/**
 * fix-tu: the app's one toast stack — fixed top-right in English and Arabic, above dialogs and
 * the till. Success / info close by themselves after a few seconds; errors stay longer (9 s) or
 * until closed. The same message twice (a double submit) is shown once. At most MAX toasts at a time.
 *
 * Toasts come from `useToast().showToast(message, type)` or `notify.success/error/info` (lib/notify.js).
 * The API client sends "fallback" toasts for every save: they are dropped when the screen shows
 * its own toast of the same kind for that action, so nothing is said twice.
 */
const ToastContext = createContext(null);

let toastId = 0;
const MAX = 4;
const DURATION = { success: 4000, info: 5000, error: 9000 };
/** How long an automatic (fallback) toast waits for the screen's own toast. */
const FALLBACK_DELAY = { success: 650, info: 650, error: 400 };
/** A fallback already on screen is replaced by the screen's own toast within this time. */
const REPLACE_WINDOW = 3000;

const ICONS = {
  success: CheckCircle2,
  error: XCircle,
  info: Info,
};

export function ToastProvider({ children }) {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const [toasts, setToasts] = useState([]);
  const list = useRef([]);
  const timers = useRef(new Map());
  const pending = useRef(new Set());
  const lastExplicit = useRef({});

  const commit = useCallback((next) => {
    list.current = next;
    setToasts(next);
  }, []);

  const dismiss = useCallback(
    (id) => {
      const timer = timers.current.get(id);
      if (timer) clearTimeout(timer);
      timers.current.delete(id);
      if (list.current.some((x) => x.id === id)) commit(list.current.filter((x) => x.id !== id));
    },
    [commit]
  );

  const arm = useCallback(
    (id, duration) => {
      const old = timers.current.get(id);
      if (old) clearTimeout(old);
      timers.current.delete(id);
      if (duration > 0) timers.current.set(id, setTimeout(() => dismiss(id), duration));
    },
    [dismiss]
  );

  const show = useCallback(
    (type, message, opts = {}, fallback = false) => {
      const duration = opts.sticky ? 0 : opts.duration ?? DURATION[type] ?? DURATION.info;
      const same = list.current.find((x) => x.type === type && x.message === message);
      if (same) {
        // Double submit / repeated error: keep one toast and restart its timer.
        const next = list.current.map((x) =>
          x.id === same.id ? { ...x, count: x.count + 1, bump: (x.bump || 0) + 1, duration, fallback: x.fallback && fallback } : x
        );
        commit(next);
        arm(same.id, duration);
        return same.id;
      }
      const id = ++toastId;
      let next = [...list.current, { id, type, message, duration, fallback, count: 1, at: Date.now() }];
      while (next.length > MAX) {
        const drop = next[0];
        const timer = timers.current.get(drop.id);
        if (timer) clearTimeout(timer);
        timers.current.delete(drop.id);
        next = next.slice(1);
      }
      commit(next);
      arm(id, duration);
      return id;
    },
    [arm, commit]
  );

  const add = useCallback(
    ({ type = "info", message, opts = {} }) => {
      const kind = ICONS[type] ? type : "info";
      const text = opts.key ? tRef.current(opts.key) : String(message ?? "");
      if (!text.trim()) return null;
      if (opts.fallback) {
        const queuedAt = Date.now();
        const entry = { type: kind, timer: null };
        entry.timer = setTimeout(() => {
          pending.current.delete(entry);
          if ((lastExplicit.current[kind] || 0) >= queuedAt - 150) return;
          show(kind, text, opts, true);
        }, FALLBACK_DELAY[kind] ?? 600);
        pending.current.add(entry);
        return null;
      }
      const now = Date.now();
      lastExplicit.current[kind] = now;
      for (const entry of [...pending.current]) {
        if (entry.type !== kind) continue;
        clearTimeout(entry.timer);
        pending.current.delete(entry);
      }
      const stale = list.current.filter((x) => x.fallback && x.type === kind && now - x.at < REPLACE_WINDOW);
      for (const x of stale) dismiss(x.id);
      return show(kind, text, opts, false);
    },
    [dismiss, show]
  );

  useEffect(() => subscribeToasts(add), [add]);

  useEffect(
    () => () => {
      for (const timer of timers.current.values()) clearTimeout(timer);
      for (const entry of pending.current) clearTimeout(entry.timer);
    },
    []
  );

  const showToast = useCallback((message, type = "info", opts = {}) => add({ type, message, opts }), [add]);

  const value = useMemo(() => ({ showToast, dismiss, notify }), [showToast, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-stack" aria-live="polite" aria-relevant="additions" data-testid="toast-stack">
        {toasts.map((x) => {
          const Icon = ICONS[x.type] || ICONS.info;
          return (
            <div
              key={x.id}
              className={`toast toast--${x.type}`}
              role={x.type === "error" ? "alert" : "status"}
              aria-live={x.type === "error" ? "assertive" : "polite"}
              data-testid="toast"
              data-type={x.type}
            >
              <span className="toast__icon" aria-hidden="true">
                <Icon size={18} strokeWidth={2.25} />
              </span>
              <span className="toast__msg" dir="auto">
                {x.message}
              </span>
              <button
                type="button"
                className="toast__close"
                onClick={() => dismiss(x.id)}
                aria-label={t("tu.toast.close")}
                title={t("tu.toast.close")}
                data-testid="toast-close"
              >
                <X size={18} strokeWidth={2.25} />
              </button>
              {x.duration > 0 ? (
                <span key={x.bump || 0} className="toast__timer" style={{ animationDuration: `${x.duration}ms` }} aria-hidden="true" />
              ) : null}
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside ToastProvider");
  return ctx;
}
