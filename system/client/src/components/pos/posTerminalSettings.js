import { useCallback, useState } from "react";

/**
 * fix-pui: settings of this till terminal (kept in this browser, like the receipt paper):
 *  - autoPrint: print the receipt as soon as a sale is completed (default on = the till's behaviour so far);
 *  - defaultCustomerId: the customer a new sale starts with ("" = walk-in).
 */
const KEY = "nc-pos-terminal-v1";
export const DEFAULT_TERMINAL = Object.freeze({ autoPrint: true, defaultCustomerId: "" });

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    const o = raw ? JSON.parse(raw) : {};
    return {
      autoPrint: o.autoPrint !== false,
      defaultCustomerId: typeof o.defaultCustomerId === "string" ? o.defaultCustomerId : "",
    };
  } catch {
    return { ...DEFAULT_TERMINAL };
  }
}

export function usePosTerminalSettings() {
  const [value, setValue] = useState(load);
  const update = useCallback((patch) => {
    setValue((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* private mode: kept for this page only */
      }
      return next;
    });
  }, []);
  return [value, update];
}
