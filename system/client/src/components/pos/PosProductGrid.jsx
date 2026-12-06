import React, { useEffect, useMemo, useRef, useState } from "react";
import { ImageIcon, RotateCcw } from "lucide-react";
import { useSafeImageSrc } from "../../hooks/useSafeImageSrc.js";
import { productDisplayName } from "../../utils/productName.js";
import { normalizeBarcode } from "../../utils/barcode.js";

const PAGE = 48;

/** On-hand quantity at the till's location: variants added up; weight goods in kilograms. */
export function productStock(p) {
  const variants = (p.variants || []).filter((v) => v.isActive !== false);
  const raw = variants.length
    ? variants.reduce((s, v) => s + Number(v.stocks?.[0]?.quantity ?? 0), 0)
    : Number(p.inventories?.[0]?.quantity ?? 0);
  return p.sellBy === "WEIGHT" ? Number((raw / 1000).toFixed(3)) : raw;
}

/** Price shown on the card: the lowest active variant price, else the product price. */
export function productCardPrice(p) {
  const variants = (p.variants || []).filter((v) => v.isActive !== false);
  if (variants.length) return Math.min(...variants.map((v) => Number(v.price)));
  return Number(p.price);
}

function CardImage({ url }) {
  const src = useSafeImageSrc(url);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (!src || failed) {
    return (
      <span className="pui-card__ph" aria-hidden>
        <ImageIcon size={34} strokeWidth={1.5} />
      </span>
    );
  }
  return <img className="pui-card__img" src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />;
}

function label(row, locale) {
  if (!row) return "";
  if (locale === "en" && row.nameEn?.trim()) return row.nameEn.trim();
  return row.name || row.nameEn || "";
}

/**
 * fix-pui: the till's product browser (right panel). Category and brand filters (each with a reset),
 * a name search with a reset, and a grid of cards: quantity badge (purple in stock, red at 0), image
 * or a grey placeholder, name (2 lines), price. Out-of-stock cards are tinted. A tap on a card adds
 * it (variants / weight goods ask first; the till's stock rule applies). The grid scrolls inside the
 * panel and renders 48 cards at a time (more as it is scrolled).
 */
export default function PosProductGrid({ products, categories, onPick, currencyLabel, t, locale }) {
  const [categoryId, setCategoryId] = useState("");
  const [brandId, setBrandId] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const scrollRef = useRef(null);
  const sentinelRef = useRef(null);

  const brands = useMemo(() => {
    const m = new Map();
    for (const p of products) if (p.brand?.id && !m.has(p.brand.id)) m.set(p.brand.id, p.brand);
    return [...m.values()].sort((a, b) => label(a, locale).localeCompare(label(b, locale)));
  }, [products, locale]);

  const shown = useMemo(() => {
    const q = normalizeBarcode(query).toLowerCase();
    return products.filter((p) => {
      if (p?.isActive === false) return false;
      if (categoryId && p.categoryId !== categoryId) return false;
      if (brandId && p.brandId !== brandId) return false;
      if (!q) return true;
      return (
        (p.name && p.name.toLowerCase().includes(q)) ||
        (p.nameEn && p.nameEn.toLowerCase().includes(q)) ||
        (p.sku && String(p.sku).toLowerCase().includes(q)) ||
        (p.barcode && String(p.barcode).toLowerCase().includes(q))
      );
    });
  }, [products, categoryId, brandId, query]);

  useEffect(() => {
    setLimit(PAGE);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [categoryId, brandId, query]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return undefined;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setLimit((n) => n + PAGE);
      },
      { root: scrollRef.current, rootMargin: "400px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [shown.length, limit]);

  const visible = shown.slice(0, limit);

  return (
    <section className="pui-browser" aria-label={t("pui.browser")} data-testid="pos-browser">
      <div className="pui-browser__filters">
        <div className="pui-group">
          <select
            className="pui-input pui-select"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            aria-label={t("products.category")}
            data-testid="pos-filter-category"
          >
            <option value="">{t("pui.allCategories")}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {label(c, locale)}
              </option>
            ))}
          </select>
          <button type="button" className="pui-addon pui-addon--end" onClick={() => setCategoryId("")} aria-label={t("pui.resetCategory")} title={t("pui.resetCategory")} data-testid="pos-filter-category-reset">
            <RotateCcw size={18} aria-hidden />
          </button>
        </div>
        {brands.length ? (
          <div className="pui-group">
            <select
              className="pui-input pui-select"
              value={brandId}
              onChange={(e) => setBrandId(e.target.value)}
              aria-label={t("pui.brand")}
              data-testid="pos-filter-brand"
            >
              <option value="">{t("pui.allBrands")}</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {label(b, locale)}
                </option>
              ))}
            </select>
            <button type="button" className="pui-addon pui-addon--end" onClick={() => setBrandId("")} aria-label={t("pui.resetBrand")} title={t("pui.resetBrand")} data-testid="pos-filter-brand-reset">
              <RotateCcw size={18} aria-hidden />
            </button>
          </div>
        ) : null}
        <div className="pui-group pui-group--wide">
          <input
            className="pui-input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("pui.searchItemName")}
            aria-label={t("pui.searchItemName")}
            enterKeyHint="search"
            autoComplete="off"
            data-testid="pos-grid-search"
          />
          <button type="button" className="pui-addon pui-addon--end" onClick={() => setQuery("")} aria-label={t("pui.resetSearch")} title={t("pui.resetSearch")} data-testid="pos-grid-search-reset">
            <RotateCcw size={18} aria-hidden />
          </button>
        </div>
      </div>
      <div className="pui-browser__scroll" ref={scrollRef} data-testid="pos-grid-scroll">
        {visible.length ? (
          <ul className="pui-grid" data-testid="pos-grid" data-count={shown.length}>
            {visible.map((p) => {
              const stock = productStock(p);
              const out = !(stock > 0);
              const name = productDisplayName(p, locale);
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    className={`pui-card${out ? " is-out" : ""}`}
                    onClick={() => onPick(p)}
                    data-testid="pos-card"
                    data-id={p.id}
                    aria-label={`${name} · ${t("pui.qty", { n: stock })} · ${productCardPrice(p).toFixed(2)} ${currencyLabel}`}
                  >
                    <span className={`pui-card__badge${out ? " is-out" : ""}`} data-testid="pos-card-qty">
                      {t("pui.qty", { n: stock })}
                    </span>
                    <span className="pui-card__media">
                      <CardImage url={p.imageUrl} />
                    </span>
                    <span className="pui-card__name">{name}</span>
                    <span className="pui-card__price">
                      {currencyLabel} {productCardPrice(p).toFixed(2)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="pui-browser__none" data-testid="pos-grid-empty">{t("pui.noProducts")}</p>
        )}
        {shown.length > limit ? (
          <div ref={sentinelRef} className="pui-browser__more">
            <button type="button" className="pui-btn-outline" onClick={() => setLimit((n) => n + PAGE)} data-testid="pos-grid-more">
              {t("pui.loadMore", { n: shown.length - limit })}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
