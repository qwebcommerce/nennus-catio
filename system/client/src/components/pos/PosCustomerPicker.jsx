import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, User, UserPlus, X } from "lucide-react";
import { api } from "../../api/client.js";

/**
 * fix-pui: searchable customer select of the till ("Walk-in" by default, × back to walk-in, ▾ opens
 * the list). Typing filters the loaded customers by name / phone and asks the server too (the loaded
 * list stops at 200). The person icon is decoration; the purple button opens the quick-add dialog
 * and is only there while no customer is chosen (fix-tu).
 */
export default function PosCustomerPicker({ customers, value, onChange, onFound, onAdd, t }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [typing, setTyping] = useState(false);
  const [remote, setRemote] = useState([]);
  const [hi, setHi] = useState(0);
  const wrapRef = useRef(null);
  const inputRef = useRef(null);
  const selected = customers.find((c) => c.id === value) || null;
  const display = selected ? selected.name + (selected.phone ? ` — ${selected.phone}` : "") : "";

  useEffect(() => {
    if (!typing) setText(display);
  }, [display, typing]);

  const q = typing ? text.trim().toLowerCase() : "";
  useEffect(() => {
    if (!q || q.length < 2) {
      setRemote([]);
      return undefined;
    }
    let live = true;
    const timer = setTimeout(() => {
      api(`/api/customers?q=${encodeURIComponent(q)}`)
        .then((rows) => live && setRemote(Array.isArray(rows) ? rows : []))
        .catch(() => {});
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);

  const options = useMemo(() => {
    const seen = new Set();
    const out = [];
    const match = (c) => !q || c.name?.toLowerCase().includes(q) || String(c.phone || "").toLowerCase().includes(q);
    for (const c of [...customers, ...remote]) {
      if (!c?.id || seen.has(c.id) || !match(c)) continue;
      seen.add(c.id);
      out.push(c);
      if (out.length >= 60) break;
    }
    return out;
  }, [customers, remote, q]);

  useEffect(() => setHi(0), [q]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (!wrapRef.current?.contains(e.target)) {
        setOpen(false);
        setTyping(false);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open]);

  const pick = (c) => {
    if (c && !customers.some((x) => x.id === c.id)) onFound?.(c);
    onChange(c ? c.id : "");
    setTyping(false);
    setOpen(false);
  };

  // Row 0 is "Walk-in".
  const rows = [null, ...options];

  return (
    <div className={`pui-group pui-cust${value ? " pui-cust--picked" : ""}`} ref={wrapRef} data-testid="pos-customer" data-picked={value ? "1" : "0"}>
      <span className="pui-addon pui-addon--icon" aria-hidden>
        <User size={18} />
      </span>
      <div className="pui-cust__box">
        <input
          ref={inputRef}
          className="pui-input pui-cust__input"
          value={typing ? text : display}
          placeholder={t("pos.walkIn")}
          aria-label={t("pos.customer")}
          role="combobox"
          aria-expanded={open}
          aria-controls="pos-customer-list"
          aria-autocomplete="list"
          autoComplete="off"
          data-testid="pos-customer-input"
          onFocus={() => {
            setTyping(true);
            setText("");
            setOpen(true);
          }}
          onChange={(e) => {
            setTyping(true);
            setText(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setOpen(false);
              setTyping(false);
              inputRef.current?.blur();
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(true);
              setHi((i) => Math.min(i + 1, rows.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setHi((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter" && open) {
              e.preventDefault();
              pick(rows[hi] ?? null);
            }
          }}
        />
        {value ? (
          <button type="button" className="pui-cust__clear" onClick={() => pick(null)} aria-label={t("pui.customerClear")} title={t("pui.customerClear")} data-testid="pos-customer-clear">
            <X size={16} aria-hidden />
          </button>
        ) : null}
        <button
          type="button"
          className="pui-cust__caret"
          tabIndex={-1}
          aria-label={t("pui.customerList")}
          onClick={() => {
            setOpen((v) => !v);
            setTyping(false);
          }}
        >
          <ChevronDown size={18} aria-hidden />
        </button>
        {open ? (
          <ul className="pui-cust__list" id="pos-customer-list" role="listbox" data-testid="pos-customer-list">
            {rows.map((c, i) => (
              <li key={c?.id || "walk-in"} role="option" aria-selected={(c?.id || "") === value}>
                <button
                  type="button"
                  className={`pui-cust__option${i === hi ? " is-active" : ""}${(c?.id || "") === value ? " is-selected" : ""}`}
                  onMouseEnter={() => setHi(i)}
                  onClick={() => pick(c)}
                  data-testid="pos-customer-option"
                  data-id={c?.id || ""}
                >
                  <span className="pui-cust__name">{c ? c.name : t("pos.walkIn")}</span>
                  {c?.phone ? <span className="pui-cust__phone">{c.phone}</span> : null}
                </button>
              </li>
            ))}
            {q && !options.length ? <li className="pui-cust__none">{t("pos.searchNoResults")}</li> : null}
          </ul>
        ) : null}
      </div>
      {/* fix-tu: "Add customer" only while the sale is for a walk-in; once a customer is chosen the
          add-new controls are hidden (× back to walk-in brings them back). */}
      {value ? null : (
        <button type="button" className="pui-addon pui-addon--primary pui-addon--end" onClick={onAdd} aria-label={t("pui.addCustomer")} title={t("pui.addCustomer")} data-testid="pos-customer-add">
          <UserPlus size={20} aria-hidden />
        </button>
      )}
    </div>
  );
}
