import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ProductImagePreview } from "./ProductImagePreview.jsx";
import { productDisplayName } from "../utils/productName.js";
import "./PosProductSearch.css";

/** Movement (px) above which a touch on the results is a scroll, not a tap. */
const TAP_SLOP = 10;
const MENU_GAP = 6;
const MENU_MARGIN = 8;
const MENU_MIN = 120;
const MENU_MAX = 640;

const hasTouch = () =>
  typeof window !== "undefined" &&
  ((navigator.maxTouchPoints || 0) > 0 || window.matchMedia?.("(pointer: coarse)")?.matches === true);

/**
 * Bottom of what the person can see, in layout-viewport (getBoundingClientRect) coordinates.
 * On the Windows 11 touch terminal the on-screen keyboard shrinks the visual viewport, so its
 * bottom is the top of the keyboard; without VisualViewport the window height is used.
 */
function visibleBottom() {
  const vv = window.visualViewport;
  if (vv && Number.isFinite(vv.height) && vv.height > 0) return (Number(vv.offsetTop) || 0) + vv.height;
  return window.innerHeight || document.documentElement.clientHeight || 0;
}

/**
 * fix-pos: the till's product search with a touch-friendly results panel.
 *
 * - The results do not close when the box loses focus or the touch keyboard is hidden. They close
 *   on ×, Escape, picking a product (the search is cleared, ready for the next scan), clearing the
 *   search, or a tap clearly outside the box and the results (a drag / page scroll is not a tap).
 * - The results scroll on their own and are sized to the space between the box and the top of the
 *   touch keyboard (VisualViewport), so every result can be reached while the keyboard is up.
 * - A finger dragging the list scrolls it; only a tap (moved less than 10 px) adds the product.
 * - Arrow keys / Enter still pick from the box; the USB scanner (useBarcodeScanner) is untouched.
 */
export default function PosProductSearch({
  inputRef,
  search,
  setSearch,
  open,
  setOpen,
  hits,
  highlight,
  setHighlight,
  onPick,
  t,
  locale,
  currencyLabel,
}) {
  const wrapRef = useRef(null);
  const listRef = useRef(null);
  const [maxH, setMaxH] = useState(null);
  const [inputFocused, setInputFocused] = useState(false);
  const shown = open && search.trim().length > 0;
  const shownRef = useRef(shown);
  shownRef.current = shown;

  // ---- size the panel to the visible area (above the touch keyboard) ----
  const measure = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    const top = input.getBoundingClientRect().bottom + MENU_GAP;
    const room = Math.floor(visibleBottom() - top - MENU_MARGIN);
    setMaxH(Math.max(MENU_MIN, Math.min(MENU_MAX, room)));
  }, [inputRef]);

  useLayoutEffect(() => {
    if (shown) measure();
  }, [shown, measure, hits.length]);

  useEffect(() => {
    if (!shown) return undefined;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    const vv = window.visualViewport;
    vv?.addEventListener?.("resize", schedule);
    vv?.addEventListener?.("scroll", schedule);
    window.addEventListener("resize", schedule);
    // Any scroll container moving the box (page, layout column) — not the results list itself.
    const onScroll = (e) => {
      if (e.target instanceof Node && wrapRef.current?.contains(e.target)) return;
      schedule();
    };
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      vv?.removeEventListener?.("resize", schedule);
      vv?.removeEventListener?.("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [shown, measure]);

  // ---- close on a tap clearly outside (pointerdown + pointerup, no scroll in between) ----
  useEffect(() => {
    if (!shown) return undefined;
    let start = null;
    const onDown = (e) => {
      if (wrapRef.current?.contains(e.target)) {
        start = null;
        return;
      }
      // Something on top of the page (a dialog) is not "outside the search".
      if (e.target?.closest?.('[role="dialog"]')) {
        start = null;
        return;
      }
      start = { id: e.pointerId, x: e.clientX, y: e.clientY };
    };
    const onMove = (e) => {
      if (start && e.pointerId === start.id && Math.hypot(e.clientX - start.x, e.clientY - start.y) > TAP_SLOP) start = null;
    };
    const onCancel = () => {
      // The browser cancels the pointer when a touch turns into a scroll.
      start = null;
    };
    const onUp = (e) => {
      const s = start;
      start = null;
      if (!s || e.pointerId !== s.id) return;
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > TAP_SLOP) return;
      if (wrapRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("pointercancel", onCancel, true);
    document.addEventListener("pointerup", onUp, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("pointercancel", onCancel, true);
      document.removeEventListener("pointerup", onUp, true);
    };
  }, [shown, setOpen]);

  // ---- Escape closes even when the box no longer has focus (keyboard hidden) ----
  useEffect(() => {
    if (!shown) return undefined;
    const onKey = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (e.target === inputRef.current) return; // handled by the box itself
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown, setOpen, inputRef]);

  // ---- keep the highlighted row visible while using the arrow keys ----
  useEffect(() => {
    if (!shown) return;
    const el = listRef.current?.querySelector(`[data-idx="${highlight}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [highlight, shown]);

  // ---- tap vs drag on the results ----
  const gesture = useRef(null);
  const onListPointerDown = (e) => {
    gesture.current = {
      id: e.pointerId,
      type: e.pointerType,
      x: e.clientX,
      y: e.clientY,
      scrollTop: listRef.current?.scrollTop || 0,
      moved: false,
    };
  };
  const onListPointerMove = (e) => {
    const g = gesture.current;
    if (g && e.pointerId === g.id && Math.hypot(e.clientX - g.x, e.clientY - g.y) > TAP_SLOP) g.moved = true;
  };
  const onListPointerCancel = () => {
    if (gesture.current) gesture.current.moved = true;
  };
  const onListScroll = () => {
    const g = gesture.current;
    if (g && Math.abs((listRef.current?.scrollTop || 0) - g.scrollTop) > TAP_SLOP) g.moved = true;
  };
  const pickFromClick = (p) => {
    const g = gesture.current;
    gesture.current = null;
    if (g && g.moved) return; // the finger scrolled the list: not a choice
    // After a tap on a touch screen the box is not focused again, so the touch keyboard stays down;
    // the scanner works without focus.
    onPick(p, { refocus: !(g && g.type === "touch") });
  };

  const hideKeyboard = () => {
    inputRef.current?.blur();
    setInputFocused(false);
  };

  return (
    <div className={`pos-search${shown ? " is-open" : ""}`} ref={wrapRef}>
      <input
        ref={inputRef}
        className="pos-search__input"
        placeholder={t("pos.searchPlaceholder")}
        aria-label={t("pos.search.label")}
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setOpen(true);
        }}
        onFocus={() => {
          setInputFocused(true);
          setOpen(true);
        }}
        onBlur={() => setInputFocused(false)}
        onClick={() => setOpen(true)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "Enter")) setOpen(true);
          if (e.key === "Escape") {
            setOpen(false);
            return;
          }
          if (!hits.length) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setHighlight((i) => Math.min(i + 1, hits.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setHighlight((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            onPick(hits[highlight] || hits[0], { refocus: true });
          }
        }}
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-controls="pos-search-list"
        aria-expanded={shown}
        enterKeyHint="search"
        data-testid="pos-search-input"
      />
      {shown ? (
        <div
          className="pos-search__menu"
          data-testid="pos-search-menu"
          data-max-h={maxH ?? ""}
          style={maxH ? { maxHeight: `${maxH}px` } : undefined}
        >
          <div className="pos-search__head">
            <span className="pos-search__count" aria-live="polite">
              {hits.length ? t("pos.search.results", { n: hits.length }) : t("pos.searchNoResults")}
            </span>
            {inputFocused && hasTouch() ? (
              <button
                type="button"
                className="pos-search__headbtn"
                // Keep the focus where it is until the click, or the button would vanish first.
                onMouseDown={(e) => e.preventDefault()}
                onClick={hideKeyboard}
                data-testid="pos-search-hide-kb"
              >
                {t("pos.search.hideKeyboard")}
              </button>
            ) : null}
            <button
              type="button"
              className="pos-search__headbtn pos-search__close"
              aria-label={t("pos.search.close")}
              title={t("pos.search.close")}
              onClick={() => setOpen(false)}
              data-testid="pos-search-close"
            >
              ×
            </button>
          </div>
          <div
            id="pos-search-list"
            className="pos-search__list"
            role="listbox"
            ref={listRef}
            data-testid="pos-search-list"
            onPointerDown={onListPointerDown}
            onPointerMove={onListPointerMove}
            onPointerCancel={onListPointerCancel}
            onScroll={onListScroll}
          >
            {hits.length === 0 ? (
              <div className="pos-search__empty">{t("pos.searchNoResults")}</div>
            ) : (
              hits.map((p, idx) => {
                const stock = p.inventories?.[0]?.quantity ?? 0;
                const price = Number(p.price);
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="option"
                    data-idx={idx}
                    aria-selected={idx === highlight}
                    className={`pos-search__option${idx === highlight ? " is-active" : ""}`}
                    onMouseEnter={() => setHighlight(idx)}
                    onClick={() => pickFromClick(p)}
                  >
                    <ProductImagePreview url={p.imageUrl} alt="" width={48} height={48} />
                    <span className="pos-search__option-main">
                      <span className="pos-search__option-name">{productDisplayName(p, locale)}</span>
                      <span className="pos-search__option-meta">
                        {p.sku ? `SKU ${p.sku}` : p.barcode || "—"}
                        {" · "}
                        <span className={stock > 0 ? "" : "pos-search__option-out"}>{t("pos.inStock", { n: stock })}</span>
                      </span>
                    </span>
                    <span className="pos-search__option-price">
                      {price.toFixed(2)} {currencyLabel}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
