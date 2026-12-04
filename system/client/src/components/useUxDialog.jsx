import React, { useCallback, useEffect, useRef, useState } from "react";
import UxDialog from "./UxDialog.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import { money2, toDirhams } from "../utils/money.js";
import { fromQatarInput } from "../utils/qatarTime.js";

/**
 * fix-dlg: promise-based in-app dialogs that replace the browser's confirm / prompt pop-ups.
 *
 *   const dlg = useUxDialog();              // or useUxDialog({ variant: "shop" }) on the website
 *   if (!(await dlg.ask({ title, message, confirmLabel, danger: true }))) return;
 *   const reason = await dlg.askText({ title, label, required: true });      // string | null
 *   const v = await dlg.form({ title, fields: [...] });                      // values | null
 *   ...
 *   return <>{page}{dlg.element}</>;
 *
 * Field types: text, money (riyals, 2 decimals, > 0 unless allowZero, ≤ max), int (min..max),
 * datetime (a datetime-local value read as Qatar time), checkbox, radio (options), typed (the
 * person must type one of `match`). A field with show(values) === false is hidden and skipped.
 * Errors are shown under the field before anything is sent; validate(values) adds cross-field ones.
 */

const MONEY_RE = /^\d+([.,]\d+)?$/;

function initialValues(fields = []) {
  const v = {};
  for (const f of fields) {
    if (f.type === "checkbox") v[f.name] = Boolean(f.defaultValue);
    else if (f.type === "radio") v[f.name] = f.defaultValue ?? f.options?.[0]?.value ?? "";
    else v[f.name] = f.defaultValue == null ? "" : String(f.defaultValue);
  }
  return v;
}

export function checkField(f, raw, t) {
  const value = typeof raw === "string" ? raw.trim() : raw;
  if (f.type === "checkbox" || f.type === "radio") return "";
  if (value === "" || value == null) return f.required === false ? "" : t("dlg.required");
  if (f.type === "money") {
    if (!MONEY_RE.test(value)) return t("dlg.amountInvalid");
    if ((value.split(/[.,]/)[1] || "").length > 2) return t("dlg.amountDecimals");
    const d = toDirhams(value);
    if (d <= 0 && !(f.allowZero && d === 0)) return t("dlg.amountPositive");
    if (f.max != null && d > toDirhams(f.max)) return t("dlg.amountMax", { max: money2(toDirhams(f.max)) });
  }
  if (f.type === "int") {
    const n = Number(value);
    if (!/^\d+$/.test(value) || (f.min != null && n < f.min) || (f.max != null && n > f.max)) {
      return t("dlg.intRange", { min: String(f.min ?? 0), max: String(f.max ?? "") });
    }
  }
  if (f.type === "datetime" && !fromQatarInput(value.slice(0, 16))) return t("dlg.invalidDate");
  if (f.type === "typed") {
    const ok = (f.match || []).filter(Boolean).map((m) => String(m).trim().toLowerCase()).includes(value.toLowerCase());
    if (!ok) return t("dlg.typeMismatch");
  }
  return "";
}

function Field({ f, value, error, onChange, testId, t }) {
  const id = `${testId}-${f.name}`;
  const errId = `${id}-error`;
  const hint = f.hint || (f.type === "money" && f.max != null ? t(f.maxHintKey || "dlg.amountMaxHint", { max: money2(toDirhams(f.max)) }) : "");
  const hintId = `${id}-hint`;
  const describedBy = [hint ? hintId : "", error ? errId : ""].filter(Boolean).join(" ") || undefined;
  const err = error ? <span id={errId} className="ux-field__error" data-testid={`${id}-error`}>{error}</span> : null;
  if (f.type === "checkbox") {
    return (
      <label className="ux-check">
        <input type="checkbox" name={f.name} checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} data-testid={id} />
        <span>{f.label}</span>
      </label>
    );
  }
  if (f.type === "radio") {
    return (
      <fieldset className="ux-radios" data-testid={id}>
        {f.label ? <legend>{f.label}</legend> : null}
        {f.options.map((o) => (
          <label key={o.value} className="ux-check">
            <input type="radio" name={f.name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} data-testid={`${id}-${o.value}`} />
            <span>{o.label}</span>
          </label>
        ))}
      </fieldset>
    );
  }
  const common = {
    id,
    name: f.name,
    value,
    onChange: (e) => onChange(e.target.value),
    "aria-invalid": error ? "true" : undefined,
    "aria-describedby": describedBy,
    "aria-required": f.required === false ? undefined : "true",
    "data-testid": id,
    autoComplete: "off",
    maxLength: f.maxLength,
  };
  let input;
  if (f.type === "money") input = <input {...common} type="text" inputMode="decimal" dir="ltr" placeholder="0.00" />;
  else if (f.type === "int") input = <input {...common} type="text" inputMode="numeric" dir="ltr" />;
  else if (f.type === "datetime") input = <input {...common} type="datetime-local" dir="ltr" step="60" />;
  else input = <input {...common} type="text" />;
  return (
    <div className="ux-field">
      <label htmlFor={id}>{f.label}</label>
      {input}
      {hint ? <span id={hintId} className="ux-note" data-testid={`${id}-hint`}>{hint}</span> : null}
      {err}
    </div>
  );
}

export default function useUxDialog({ variant = "" } = {}) {
  const { t } = useI18n();
  const [state, setState] = useState(null);
  const stateRef = useRef(null);
  stateRef.current = state;
  // A page that unmounts with a dialog open answers "cancelled".
  useEffect(() => () => stateRef.current?.resolve(null), []);

  const open = useCallback((kind, opts) => new Promise((resolve) => {
    stateRef.current?.resolve(null);
    setState({ kind, opts, resolve, values: initialValues(opts.fields), errors: {} });
  }), []);

  const ask = useCallback((opts) => open("confirm", opts).then((r) => r === true), [open]);
  const form = useCallback((opts) => open("form", opts), [open]);
  const askText = useCallback(
    (opts) => open("form", { ...opts, fields: [{ name: "value", type: "text", label: opts.label, required: opts.required !== false, defaultValue: opts.defaultValue, maxLength: opts.maxLength }] })
      .then((v) => (v ? v.value : null)),
    [open],
  );

  const close = (result) => {
    const s = stateRef.current;
    if (!s) return;
    setState(null);
    s.resolve(result);
  };

  let element = null;
  if (state) {
    const { kind, opts, values, errors } = state;
    const testId = opts.testId || "dlg";
    const visible = (opts.fields || []).filter((f) => !f.show || f.show(values));
    const submit = () => {
      if (kind === "confirm") return close(true);
      const errs = {};
      for (const f of visible) {
        const e = checkField(f, values[f.name], t);
        if (e) errs[f.name] = e;
      }
      if (!Object.keys(errs).length && opts.validate) Object.assign(errs, opts.validate(values) || {});
      if (Object.keys(errs).length) {
        setState((s) => ({ ...s, errors: errs }));
        const first = visible.find((f) => errs[f.name]);
        setTimeout(() => document.querySelector(`[data-testid="${testId}"] [name="${first?.name}"]`)?.focus(), 0);
        return undefined;
      }
      const out = {};
      for (const f of visible) {
        const v = values[f.name];
        out[f.name] = f.type === "money" ? String(v).trim().replace(",", ".") : typeof v === "string" && f.type !== "text" ? v.trim() : v;
      }
      return close(out);
    };
    element = (
      <UxDialog
        open
        variant={variant}
        focusConfirm={kind === "confirm"}
        testId={testId}
        title={opts.title}
        danger={Boolean(opts.danger)}
        confirmLabel={opts.confirmLabel || t("dlg.ok")}
        cancelLabel={opts.cancelLabel || t("common.cancel")}
        onCancel={() => close(kind === "confirm" ? false : null)}
        onConfirm={submit}
      >
        {opts.message ? (Array.isArray(opts.message) ? opts.message : [opts.message]).map((m, i) => <p key={i} data-testid={i ? undefined : `${testId}-message`}>{m}</p>) : null}
        {visible.map((f) => (
          <Field
            key={f.name}
            f={f}
            t={t}
            testId={testId}
            value={values[f.name]}
            error={errors[f.name]}
            onChange={(v) => setState((s) => ({ ...s, values: { ...s.values, [f.name]: v }, errors: { ...s.errors, [f.name]: "" } }))}
          />
        ))}
      </UxDialog>
    );
  }
  return { ask, askText, form, element };
}
