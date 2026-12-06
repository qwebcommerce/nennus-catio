import React, { useEffect, useRef, useState } from "react";
import { useI18n } from "../context/LanguageContext.jsx";
import "./NumberInput.css";

/**
 * fix-rx: money and quantity inputs that keep exactly what is typed (docs/testing/receipts-inputs-van-returns.md).
 *
 * The bug (B2B → New delivery note → unit cost): the field showed `typed || list price`, so emptying
 * it put the list price straight back, and `<input type="number">` drops partial values such as
 * "12." or ".5" (the browser reports "" for them). The same pattern was in sales orders, purchase
 * orders, transfers / van returns, product prices and the till quantity.
 *
 * Rules for every number field:
 *  - the raw text is kept while editing: empty, "12.", ".5", "0,75" and Arabic digits (١٢٫٥) are fine;
 *  - only digits and one decimal point can be typed (no "e", "+", spinner or mouse-wheel changes);
 *  - the value is checked and converted (riyals → dirhams on the server, kg → grams …) only on blur
 *    or submit, never while typing; a field left empty or wrong shows its own error on submit.
 */

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

/** Latin digits and "." for whatever was typed or pasted (Arabic / Persian digits, "," or "٫" as the decimal mark). */
export function normalizeNumberText(raw) {
  let s = String(raw ?? "");
  s = s.replace(/[٠-٩]/g, (c) => String(AR_DIGITS.indexOf(c))).replace(/[۰-۹]/g, (c) => String(FA_DIGITS.indexOf(c)));
  s = s.replace(/[٫,]/g, ".").replace(/[\s٬‎‏]/g, "");
  return s;
}

/** True while the text can still become a number (empty and partial values included). */
export function isNumberDraft(text, { decimals = 2, negative = false } = {}) {
  if (text === "") return true;
  const re = decimals > 0 ? (negative ? /^-?\d*\.?\d*$/ : /^\d*\.?\d*$/) : negative ? /^-?\d*$/ : /^\d*$/;
  return re.test(text);
}

/**
 * Checks a typed value. Returns { value: number | null, error: i18n key | null, empty }.
 * opts: decimals (max decimals, default 2), min (default 0), allowZero (default true), required (default true), max.
 */
export function parseNumberInput(raw, { decimals = 2, min = 0, allowZero = true, required = true, max = null } = {}) {
  const text = normalizeNumberText(raw).trim();
  if (text === "" || text === "." || text === "-") return { value: null, empty: true, error: required ? "rx.input.required" : null };
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(text)) return { value: null, empty: false, error: "rx.input.notNumber" };
  const frac = text.includes(".") ? text.split(".")[1].length : 0;
  if (decimals === 0 && frac > 0 && Number(text.split(".")[1]) !== 0) return { value: null, empty: false, error: "rx.input.whole" };
  if (frac > decimals && decimals > 0 && !/^0*$/.test(text.split(".")[1].slice(decimals))) {
    return { value: null, empty: false, error: decimals === 3 ? "rx.input.decimals3" : "rx.input.decimals" };
  }
  const value = Number(text);
  if (!Number.isFinite(value)) return { value: null, empty: false, error: "rx.input.notNumber" };
  if (min != null && value < min) return { value: null, empty: false, error: "rx.input.negative" };
  if (!allowZero && value === 0) return { value: null, empty: false, error: "rx.input.zero" };
  if (max != null && value > max) return { value: null, empty: false, error: "rx.input.tooBig" };
  return { value, empty: false, error: null };
}

/** The tidy text of a finished value: "12." → "12", ".5" → "0.5", "007" → "7". */
export function tidyNumberText(raw) {
  const text = normalizeNumberText(raw).trim();
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(text)) return text;
  let [int, frac = ""] = text.replace(/^-/, "").split(".");
  int = int.replace(/^0+(?=\d)/, "") || "0";
  frac = frac.replace(/0+$/, "") ? frac : "";
  return `${text.startsWith("-") ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
}

/**
 * Text field for money / quantities whose parent keeps the raw text (forms).
 * `value` is the raw text, `onChange(text)` gets the new raw text (normalised digits), `error` an
 * i18n key or message shown under the field. On blur the text is tidied ("12." → "12").
 * Other props go to the <input> (data-testid, aria-label, disabled, required, placeholder, style …).
 */
export function NumberInput({ value, onChange, decimals = 2, negative = false, error = "", onBlur, className = "", errorTestId, inputRef, ...rest }) {
  const { t } = useI18n();
  const text = value == null ? "" : String(value);
  const msg = error ? (String(error).startsWith("rx.") ? t(error) : error) : "";
  const input = (
    <input
      {...rest}
      ref={inputRef}
      type="text"
      inputMode={decimals > 0 ? "decimal" : "numeric"}
      autoComplete="off"
      dir="ltr"
      className={`num-input${msg ? " num-input--bad" : ""}${className ? ` ${className}` : ""}`}
      aria-invalid={msg ? "true" : undefined}
      value={text}
      onChange={(e) => {
        const next = normalizeNumberText(e.target.value);
        if (isNumberDraft(next, { decimals, negative })) onChange?.(next);
      }}
      onBlur={(e) => {
        const tidy = tidyNumberText(text);
        if (tidy !== text) onChange?.(tidy);
        onBlur?.(e);
      }}
    />
  );
  if (!msg) return input;
  return (
    <>
      {input}
      <small className="num-input__error" role="alert" data-testid={errorTestId}>{msg}</small>
    </>
  );
}

/**
 * Number field whose parent keeps a NUMBER (e.g. the till quantity): the typed text is kept while the
 * field has focus; every complete value is passed on at once through `onValue(number)` (so a click
 * on "Pay" right after typing uses it); an empty or unfinished field is put back to the last value on blur.
 * `toText(number)` / `fromText(number)` convert for display (e.g. grams ↔ kg).
 */
export function DraftNumberInput({ value, onValue, decimals = 0, min = 0, allowZero = false, max = null, toText = (n) => String(n), fromText = (n) => n, ...rest }) {
  const shown = value == null ? "" : toText(value);
  const [draft, setDraft] = useState(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(null);
  }, [shown]);
  return (
    <NumberInput
      {...rest}
      decimals={decimals}
      value={draft ?? shown}
      onFocus={(e) => {
        focused.current = true;
        rest.onFocus?.(e);
      }}
      onChange={(text) => {
        setDraft(text);
        const r = parseNumberInput(text, { decimals, min, allowZero, max: null });
        if (!r.error && r.value != null) onValue?.(fromText(max != null ? Math.min(r.value, max) : r.value));
      }}
      onBlur={() => {
        focused.current = false;
        setDraft(null);
      }}
    />
  );
}

export default NumberInput;
