import React, { useRef } from "react";
import { useBarcodeScanner } from "../hooks/useBarcodeScanner.js";
import { normalizeBarcode } from "../utils/barcode.js";

/**
 * fix-hw: a barcode field for forms (product / variant barcode). A USB scan fills the field with the
 * right code even when Windows has the Arabic keyboard layout active, and the scanner's Enter does
 * not submit the form. Typed Arabic-Indic digits become 0-9 when the field is left.
 */
export function BarcodeInput({ value, onChange, ...rest }) {
  const ref = useRef(null);
  useBarcodeScanner((code) => onChange(code), true, { scope: ref, minInFieldLength: 3 });
  return (
    <input
      ref={ref}
      inputMode="text"
      autoComplete="off"
      {...rest}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={(e) => {
        const n = normalizeBarcode(e.target.value);
        if (n !== e.target.value) onChange(n);
        rest.onBlur?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.preventDefault(); // never submits the product form
        rest.onKeyDown?.(e);
      }}
    />
  );
}

export default BarcodeInput;
