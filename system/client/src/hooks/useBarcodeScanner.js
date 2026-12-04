import { useEffect, useRef } from "react";
import { decodeScanKey, normalizeBarcode } from "../utils/barcode.js";

/**
 * fix-hw: USB barcode scanner (keyboard wedge: types the code very fast, then Enter or Tab).
 *
 * One listener on the whole page (capture phase), so a scan works whether or not a box has focus:
 *  - a burst is a run of character keys less than `maxGapMs` apart (scanners: ~2–20 ms; people
 *    typing: 80 ms and more), ended by Enter / Tab;
 *  - when focus is in a text box the burst must have at least `minInFieldLength` characters
 *    (default 6), otherwise the box simply keeps what was typed (quantity, price, notes…);
 *  - a recognised scan never reaches the page: its Enter does not submit a form or press the
 *    focused button (no sale is completed by the scanner), and the box it was typed into gets its
 *    previous text back;
 *  - characters come from the physical key (KeyboardEvent.code), so the Arabic keyboard layout
 *    does not turn "6291041500213" into Arabic letters; Arabic-Indic digits become 0-9.
 *
 * onScan(code, { target, layoutDiffers }) is called with the normalised code.
 * Options: minLength (no box focused, default 3), minInFieldLength (default 6), maxGapMs (50),
 * scope (ref: only bursts typed inside this element, e.g. one barcode field), restore (true).
 */
export function useBarcodeScanner(onScan, enabled = true, options = {}) {
  const cb = useRef(onScan);
  cb.current = onScan;
  const opts = useRef(options);
  opts.current = options;

  useEffect(() => {
    if (!enabled) return undefined;
    let burst = null; // { chars, last, target, startValue, layoutDiffers }

    const reset = () => {
      burst = null;
    };

    const onKey = (e) => {
      const o = opts.current || {};
      const maxGap = o.maxGapMs ?? 50;
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) {
        reset();
        return;
      }
      const isEnd = e.key === "Enter" || e.key === "Tab" || e.code === "Enter" || e.code === "NumpadEnter" || e.code === "Tab";
      if (isEnd) {
        const b = burst;
        reset();
        if (!b) return;
        const code = normalizeBarcode(b.chars.join(""));
        const inField = isTextField(b.target);
        const min = inField ? (o.minInFieldLength ?? 6) : (o.minLength ?? 3);
        const fast = e.timeStamp - b.last <= maxGap * 2;
        if (!fast || code.length < min) return;
        if (o.scope && !o.scope.current?.contains(b.target)) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        if (inField && o.restore !== false) restoreValue(b.target, b.startValue);
        cb.current?.(code, { target: b.target, layoutDiffers: b.layoutDiffers });
        return;
      }
      if (e.key === "Shift" || e.key === "CapsLock" || String(e.code || "").startsWith("Shift")) return;
      const d = decodeScanKey(e);
      if (!d) {
        reset();
        return;
      }
      const now = e.timeStamp;
      if (!burst || now - burst.last > maxGap || burst.target !== e.target) {
        burst = {
          chars: [],
          last: now,
          target: e.target,
          startValue: isTextField(e.target) ? e.target.value : null,
          layoutDiffers: false,
        };
      }
      burst.chars.push(d.ch);
      burst.last = now;
      if (d.layoutDiffers) burst.layoutDiffers = true;
    };

    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled]);
}

function isTextField(el) {
  if (!el || !el.tagName) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName !== "INPUT") return false;
  const type = (el.type || "text").toLowerCase();
  return !["checkbox", "radio", "button", "submit", "reset", "file", "range", "color"].includes(type);
}

/** Put back what the box held before the scan (React-controlled inputs included). */
function restoreValue(el, value) {
  if (value == null || el.value === value) return;
  const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Short "beep" on a scan: high for found, low for not found (silent where audio is blocked). */
let audioCtx = null;
export function scanBeep(ok = true) {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioCtx = audioCtx || new AC();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.frequency.value = ok ? 1760 : 220;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + (ok ? 0.08 : 0.25));
  } catch {
    /* no audio */
  }
}
