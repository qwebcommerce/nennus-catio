import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTillKind } from "../lib/locationKinds.js";
import PosSubNav from "../components/PosSubNav.jsx";
import { Link } from "react-router-dom";
import { api } from "../api/client.js";
import { InvoicePrint } from "../components/InvoicePrint.jsx";
import {
  PAYMENT_METHOD_IDS,
  PaymentMethodIconGroup,
  SPLIT_PAYMENT_METHOD_IDS,
  SplitPaymentToggle,
} from "../components/PaymentMethodControls.jsx";
import { scanBeep, useBarcodeScanner } from "../hooks/useBarcodeScanner.js";
import { normalizeBarcode, sameCode } from "../utils/barcode.js";
import { useCartStore } from "../store/cartStore.js";
import { useActiveBranchId, useActiveBranchLabel, useBranchContext } from "../context/BranchContext.jsx";
import { useI18n } from "../context/LanguageContext.jsx";
import useUxDialog from "../components/useUxDialog.jsx";
import { usePrintSettings } from "../context/PrintSettingsContext.jsx";
import { buildReceiptPlainText } from "../utils/receiptText.js";
import { isUnitPriceAtOrBelowCost } from "../utils/saleCostWarning.js";
import { productDisplayName } from "../utils/productName.js";
import PosProductSearch from "../components/PosProductSearch.jsx";
import HeldCartsDialog from "../components/HeldCartsDialog.jsx";
import { useOrgCurrency } from "../lib/orgCurrency.js";
import { useAuth } from "../context/AuthContext.jsx";
import { lineDirhams, riyals, toDirhams } from "../utils/money.js";
import { TillDeliveryFields, emptyTillDelivery, tillDeliveryBody } from "../components/TillDeliveryFields.jsx";
import { printDocument } from "../utils/printDocument.js";
import { DrawerSlip, OpenDrawerButton } from "../components/TillDrawer.jsx";
import { Barcode, Building2, Camera, Check, FileText, Menu, Percent, Plus, RefreshCw, Scissors, Settings as SettingsIcon, SlidersHorizontal } from "lucide-react";
import { useToast } from "../context/ToastContext.jsx";
import PosCartTable from "../components/pos/PosCartTable.jsx";
import PosProductGrid, { productStock } from "../components/pos/PosProductGrid.jsx";
import PosCustomerPicker from "../components/pos/PosCustomerPicker.jsx";
import PosCameraScan from "../components/pos/PosCameraScan.jsx";
import UxDialog from "../components/UxDialog.jsx";
import { AddCustomerDialog, DiscountDialog, GroomingDialog, HoldDialog, ItemPromptDialog, SettingsDialog, TermsDialog } from "../components/pos/PosDialogs.jsx";
import { usePosTerminalSettings } from "../components/pos/posTerminalSettings.js";
import { cartLineKey } from "../store/cartStore.js";
import "../components/pos/PosLayout.css";

function round2(n) {
  return Math.round(n * 100) / 100;
}

export default function POS() {
  const { classFor, sizes: paperSizes, setSizes: setPaperSizes } = usePrintSettings();
  const { showToast } = useToast();
  // fix-pui: settings of this terminal (auto-print, default customer).
  const [terminal, setTerminal] = usePosTerminalSettings();
  const { label: currencyLabel } = useOrgCurrency();
  const { t, locale } = useI18n();
  const dlg = useUxDialog();
  const branchId = useActiveBranchId();
  const branchName = useActiveBranchLabel(locale);
  const { activeBranch, branches, setActiveBranchId, canChooseBranch } = useBranchContext();
  const { user, can, canModule, isManager } = useAuth();
  const isManagerish = Boolean(isManager);
  /** Complimentary goods: manager / owner (complimentary → create). The server checks it again. */
  const canGiveFree = canModule("complimentary", "create");
  const tillKind = activeBranch?.kind || "SHOP";
  // FR-30: opening the till asks which location (shop or van) it sells from.
  const tillKey = `till:location:${user?.id || ""}`;
  const [tillConfirmedId, setTillConfirmedId] = useState(() => {
    try {
      return sessionStorage.getItem(tillKey) || "";
    } catch {
      return "";
    }
  });
  const tillChoices = useMemo(
    () =>
      (branches || []).filter(
        (b) =>
          b.isActive !== false &&
          isTillKind(b.kind) &&
          (canChooseBranch || b.id === activeBranch?.id),
      ),
    [branches, canChooseBranch, activeBranch?.id],
  );
  const tillConfirmed = Boolean(activeBranch) && tillConfirmedId === activeBranch.id;
  const chooseTill = (id) => {
    if (canChooseBranch) setActiveBranchId(id);
    setTillConfirmedId(id);
    try {
      sessionStorage.setItem(tillKey, id);
    } catch {
      /* ignore */
    }
  };
  const tillOpen =
    Boolean(activeBranch) && activeBranch.isActive !== false && isTillKind(tillKind) && tillConfirmed;
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchHighlight, setSearchHighlight] = useState(0);
  const [categoryId, setCategoryId] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("CASH");
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [splitRows, setSplitRows] = useState([
    { method: "CASH", amount: "" },
    { method: "CARD", amount: "" },
  ]);
  const [loading, setLoading] = useState(false);
  const [lastSale, setLastSale] = useState(null);
  const [msg, setMsg] = useState("");
  const [customers, setCustomers] = useState([]);
  const [customerId, setCustomerId] = useState(() => terminal.defaultCustomerId || "");
  const resetCustomer = () => setCustomerId(terminal.defaultCustomerId || "");
  // fix-pui: the till's dialogs and the phone's Cart / Products tabs.
  const [discountOpen, setDiscountOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [termsOpen, setTermsOpen] = useState(false);
  const [holdOpen, setHoldOpen] = useState(false);
  const [addCustomerOpen, setAddCustomerOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [groomingOpen, setGroomingOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState("cart");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  // fix-rb: till sale "for delivery" (becomes a delivery job on the assignment screen).
  const [tillDelivery, setTillDelivery] = useState(emptyTillDelivery);
  const [discountInput, setDiscountInput] = useState("");
  const [holdLabel, setHoldLabel] = useState("");
  const [heldList, setHeldList] = useState([]);
  // fix-pos: held carts are listed in a modal opened from "Held carts (n)".
  const [heldOpen, setHeldOpen] = useState(false);
  const [copyDone, setCopyDone] = useState(false);
  const [couponInput, setCouponInput] = useState("");
  /** مبلغ يُدفع الآن عند البيع الجزئي بالآجل (يُترك فارغاً للدفع الكامل) */
  const [payNowInput, setPayNowInput] = useState("");
  // fix-tu: card / online "Customer pays only part" switch, and the "Leave QAR X as due" choice.
  const [payPart, setPayPart] = useState(false);
  const [leaveDue, setLeaveDue] = useState(false);
  const [openCashSession, setOpenCashSession] = useState(null);
  const [orderNote, setOrderNote] = useState("");
  const [discountReason, setDiscountReason] = useState("");
  const [cashTendered, setCashTendered] = useState("");
  const [paymentReference, setPaymentReference] = useState("");
  const [payLink, setPayLink] = useState(null);
  const [salePrompt, setSalePrompt] = useState(null);
  const [promptVariantId, setPromptVariantId] = useState("");
  const [promptKg, setPromptKg] = useState("1");
  const [todayAppointments, setTodayAppointments] = useState([]);
  const [groomingError, setGroomingError] = useState("");
  // fix-hw: "open drawer (no sale)" slip printed instead of the receipt for one print.
  const [drawerSlip, setDrawerSlip] = useState(null);
  const canOpenDrawer = canModule("pos", "create");
  const searchInputRef = useRef(null);

  const items = useCartStore((s) => s.items);
  const [freeKeys, setFreeKeys] = useState(() => new Set());
  const [wholeFree, setWholeFree] = useState(false);
  const [freeReason, setFreeReason] = useState("");
  const isFreeLine = (line) => wholeFree || freeKeys.has(line.lineKey);
  const toggleFree = (key) =>
    setFreeKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const syncLinePricesFromProducts = useCartStore((s) => s.syncLinePricesFromProducts);

  const addProduct = useCartStore((s) => s.addProduct);
  const setQty = useCartStore((s) => s.setQuantity);
  const removeLine = useCartStore((s) => s.removeLine);
  const total = useCartStore((s) => s.total());
  // Free lines bring no revenue: the amount to pay leaves them out.
  const freeTotal = riyals(items.filter(isFreeLine).reduce((s, i) => s + lineDirhams(i.unitPrice, i.quantity, i.sellBy), 0));
  const anyFree = items.some(isFreeLine);
  const cartSubtotal = riyals(toDirhams(total) - toDirhams(freeTotal));
  const discountNum = Math.min(
    Math.max(0, Number.parseFloat(String(discountInput).replace(",", ".")) || 0),
    cartSubtotal
  );
  /**
   * Offers (automatic ones and the coupon) are priced by the server exactly as the checkout will
   * apply them, so the total on screen is the total the sale records and the customer is charged.
   */
  const [promoQuote, setPromoQuote] = useState({ key: "", discount: 0, couponValid: null });
  const quoteKey = JSON.stringify([
    items.map((i) => [i.productId, i.variantId || "", i.quantity, isFreeLine(i) ? 1 : 0]),
    couponInput.trim(),
    discountNum,
  ]);
  const fetchQuote = useCallback(async () => {
    if (!items.length) return { key: quoteKey, discount: 0, couponValid: null };
    const r = await api("/api/sales/quote", {
      method: "POST",
      body: {
        items: items.map((i) => ({ productId: i.productId, variantId: i.variantId || undefined, quantity: i.quantity, isFree: isFreeLine(i) || undefined })),
        couponCode: couponInput.trim() || undefined,
        discountAmount: discountNum > 0 ? discountNum : undefined,
      },
    });
    return { key: quoteKey, discount: Number(r?.promotionDiscount) || 0, couponValid: r?.couponValid ?? null };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey]);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      fetchQuote()
        .then((q) => { if (live) setPromoQuote(q); })
        .catch(() => {});
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [fetchQuote]);
  const promoDiscount = promoQuote.key === quoteKey ? promoQuote.discount : 0;
  // NFR-03: what is due is worked out in whole dirhams.
  const afterDisc = riyals(Math.max(0, toDirhams(cartSubtotal) - toDirhams(discountNum) - toDirhams(promoDiscount)));
  const amountDue = afterDisc;
  const clearCart = useCartStore((s) => s.clear);
  const setBranchCart = useCartStore((s) => s.setBranchId);
  const replaceAll = useCartStore((s) => s.replaceAll);

  useEffect(() => {
    api("/api/customers")
      .then(setCustomers)
      .catch(() => setCustomers([]));
  }, []);

  useEffect(() => {
    if (branchId) setBranchCart(branchId);
  }, [branchId, setBranchCart]);

  const loadSession = useCallback(() => {
    if (!branchId || typeof navigator === "undefined" || !navigator.onLine) {
      setOpenCashSession(null);
      return;
    }
    const q = new URLSearchParams();
    q.set("branchId", branchId);
    api(`/api/cash-sessions/open?${q.toString()}`)
      .then((s) => setOpenCashSession(s || null))
      .catch(() => setOpenCashSession(null));
  }, [branchId]);

  useEffect(() => {
    loadSession();
    if (!branchId) return undefined;
    const onFocus = () => loadSession();
    const onAlerts = () => loadSession();
    window.addEventListener("focus", onFocus);
    window.addEventListener("alerts-changed", onAlerts);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("alerts-changed", onAlerts);
    };
  }, [branchId, loadSession]);

  const needsCashSessionWarning = useMemo(() => {
    if (openCashSession) return false;
    if (splitEnabled) {
      return splitRows.some((r) => String(r.method || "").toUpperCase() === "CASH" && Number(r.amount) > 0);
    }
    return paymentMethod === "CASH";
  }, [openCashSession, splitEnabled, splitRows, paymentMethod]);

  useEffect(() => {
    api("/api/catalog")
      .then((data) => setCategories(Array.isArray(data?.categories) ? data.categories : []))
      .catch(() => setCategories([]));
  }, []);

  const catalogLabel = (row) => {
    if (!row) return "";
    if (locale === "en" && row.nameEn?.trim()) return row.nameEn.trim();
    return row.name || row.nameEn || "";
  };

  const loadProducts = useCallback(async () => {
    const bid = branchId;
    const q = new URLSearchParams();
    if (bid) q.set("branchId", bid);
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    try {
      const list = await api(`/api/products?${q.toString()}`);
      const arr = Array.isArray(list) ? list : list?.items || [];
      setProducts(arr);
    } catch {
      /* keep the last list on a failed refresh */
    }
  }, [branchId]);

  const searchHits = useMemo(() => {
    const q = normalizeBarcode(search).toLowerCase();
    if (!q) return [];
    return products
      .filter((p) => {
        if (!p?.isActive && p?.isActive !== undefined) return false;
        if (categoryId && p.categoryId !== categoryId) return false;
        return (
          (p.name && p.name.toLowerCase().includes(q)) ||
          (p.nameEn && p.nameEn.toLowerCase().includes(q)) ||
          (p.sku && String(p.sku).toLowerCase().includes(q)) ||
          (p.barcode && String(p.barcode).toLowerCase().includes(q)) ||
          (Array.isArray(p.variants) &&
            p.variants.some(
              (v) =>
                (v.sku && String(v.sku).toLowerCase().includes(q)) ||
                (v.barcode && String(v.barcode).toLowerCase().includes(q)) ||
                (v.label && v.label.toLowerCase().includes(q)) ||
                (v.labelEn && v.labelEn.toLowerCase().includes(q))
            ))
        );
      })
      .slice(0, 14);
  }, [search, products, categoryId]);

  /**
   * fix-pui: every add goes through the till's stock rule (no more than the location holds); a refused
   * add says why in a toast instead of doing nothing.
   */
  const tryAdd = useCallback(
    (p, qty = 1, opts = {}) => {
      const variant = opts.variant || null;
      const stock = Number(variant ? variant.stocks?.[0]?.quantity ?? 0 : p.inventories?.[0]?.quantity ?? 0);
      const key = cartLineKey(p.id, variant?.id);
      const inCart = useCartStore.getState().items.find((i) => i.lineKey === key)?.quantity ?? 0;
      if (inCart + qty > stock) {
        const name = productDisplayName(p, locale);
        showToast(stock > 0 ? t("pui.onlyInStock", { name, n: p.sellBy === "WEIGHT" ? stock / 1000 : stock }) : t("pui.outOfStock", { name }), "error");
        return false;
      }
      addProduct(p, qty, opts);
      return true;
    },
    [addProduct, showToast, t, locale],
  );

  const pickSearchProduct = useCallback(
    (p, { refocus = true } = {}) => {
      if (!p) return;
      const variants = (p.variants || []).filter((v) => v.isActive !== false);
      if (variants.length || p.sellBy === "WEIGHT") {
        setSalePrompt(p);
        setPromptVariantId(variants[0]?.id || "");
        setPromptKg("1");
        setSearch("");
        setSearchOpen(false);
        setMsg("");
        return true;
      }
      const ok = tryAdd(p, 1);
      setSearch("");
      setSearchOpen(false);
      setSearchHighlight(0);
      if (ok) setMsg("");
      // fix-pos: after a finger tap the box is not focused again (the touch keyboard stays down).
      if (refocus) searchInputRef.current?.focus();
      return ok;
    },
    [tryAdd]
  );

  /** A card of the product grid: variants / weight goods ask first, the rest go straight in. */
  const pickCard = useCallback(
    (p) => {
      if (!(productStock(p) > 0)) {
        showToast(t("pui.outOfStock", { name: productDisplayName(p, locale) }), "error");
        return;
      }
      const variants = (p.variants || []).filter((v) => v.isActive !== false);
      if (variants.length || p.sellBy === "WEIGHT") {
        setSalePrompt(p);
        setPromptVariantId((variants.find((v) => Number(v.stocks?.[0]?.quantity ?? 0) > 0) || variants[0])?.id || "");
        setPromptKg("1");
        return;
      }
      if (tryAdd(p, 1)) setMsg("");
    },
    [tryAdd, showToast, t, locale],
  );

  /** The "+" next to the item box: adds the highlighted search result (there is no quick-add product). */
  const addHighlighted = () => {
    if (search.trim() && searchHits.length) {
      pickSearchProduct(searchHits[searchHighlight] || searchHits[0]);
      return;
    }
    setSearchOpen(true);
    searchInputRef.current?.focus();
    if (search.trim()) showToast(t("pos.searchNoResults"), "info");
  };

  useEffect(() => {
    setSearchHighlight(0);
  }, [search]);

  const loadHeldCarts = useCallback(async () => {
    const bid = branchId;
    if (!bid) {
      setHeldList([]);
      return;
    }
    try {
      const q = new URLSearchParams();
      q.set("branchId", bid);
      const list = await api(`/api/held-carts?${q.toString()}`);
      setHeldList(list);
    } catch {
      setHeldList([]);
    }
  }, [branchId]);

  useEffect(() => {
    loadProducts().catch(() => setProducts([]));
  }, [loadProducts]);

  useEffect(() => {
    if (products.length > 0) syncLinePricesFromProducts(products);
  }, [products, syncLinePricesFromProducts]);

  useEffect(() => {
    loadHeldCarts();
  }, [loadHeldCarts]);

  /** أجهزة متعددة: القائمة لا تُحدَّث تلقائياً من السيرفر إلا عند إعادة الجلب — نحدّث عند العودة للتبويب + دورياً */
  const lastSoftRefreshRef = useRef(0);
  const softRefreshCatalog = useCallback(() => {
    const now = Date.now();
    if (now - lastSoftRefreshRef.current < 2500) return;
    lastSoftRefreshRef.current = now;
    loadProducts().catch(() => {});
    loadHeldCarts().catch(() => {});
  }, [loadProducts, loadHeldCarts]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      softRefreshCatalog();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", softRefreshCatalog);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", softRefreshCatalog);
    };
  }, [softRefreshCatalog]);

  useEffect(() => {
    const id = setInterval(() => {
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      if (document.visibilityState !== "visible") return;
      softRefreshCatalog();
    }, 40000);
    return () => clearInterval(id);
  }, [softRefreshCatalog]);

  // fix-hw: USB scanner — works with or without the search box focused, any keyboard layout.
  const [scanFlash, setScanFlash] = useState(null);
  const scanFlashTimer = useRef(null);
  const flashScan = useCallback((ok, text) => {
    setScanFlash({ ok, text, at: Date.now() });
    if (scanFlashTimer.current) clearTimeout(scanFlashTimer.current);
    scanFlashTimer.current = setTimeout(() => setScanFlash(null), ok ? 1800 : 6000);
  }, []);
  const onScan = useCallback(
    (raw) => {
      const code = normalizeBarcode(raw);
      const active = (x) => x?.isActive !== false;
      let variant = null;
      let p = products.find((x) => active(x) && (sameCode(x.barcode, code) || sameCode(x.sku, code)));
      if (!p) {
        for (const x of products) {
          if (!active(x)) continue;
          const v = (x.variants || []).find((vv) => vv.isActive !== false && (sameCode(vv.barcode, code) || sameCode(vv.sku, code)));
          if (v) {
            p = x;
            variant = v;
            break;
          }
        }
      }
      if (p && variant && p.sellBy !== "WEIGHT") {
        setSearch("");
        setSearchOpen(false);
        if (!tryAdd(p, 1, { variant })) {
          scanBeep(false);
          return;
        }
        setMsg("");
        scanBeep(true);
        flashScan(true, `${productDisplayName(p, locale)} · ${locale === "en" ? variant.labelEn || variant.label : variant.label}`);
        return;
      }
      if (p) {
        if (pickSearchProduct(p) === false) {
          scanBeep(false);
          return;
        }
        scanBeep(true);
        flashScan(true, productDisplayName(p, locale));
        return;
      }
      scanBeep(false);
      setMsg(t("pos.barcodeMiss", { code }));
      flashScan(false, t("pos.barcodeMiss", { code }));
    },
    [products, pickSearchProduct, tryAdd, flashScan, locale, t],
  );

  useBarcodeScanner(onScan, true);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === customerId),
    [customers, customerId]
  );

  const paymentMethodIds = useMemo(() => {
    const ids = tillKind === "VAN" ? [...PAYMENT_METHOD_IDS, "FAWRAN", "PAYMENT_LINK"] : PAYMENT_METHOD_IDS;
    return customerId && selectedCustomer?.creditApproved ? ids : ids.filter((m) => m !== "ON_ACCOUNT");
  }, [customerId, selectedCustomer, tillKind]);

  useEffect(() => {
    setLeaveDue(false);
  }, [customerId, paymentMethod, splitEnabled]);

  useEffect(() => {
    if (!customerId && paymentMethod === "ON_ACCOUNT") {
      setPaymentMethod("CASH");
    }
    if (tillKind !== "VAN" && (paymentMethod === "FAWRAN" || paymentMethod === "PAYMENT_LINK")) {
      setPaymentMethod("CASH");
    }
  }, [customerId, paymentMethod, tillKind]);

  useEffect(() => {
    if (!branchId) {
      setTodayAppointments([]);
      return;
    }
    let cancelled = false;
    setGroomingError("");
    api(`/api/appointments/today?branchId=${encodeURIComponent(branchId)}`)
      .then((rows) => {
        if (!cancelled) setTodayAppointments(Array.isArray(rows) ? rows : []);
      })
      .catch((err) => {
        if (cancelled) return;
        setTodayAppointments([]);
        setGroomingError(err?.message || t("pos.todayGroomingFailed"));
      });
    return () => {
      cancelled = true;
    };
  }, [branchId]);

  const hasBelowCostWarning = useMemo(
    () => items.some((line) => isUnitPriceAtOrBelowCost(line.unitPrice, line.cost)),
    [items]
  );

  const fillRemainder = (idx) => {
    const due = amountDue;
    const others = splitRows.reduce((s, r, j) => {
      if (j === idx) return s;
      return s + toDirhams(Number.parseFloat(String(r.amount).replace(",", ".")) || 0);
    }, 0);
    const rem = riyals(Math.max(0, toDirhams(due) - others));
    setSplitRows((rows) => rows.map((r, j) => (j === idx ? { ...r, amount: rem > 0 ? String(rem) : "" } : r)));
  };

  const splitSum = useMemo(
    () =>
      riyals(
        splitRows.reduce(
          (s, r) => s + toDirhams(Number.parseFloat(String(r.amount).replace(",", ".")) || 0),
          0,
        ),
      ),
    [splitRows],
  );
  const splitRemaining = riyals(toDirhams(amountDue) - toDirhams(splitSum));

  const addSplitRow = () => {
    setSplitRows((rows) => [...rows, { method: "ONLINE", amount: "" }]);
  };

  const holdCart = async () => {
    setMsg("");
    if (!items.length) {
      setMsg(t("pos.holdNeedItems"));
      return;
    }
    if (paymentMethod === "ON_DELIVERY") {
      if (!customerId) {
        setMsg(t("pos.deliveryCustomerRequired"));
        return;
      }
      if (!deliveryAddress.trim()) {
        setMsg(t("pos.deliveryAddressRequired"));
        return;
      }
    }
    const bid = branchId;
    if (!bid) return;
    setLoading(true);
    try {
      await api("/api/held-carts", {
        method: "POST",
        body: {
          branchId: bid,
          label:
            holdLabel.trim() ||
            (paymentMethod === "ON_DELIVERY" ? t("pos.deliveryHoldLabel") : undefined),
          items: items.map((i) => ({
            productId: i.productId,
            quantity: i.quantity,
          })),
          customerId: customerId || undefined,
          discountInput,
          paymentMethod,
          deliveryAddress: deliveryAddress.trim() || undefined,
          orderNote: orderNote.trim() || undefined,
        },
      });
      setHoldLabel("");
      clearCart();
      resetCustomer();
      setHoldOpen(false);
      setDeliveryAddress("");
      setDiscountInput("");
      setOrderNote("");
      setSplitEnabled(false);
      setPaymentMethod("CASH");
      await loadHeldCarts();
      await loadProducts();
      setMsg(t("pos.holdSaved"));
      showToast(t("pos.holdSaved"), "success");
    } catch (e) {
      setMsg(e.message || t("pos.saleFailed"));
    } finally {
      setLoading(false);
    }
  };

  const restoreHeld = async (row) => {
    const p = row.payload;
    if (!p?.items?.length) return;
    setMsg("");
    replaceAll(p.items);
    setCustomerId(typeof p.customerId === "string" ? p.customerId : "");
    setDiscountInput(p.discountInput != null ? String(p.discountInput) : "");
    setDeliveryAddress(typeof p.deliveryAddress === "string" ? p.deliveryAddress : "");
    setOrderNote(typeof p.orderNote === "string" ? p.orderNote : "");
    const pm = typeof p.paymentMethod === "string" ? p.paymentMethod.toUpperCase() : "";
    if (PAYMENT_METHOD_IDS.includes(pm)) {
      setPaymentMethod(pm);
      setSplitEnabled(false);
    } else {
      setSplitEnabled(false);
    }
    // Resuming takes the cart off the held list: left there it could be resumed and sold twice,
    // and resumed carts piled up until holding was refused (per-user limit).
    await api(`/api/held-carts/${row.id}`, { method: "DELETE", toast: false }).catch(() => {});
    await loadHeldCarts();
    await loadProducts();
    setHeldOpen(false);
    setMsg(t("pos.heldRestored"));
  };

  /** Throws on failure: the held carts modal shows the error. */
  const deleteHeld = async (id) => {
    setMsg("");
    await api(`/api/held-carts/${id}`, { method: "DELETE" });
    await loadHeldCarts();
  };

  const copyLastReceipt = async () => {
    if (!lastSale) return;
    const text = buildReceiptPlainText(lastSale, branchName, locale);
    try {
      await navigator.clipboard.writeText(text);
      setCopyDone(true);
      setTimeout(() => setCopyDone(false), 2000);
    } catch {
      setMsg(t("pos.saleFailed"));
    }
  };

  const checkout = async () => {
    setMsg("");
    if (!items.length) return;
    const bid = branchId;
    if (!tillOpen) {
      setMsg(t("pos.tillLocationRequired"));
      return;
    }
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setMsg(t("pos.offlineBlocked"));
      return;
    }
    // The total on screen must include the offers the sale will apply before anyone is charged.
    try {
      const fresh = await fetchQuote();
      // Only stop when the offers change what is on screen (a quote still on its way is fine
      // as long as the amount shown is already right).
      setPromoQuote(fresh);
      if (Math.abs(fresh.discount - promoDiscount) > 0.001) {
        setMsg(t("pos.totalChanged"));
        return;
      }
      if (fresh.couponValid === false) {
        setMsg(t("pos.couponInvalid"));
        return;
      }
    } catch {
      /* the checkout below reports any real problem */
    }
    for (const line of items) {
      const onHand = Number(line.maxStock ?? 0);
      if (line.quantity > onHand) {
        setMsg(t("pos.insufficientStock", { name: productDisplayName(line, locale) }));
        return;
      }
    }

    // fix-tu: paying less than the total needs a credit customer and the "Leave QAR X as due" tick.
    if (paidNowAmount != null) {
      if (paidNowAmount - amountDue > 0.02 && paymentMethod !== "CASH") {
        setMsg(t("pos.payNowExceeds"));
        return;
      }
      if (shortBy > 0) {
        if (!canLeaveDue) {
          setMsg(`${t("tu.pay.short", { amount: shortBy.toFixed(2), cur: currencyLabel })} ${leaveDueBlockedReason}`.trim());
          return;
        }
        if (!leaveDue) {
          setMsg(t("tu.pay.tickLeaveDue", { amount: shortBy.toFixed(2), cur: currencyLabel }));
          return;
        }
        if (!(paidNowAmount > 0)) {
          setMsg(t("tu.pay.enterPaid"));
          return;
        }
      }
    }
    if (!splitEnabled && (paymentMethod === "FAWRAN" || paymentMethod === "PAYMENT_LINK")) {
      if (!paymentReference.trim()) {
        setMsg(t("pos.paymentReferenceRequired"));
        return;
      }
    }

    if (paymentMethod === "ON_DELIVERY" && !splitEnabled) {
      if (!customerId) {
        setMsg(t("pos.deliveryCustomerRequired"));
        return;
      }
      if (!deliveryAddress.trim() && !(tillDelivery.on && tillDelivery.address.trim())) {
        setMsg(t("pos.deliveryAddressRequired"));
        return;
      }
    }
    if (tillDelivery.on) {
      if (!customerId) {
        setMsg(t("pos.deliveryCustomerRequired"));
        return;
      }
      if (!tillDelivery.address.trim()) {
        setMsg(t("pos.deliveryAddressRequired"));
        setOptionsOpen(true);
        return;
      }
    }

    const tenderNeedsCashSession = (() => {
      if (splitEnabled) {
        return splitRows.some(
          (r) =>
            String(r.method || "").toUpperCase() === "CASH" &&
            round2(Number.parseFloat(String(r.amount).replace(",", ".")) || 0) > 0,
        );
      }
      return paymentMethod === "CASH";
    })();

    if (tenderNeedsCashSession && !openCashSession) {
      setMsg(t("pos.cashSessionRequired"));
      return;
    }

    let paymentSplits = undefined;
    if (splitEnabled) {
      const parsed = splitRows
        .map((r) => ({
          method: String(r.method || "CASH").toUpperCase(),
          amount: round2(Number.parseFloat(String(r.amount).replace(",", ".")) || 0),
        }))
        .filter((r) => r.amount > 0);
      if (parsed.length < 2) {
        setMsg(t("pos.splitMismatch"));
        setOptionsOpen(true);
        return;
      }
      // The server needs the split rows to add up to the bill exactly (whole dirhams).
      const sum = parsed.reduce((s, x) => s + toDirhams(x.amount), 0);
      if (sum !== toDirhams(amountDue)) {
        setMsg(t("pos.splitMismatch"));
        setOptionsOpen(true);
        return;
      }
      const badSplit = parsed.some((r) => !["CASH", "CARD", "ONLINE"].includes(r.method));
      if (badSplit) {
        setMsg(t("pos.splitMethodsOnly"));
        return;
      }
      paymentSplits = parsed;
    }

    const body = {
      branchId: bid,
      customerId: customerId || undefined,
      discountAmount: discountNum > 0 ? discountNum : undefined,
      items: items.map((i) => ({
        productId: i.productId,
        variantId: i.variantId || undefined,
        quantity: i.quantity,
        ...(isFreeLine(i) ? { isFree: true } : {}),
      })),
    };
    if (anyFree) {
      if (!freeReason.trim()) {
        setMsg(t("so.freeReasonRequired"));
        return;
      }
      body.freeReason = freeReason.trim();
      if (wholeFree) body.complimentary = true;
    }
    if (paymentMethod === "ON_DELIVERY" && !splitEnabled && deliveryAddress.trim()) {
      body.deliveryAddress = deliveryAddress.trim();
    }
    Object.assign(body, tillDeliveryBody(tillDelivery) || {});
    if (discountNum > 0 && discountReason.trim()) {
      body.discountReason = discountReason.trim();
    }
    const cTrim = couponInput.trim();
    if (cTrim) body.couponCode = cTrim;
    if (paymentSplits) {
      body.paymentSplits = paymentSplits;
    } else {
      body.paymentMethod = paymentMethod;
      // fix-tu: only a part payment sends amountPaid (the rest is left as due on the customer).
      if (shortBy > 0 && leaveDue && paidNowAmount != null) {
        body.amountPaid = paidNowAmount;
      }
      if (
        (paymentMethod === "FAWRAN" || paymentMethod === "PAYMENT_LINK" || paymentMethod === "BANK_TRANSFER") &&
        paymentReference.trim()
      ) {
        body.paymentReference = paymentReference.trim();
      }
    }

    setLoading(true);
    try {
      const sale = await api("/api/sales/checkout", {
        method: "POST",
        body,
      });
      setLastSale(sale);
      setCopyDone(false);
      showToast(t("tu.pos.saleDone", { ref: sale?.invoiceNumber || sale?.reference || "", total: Number(sale?.total || 0).toFixed(2), cur: currencyLabel }), "success");
      clearCart();
      resetCustomer();
      setOptionsOpen(false);
      setDeliveryAddress("");
      setTillDelivery(emptyTillDelivery());
      setDiscountInput("");
      setDiscountReason("");
      setOrderNote("");
      setSplitEnabled(false);
      setSplitRows([
        { method: "CASH", amount: "" },
        { method: "CARD", amount: "" },
      ]);
      setCouponInput("");
      setPayNowInput("");
      setPayPart(false);
      setLeaveDue(false);
      setCashTendered("");
      setPaymentReference("");
      setFreeKeys(new Set());
      setWholeFree(false);
      setFreeReason("");
      await loadProducts();
      await loadHeldCarts();
      api("/api/customers")
        .then(setCustomers)
        .catch(() => {});
      setDrawerSlip(null);
      loadSession();
      // One print per sale, after the logo has loaded; with Chrome's --kiosk-printing it goes
      // straight to the receipt printer and its driver opens the cash drawer. fix-pui: unless this
      // terminal turned auto-print off (Settings); "Print again" is on the last-sale bar.
      if (terminal.autoPrint) printDocument({ delayMs: 200 });
    } catch (e) {
      setMsg(e.message || t("pos.saleFailed"));
    } finally {
      setLoading(false);
    }
  };


  // ------------------------------------------------------------------ fix-pui: layout helpers
  const sessionSales = openCashSession?._count?.sales;
  const totalQty = items.reduce((s, i) => s + (i.sellBy === "WEIGHT" ? i.quantity / 1000 : i.quantity), 0);
  const discountShown = riyals(toDirhams(discountNum) + toDirhams(promoDiscount));
  const previousDue = selectedCustomer ? Number(selectedCustomer.accountBalance || 0) : 0;
  const optionsActive = splitEnabled || tillDelivery.on || wholeFree;
  const cashChange =
    cashTendered.trim() !== "" && round2(Number.parseFloat(String(cashTendered).replace(",", ".")) || 0) + 0.001 >= amountDue
      ? round2(round2(Number.parseFloat(String(cashTendered).replace(",", ".")) || 0) - amountDue)
      : null;
  /**
   * fix-tu: one payment field per situation. Cash: "Amount received" (change shown). Card / online:
   * full payment, or "Customer pays only part" → "Amount paid now". When the amount is less than the
   * total, the rest can be left as due on the customer's account — only for a customer approved for
   * credit and within the credit limit — by ticking "Leave QAR X as due".
   */
  const parseAmount = (v) => round2(Number.parseFloat(String(v).replace(",", ".")) || 0);
  const paidNowAmount = splitEnabled
    ? null
    : paymentMethod === "CASH" && cashTendered.trim() !== ""
      ? parseAmount(cashTendered)
      : ["CARD", "ONLINE"].includes(paymentMethod) && payPart && payNowInput.trim() !== ""
        ? parseAmount(payNowInput)
        : null;
  const shortBy = paidNowAmount != null && paidNowAmount + 0.001 < amountDue ? riyals(toDirhams(amountDue) - toDirhams(paidNowAmount)) : 0;
  const creditRoom =
    selectedCustomer?.creditApproved && selectedCustomer.creditLimit != null && selectedCustomer.creditLimit !== ""
      ? riyals(toDirhams(Number(selectedCustomer.creditLimit) || 0) - toDirhams(Number(selectedCustomer.accountBalance) || 0))
      : null;
  const customerName = selectedCustomer?.name || "";
  const leaveDueBlockedReason = !customerId
    ? t("tu.pay.needCustomer")
    : !selectedCustomer?.creditApproved
      ? t("tu.pay.notApproved", { name: customerName })
      : creditRoom != null && shortBy - creditRoom > 0.009
        ? t("tu.pay.overLimit", { name: customerName, room: Math.max(0, creditRoom).toFixed(2), cur: currencyLabel })
        : "";
  const canLeaveDue = Boolean(customerId) && !leaveDueBlockedReason;
  const canPayPart = Boolean(customerId && selectedCustomer?.creditApproved);
  const leaveDueChoice =
    shortBy > 0 ? (
      canLeaveDue ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={leaveDue}
          className={`pui-leave-due${leaveDue ? " is-on" : ""}`}
          onClick={() => {
            setLeaveDue((v) => !v);
            setMsg("");
          }}
          data-testid="pos-leave-due"
        >
          <span className="pui-leave-due__box" aria-hidden>
            {leaveDue ? <Check size={16} strokeWidth={3} /> : null}
          </span>
          <span>{t("tu.pay.leaveDue", { amount: shortBy.toFixed(2), cur: currencyLabel, name: customerName })}</span>
        </button>
      ) : (
        <span className="pui-pay__short" role="status" data-testid="pos-short">
          {t("tu.pay.short", { amount: shortBy.toFixed(2), cur: currencyLabel })} {leaveDueBlockedReason}
        </span>
      )
    ) : null;
  const branchLabel = (b) => `${(locale === "en" ? b.nameEn || b.name : b.name) || b.id} · ${t(`branches.kind.${b.kind || "SHOP"}`)}`;

  const askChangeTill = async () => {
    if (items.length && !(await dlg.ask({ title: t("pos.changeTillLocation"), message: t("pos.changeTillConfirm"), confirmLabel: t("pos.changeTillLocation"), testId: "dlg-pos-till" }))) return false;
    return true;
  };
  const reopenTillChooser = async () => {
    if (!(await askChangeTill())) return;
    setTillConfirmedId("");
    try {
      sessionStorage.removeItem(tillKey);
    } catch {
      /* ignore */
    }
  };
  const switchTill = async (id) => {
    if (!id || id === activeBranch?.id) return;
    if (!(await askChangeTill())) return;
    chooseTill(id);
  };
  const choosePayment = (m) => {
    setPaymentMethod(m);
    setPayNowInput("");
    setPayPart(false);
    setMsg("");
    if (m === "PAYMENT_LINK") setOptionsOpen(true);
  };
  const addPromptItem = () => {
    if (!salePrompt) return;
    const variant = (salePrompt.variants || []).find((v) => v.id === promptVariantId) || null;
    const kg = Number(String(promptKg).replace(",", "."));
    const qty = salePrompt.sellBy === "WEIGHT" ? Math.round(kg * 1000) : 1;
    if (salePrompt.sellBy === "WEIGHT" && (!Number.isFinite(qty) || qty < 1)) {
      setMsg(t("pos.weightKg"));
      return;
    }
    if (tryAdd(salePrompt, qty, { variant })) setSalePrompt(null);
  };
  const inputBox = {
    minHeight: 44,
    padding: "0 12px",
    borderRadius: 12,
    border: "1px solid var(--border)",
    background: "var(--bg)",
    color: "var(--text)",
  };

  /** The one field the chosen payment method needs, shown next to the pay buttons. */
  const methodField = splitEnabled ? (
    <div className="pui-pay__field pui-pay__split" data-testid="pos-split-summary">
      <strong>{t("pos.splitShort")}</strong>
      <span>
        {t("pos.splitSum")}: {splitSum.toFixed(2)} / {amountDue.toFixed(2)} {currencyLabel}
      </span>
    </div>
  ) : paymentMethod === "CASH" ? (
    <div className="pui-pay__field pui-pay__field--tu" data-testid="pos-cash-field">
      <label>
        <span>{t("pos.cashReceived")}</span>
        <input
          type="text"
          inputMode="decimal"
          value={cashTendered}
          onChange={(e) => {
            setCashTendered(e.target.value);
            setLeaveDue(false);
          }}
          placeholder={amountDue.toFixed(2)}
          data-testid="pos-cash-received"
        />
      </label>
      {cashChange != null ? (
        <span className="pui-pay__change" data-testid="pos-change-due">
          {t("pos.changeDue")} {cashChange.toFixed(2)} {currencyLabel}
        </span>
      ) : null}
      {leaveDueChoice}
    </div>
  ) : ["CARD", "ONLINE"].includes(paymentMethod) && canPayPart ? (
    <div className="pui-pay__field pui-pay__field--tu" data-testid="pos-part-field">
      {payPart ? (
        <>
          <span id="pos-pay-now-label">{t("tu.pay.paidNow")}</span>
          <div className="pui-pay__inline">
            <input
              type="text"
              inputMode="decimal"
              value={payNowInput}
              onChange={(e) => {
                setPayNowInput(e.target.value);
                setLeaveDue(false);
              }}
              placeholder={amountDue.toFixed(2)}
              aria-labelledby="pos-pay-now-label"
              data-testid="pos-pay-now"
            />
            <button
              type="button"
              className="pui-btn-outline pui-pay-part"
              onClick={() => {
                setPayPart(false);
                setPayNowInput("");
                setLeaveDue(false);
              }}
              data-testid="pos-pay-full"
            >
              {t("tu.pay.payFull")}
            </button>
          </div>
          {leaveDueChoice}
        </>
      ) : (
        <button type="button" className="pui-btn-outline pui-pay-part" onClick={() => setPayPart(true)} data-testid="pos-pay-part">
          {t("tu.pay.payPart")}
        </button>
      )}
    </div>
  ) : paymentMethod === "BANK_TRANSFER" ? (
    <label className="pui-pay__field">
      <span>{t("so.transferReference")}</span>
      <input type="text" value={paymentReference} onChange={(e) => setPaymentReference(e.target.value)} placeholder={t("so.transferReferenceHint")} aria-label={t("so.transferReference")} />
    </label>
  ) : paymentMethod === "FAWRAN" || paymentMethod === "PAYMENT_LINK" ? (
    <label className="pui-pay__field">
      <span>{t("pos.paymentReference")}</span>
      <input type="text" value={paymentReference} onChange={(e) => setPaymentReference(e.target.value)} placeholder={t("pos.paymentReferenceHint")} />
    </label>
  ) : paymentMethod === "ON_DELIVERY" && !tillDelivery.on ? (
    <label className="pui-pay__field">
      <span>{t("pos.deliveryAddress")} *</span>
      <input type="text" value={deliveryAddress} onChange={(e) => setDeliveryAddress(e.target.value)} placeholder={t("pos.deliveryAddressPh")} required />
    </label>
  ) : null;

  return (
    <div className="pos-page-root pui-root">
      <div className="pos-top-bar pui-topbar">
        <button type="button" className="pui-menu-btn" onClick={() => window.dispatchEvent(new Event("app:menu-toggle"))} aria-label={t("nav.menu")} data-testid="pos-menu-btn">
          <Menu size={22} aria-hidden />
        </button>
        <h1 className="pos-top-bar__title">{t("pos.title")}</h1>
        <PosSubNav />
        <div className="pui-topbar__tools">
          {todayAppointments.length || groomingError ? (
            <button type="button" className="pui-tool" onClick={() => setGroomingOpen(true)} data-testid="pos-grooming-open">
              <Scissors size={18} aria-hidden /> {t("pui.groomingToday", { n: todayAppointments.length })}
            </button>
          ) : null}
          {can("refunds") ? (
            <Link to="/returns" className="pui-tool" data-testid="pos-refunds-link">
              {t("pui.refunds")}
            </Link>
          ) : null}
          {tillOpen && canOpenDrawer ? (
            <OpenDrawerButton
              branchId={branchId}
              className="pui-tool"
              onOpened={(slip) => {
                setDrawerSlip(slip);
                printDocument({ delayMs: 200 }).finally(() => setTimeout(() => setDrawerSlip(null), 1600));
              }}
            />
          ) : null}
          {isManagerish ? (
            <Link to="/settings/devices" className="pui-tool" data-testid="pos-devices-link">
              {t("hw.devices.short")}
            </Link>
          ) : null}
          <button type="button" className="pui-tool" onClick={() => loadProducts()} aria-label={t("pos.refresh")} title={t("pos.refresh")}>
            <RefreshCw size={18} aria-hidden />
          </button>
          <button
            type="button"
            className={`pui-tool${heldList.length ? " is-on" : ""}`}
            onClick={() => {
              loadHeldCarts();
              setHeldOpen(true);
            }}
            aria-haspopup="dialog"
            data-testid="held-open"
          >
            {t("pos.held.open", { n: heldList.length })}
          </button>
        </div>
      </div>
      <HeldCartsDialog
        open={heldOpen}
        onClose={() => setHeldOpen(false)}
        carts={heldList}
        customers={customers}
        currentCount={items.length}
        onResume={restoreHeld}
        onDelete={deleteHeld}
        t={t}
        locale={locale}
        currencyLabel={currencyLabel}
      />

      {tillConfirmed && !tillOpen ? (
        <div className="pui-alert" role="alert">
          {t("pos.tillLocationRequired")}
        </div>
      ) : null}

      <div className="pui-tabs" role="tablist" aria-label={t("pos.title")}>
        <button type="button" role="tab" aria-selected={mobileTab === "cart"} className={mobileTab === "cart" ? "is-on" : ""} onClick={() => setMobileTab("cart")} data-testid="pos-tab-cart">
          {t("pui.tab.cart", { n: items.length })}
        </button>
        <button type="button" role="tab" aria-selected={mobileTab === "products"} className={mobileTab === "products" ? "is-on" : ""} onClick={() => setMobileTab("products")} data-testid="pos-tab-products">
          {t("pui.tab.products")}
        </button>
      </div>

      <div className="pos-grid pui-main" data-tab={mobileTab}>
        <section className="pui-panel pui-panel--cart" aria-label={t("cart.title")} data-testid="pos-cart-panel">
          {scanFlash ? (
            <div className={`pos-scan-flash ${scanFlash.ok ? "is-ok" : "is-miss"}`} role={scanFlash.ok ? "status" : "alert"} data-testid="scan-flash" key={scanFlash.at}>
              {scanFlash.ok ? `✓ ${scanFlash.text}` : scanFlash.text}
            </div>
          ) : null}
          <div className="pui-row pui-row--1">
            <div className="pui-group pui-loc">
              {tillConfirmed ? (
                <button type="button" className="pui-addon" onClick={reopenTillChooser} aria-label={t("pos.changeTillLocation")} title={t("pos.changeTillLocation")}>
                  <Building2 size={20} aria-hidden />
                </button>
              ) : (
                <span className="pui-addon pui-addon--icon" aria-hidden>
                  <Building2 size={20} />
                </span>
              )}
              <select
                className="pui-input pui-select"
                value={tillConfirmed ? activeBranch?.id || "" : ""}
                onChange={(e) => switchTill(e.target.value)}
                disabled={tillChoices.length < 2 && tillConfirmed}
                aria-label={t("pui.location")}
                data-testid="pos-location-select"
              >
                {!tillConfirmed ? <option value="">{t("pos.chooseTillLocation")}</option> : null}
                {tillChoices.map((b) => (
                  <option key={b.id} value={b.id}>
                    {branchLabel(b)}
                  </option>
                ))}
                {tillConfirmed && activeBranch && !tillChoices.some((b) => b.id === activeBranch.id) ? (
                  <option value={activeBranch.id}>{branchLabel(activeBranch)}</option>
                ) : null}
              </select>
            </div>
            <div
              className="pui-number"
              title={t("pui.sessionSales")}
              aria-label={`${t("pui.sessionSales")}: ${sessionSales ?? "—"}`}
              data-testid="pos-session-sales"
            >
              <span className="pui-number__k">{t("pui.sessionSalesShort")}</span>
              <span className="pui-number__v">{sessionSales ?? "—"}</span>
            </div>
          </div>

          <div className="pui-row pui-row--2">
            <PosCustomerPicker
              customers={customers}
              value={customerId}
              onChange={(id) => {
                setCustomerId(id);
                const c = customers.find((x) => x.id === id);
                if (c?.address && String(c.address).trim()) setDeliveryAddress(String(c.address).trim());
              }}
              onFound={(c) => setCustomers((prev) => (prev.some((x) => x.id === c.id) ? prev : [...prev, c]))}
              onAdd={() => setAddCustomerOpen(true)}
              t={t}
            />
            <div className="pui-group pui-item">
              <span className="pui-addon pui-addon--icon" aria-hidden>
                <Barcode size={20} />
              </span>
              <PosProductSearch
                inputRef={searchInputRef}
                search={search}
                setSearch={setSearch}
                open={searchOpen}
                setOpen={setSearchOpen}
                hits={searchHits}
                highlight={searchHighlight}
                setHighlight={setSearchHighlight}
                onPick={pickSearchProduct}
                t={t}
                locale={locale}
                currencyLabel={currencyLabel}
              />
              <button type="button" className="pui-addon pui-addon--primary" onClick={() => setCameraOpen(true)} aria-label={t("pui.camera.open")} title={t("pui.camera.open")} data-testid="pos-camera-open">
                <Camera size={20} aria-hidden />
              </button>
              <button type="button" className="pui-addon pui-addon--primary pui-addon--end" onClick={addHighlighted} aria-label={t("pui.addItem")} title={t("pui.addItem")} data-testid="pos-add-item">
                <Plus size={22} strokeWidth={2.6} aria-hidden />
              </button>
            </div>
          </div>

          <div className="pui-due-row">
            <div className="pui-due" data-testid="pos-previous-due">
              {t("pui.previousDue")}: <strong className={previousDue > 0 ? "is-owing" : ""}>{previousDue.toFixed(2)}</strong>
            </div>
            {needsCashSessionWarning ? (
              <div className="pui-cash-warn" role="alert" data-testid="pos-cash-warning">
                <span>{t("pos.cashSessionRequired")}</span>
                <Link to="/cash">{t("nav.funds")}</Link>
              </div>
            ) : null}
          </div>

          {hasBelowCostWarning ? (
            <div className="pos-cart-banner" role="status">
              {t("pos.belowCostBanner")}
            </div>
          ) : null}

          <div className="pos-products-frame--cart pui-cart-wrap">
            <PosCartTable
              lines={items}
              onChangeQty={(id, v) => setQty(id, Number(v))}
              onRemove={removeLine}
              canGiveFree={canGiveFree}
              isFree={isFreeLine}
              onToggleFree={toggleFree}
              currencyLabel={currencyLabel}
              t={t}
              locale={locale}
            />
          </div>

          {anyFree ? (
            <label className="pui-free-reason">
              <span>{t("so.freeReason")} *</span>
              <input type="text" value={freeReason} onChange={(e) => setFreeReason(e.target.value)} placeholder={t("so.freeReasonPh")} aria-label={t("so.freeReason")} />
              <span className="pui-muted">{t("so.freeHint", { n: freeTotal.toFixed(2) })}</span>
            </label>
          ) : null}

          <div className="pui-bottombar">
            <button type="button" className={`pui-btn-outline${discountNum > 0 || couponInput.trim() ? " is-on" : ""}`} onClick={() => setDiscountOpen(true)} data-testid="pos-discount-open">
              <Percent size={18} aria-hidden /> {t("pui.discount.button")}
            </button>
            <button type="button" className="pui-btn-outline" onClick={() => setSettingsOpen(true)} data-testid="pos-settings-open">
              <SettingsIcon size={18} aria-hidden /> {t("pui.settings.button")}
            </button>
            <button type="button" className="pui-btn-outline" onClick={() => setTermsOpen(true)} data-testid="pos-terms-open">
              <FileText size={18} aria-hidden /> {t("pui.terms.button")}
            </button>
            <span className="pui-bottombar__gap" />
            <button type="button" className="pui-btn-outline" onClick={() => setHoldOpen(true)} disabled={!items.length} data-testid="pos-hold-open">
              {t("pos.holdCart")}
            </button>
            <button
              type="button"
              className={`pui-btn-outline${heldList.length ? " is-on" : ""}`}
              onClick={() => {
                loadHeldCarts();
                setHeldOpen(true);
              }}
              aria-haspopup="dialog"
              data-testid="held-open-card"
            >
              {t("pos.held.open", { n: heldList.length })}
            </button>
          </div>

          {lastSale ? (
            <div className="pos-last-sale-actions pui-lastsale" data-testid="pos-last-sale">
              <span className="pui-lastsale__text">
                {t("pui.lastSale", { ref: lastSale.invoiceNumber || lastSale.reference || "", total: Number(lastSale.total || 0).toFixed(2), cur: currencyLabel })}
              </span>
              <button type="button" className="pui-tool" onClick={() => { setDrawerSlip(null); printDocument({ delayMs: 50 }); }} data-testid="pos-print-again">
                {t("pui.printAgain")}
              </button>
              <button type="button" className="pui-tool" onClick={copyLastReceipt} title={t("pos.thermalHint")}>
                {copyDone ? t("pos.receiptCopied") : t("pos.copyReceipt")}
              </button>
            </div>
          ) : null}

          <div
            className="pui-pay"
            onFocusCapture={(e) => {
              // fix-hw: the Windows touch keyboard covers the lower half of the screen — keep the
              // field being typed in near the middle.
              const el = e.target;
              if (el?.tagName === "INPUT" || el?.tagName === "TEXTAREA") setTimeout(() => el.scrollIntoView?.({ block: "center", behavior: "smooth" }), 250);
            }}
          >
            {!splitEnabled ? <PaymentMethodIconGroup value={paymentMethod} onChange={choosePayment} t={t} methodIds={paymentMethodIds} /> : null}
            {methodField}
            <button type="button" className={`pui-btn-outline pui-pay__more${optionsActive ? " is-on" : ""}`} onClick={() => setOptionsOpen(true)} aria-label={t("pui.options.button")} title={t("pui.options.button")} data-testid="pos-options-open">
              <SlidersHorizontal size={18} aria-hidden /> <span className="pui-pay__more-label">{t("pui.options.button")}</span>
            </button>
          </div>

          <div className="pos-checkout-dock" aria-label={t("pos.checkout")}>
            <dl className="pui-stats">
              <div>
                <dt>{t("pui.stats.items")}</dt>
                <dd data-testid="pos-stat-items">{items.length}</dd>
              </div>
              <div>
                <dt>{t("pui.stats.qty")}</dt>
                <dd data-testid="pos-stat-qty">{Number(totalQty.toFixed(3))}</dd>
              </div>
              <div>
                <dt>{t("pui.stats.discount")}</dt>
                <dd data-testid="pos-stat-discount">{discountShown.toFixed(2)}</dd>
              </div>
            </dl>
            <div className="pos-checkout-dock__total">
              <span>{t("pos.afterDiscount")}</span>
              <span>
                {amountDue.toFixed(2)} {currencyLabel}
              </span>
            </div>
            {msg ? <div className="pos-checkout-dock__msg" role="alert">{msg}</div> : null}
            <div className="pos-checkout-dock__actions">
              {paymentMethod === "ON_DELIVERY" && !splitEnabled ? (
                <button type="button" className="btn-touch pos-checkout-dock__hold" disabled={loading || !items.length} onClick={holdCart}>
                  {loading ? t("pos.processing") : t("pos.holdCart")}
                </button>
              ) : null}
              <button type="button" className="btn-touch pos-checkout-dock__btn" disabled={loading || !items.length || !tillOpen} onClick={checkout}>
                {loading ? t("pos.processing") : t("pos.checkout")}
              </button>
            </div>
          </div>
        </section>

        <section className="pui-panel pui-panel--browser">
          <PosProductGrid products={products} categories={categories} onPick={pickCard} currencyLabel={currencyLabel} t={t} locale={locale} />
        </section>
        {/* fix-pui: the till chooser covers the two panels only, so the menu and top bar stay usable */}
        {!tillConfirmed ? (
          <div className="pui-till-overlay">
            <div className="card ux-dialog pui-dialog" role="dialog" aria-modal="true" aria-labelledby="pos-till-title" data-testid="pos-till-chooser">
              <h3 id="pos-till-title" className="ux-dialog__title">{t("pos.chooseTillLocation")}</h3>
              <p className="ux-note">{t("pos.chooseTillLocationHint")}</p>
              {tillChoices.length ? (
                <div className="pui-row-btns">
                  {tillChoices.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      className={`btn-touch ux-btn${b.id === activeBranch?.id ? " ux-btn--primary" : ""}`}
                      onClick={() => chooseTill(b.id)}
                    >
                      {branchLabel(b)}
                    </button>
                  ))}
                </div>
              ) : (
                <span role="alert">{t("pos.tillLocationRequired")}</span>
              )}
            </div>
          </div>
        ) : null}
      </div>


      <ItemPromptDialog
        product={salePrompt}
        onClose={() => setSalePrompt(null)}
        onAdd={addPromptItem}
        t={t}
        locale={locale}
        variantId={promptVariantId}
        setVariantId={setPromptVariantId}
        kg={promptKg}
        setKg={setPromptKg}
      />
      <DiscountDialog
        open={discountOpen}
        onClose={() => setDiscountOpen(false)}
        t={t}
        currencyLabel={currencyLabel}
        discountInput={discountInput}
        setDiscountInput={setDiscountInput}
        discountNum={discountNum}
        discountReason={discountReason}
        setDiscountReason={setDiscountReason}
        couponInput={couponInput}
        setCouponInput={setCouponInput}
        couponValid={promoQuote.key === quoteKey ? promoQuote.couponValid : null}
        promoDiscount={promoDiscount}
        subtotal={cartSubtotal}
        amountDue={amountDue}
      />
      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        t={t}
        sizes={paperSizes}
        setSizes={setPaperSizes}
        terminal={terminal}
        setTerminal={setTerminal}
        customers={customers}
        isManager={isManagerish}
        canEditSettings={canModule("settings", "edit")}
      />
      <TermsDialog open={termsOpen} onClose={() => setTermsOpen(false)} t={t} locale={locale} canEdit={canModule("settings", "edit")} showToast={showToast} />
      <HoldDialog
        open={holdOpen}
        onClose={() => setHoldOpen(false)}
        t={t}
        holdLabel={holdLabel}
        setHoldLabel={setHoldLabel}
        onHold={holdCart}
        loading={loading}
        canHold={items.length > 0}
        heldCount={heldList.length}
        onOpenHeld={() => {
          setHoldOpen(false);
          loadHeldCarts();
          setHeldOpen(true);
        }}
        msg={holdOpen ? msg : ""}
      />
      <AddCustomerDialog
        open={addCustomerOpen}
        onClose={() => setAddCustomerOpen(false)}
        t={t}
        defaultAddress={deliveryAddress}
        onCreated={(c) => {
          setCustomers((prev) => [...prev.filter((x) => x.id !== c.id), c].sort((a, b) => a.name.localeCompare(b.name)));
          setCustomerId(c.id);
          showToast(t("pui.customer.added", { name: c.name }), "success");
        }}
      />
      <PosCameraScan
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCode={(code) => {
          setCameraOpen(false);
          onScan(code);
        }}
        t={t}
      />
      <GroomingDialog open={groomingOpen} onClose={() => setGroomingOpen(false)} t={t} locale={locale} rows={todayAppointments} error={groomingError} />

      <UxDialog open={optionsOpen} title={t("pui.options.title")} cancelLabel={t("common.close")} onCancel={() => setOptionsOpen(false)} testId="pos-options" className="pui-dialog pui-dialog--wide">
        <div className="pui-options" data-testid="pos-options-body">
          <SplitPaymentToggle
            enabled={splitEnabled}
            onChange={(v) => {
              setSplitEnabled(v);
              setPayNowInput("");
              setPayPart(false);
              setMsg("");
            }}
            t={t}
          />
          {splitEnabled ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {splitRows.map((row, idx) => (
                <div key={idx} className="pos-split-row">
                  <PaymentMethodIconGroup
                    compact
                    methodIds={SPLIT_PAYMENT_METHOD_IDS}
                    value={row.method}
                    onChange={(m) => setSplitRows((rows) => rows.map((r, j) => (j === idx ? { ...r, method: m } : r)))}
                    t={t}
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder={t("pos.splitAmount")}
                    value={row.amount}
                    onChange={(e) => {
                      const v = e.target.value;
                      setSplitRows((rows) => rows.map((r, j) => (j === idx ? { ...r, amount: v } : r)));
                    }}
                    style={{ ...inputBox, minWidth: 100 }}
                  />
                  <button type="button" className="btn-touch" style={{ background: "var(--surface2)" }} onClick={() => fillRemainder(idx)}>
                    {t("pos.splitRemainder")}
                  </button>
                  {splitRows.length > 2 ? (
                    <button type="button" className="btn-touch" style={{ background: "var(--danger)", color: "#fff" }} onClick={() => setSplitRows((rows) => rows.filter((_, j) => j !== idx))}>
                      {t("common.delete")}
                    </button>
                  ) : null}
                </div>
              ))}
              <button type="button" className="btn-touch" style={{ background: "var(--surface2)", maxWidth: 220 }} onClick={addSplitRow}>
                {t("pos.splitAdd")}
              </button>
              <div style={{ fontSize: 13, color: "var(--muted)" }}>
                {t("pos.afterDiscount")}: {amountDue.toFixed(2)} {currencyLabel}
                {" · "}
                {t("pos.splitSum")}: {splitSum.toFixed(2)}
                {Math.abs(splitRemaining) > 0.009 ? (
                  <span style={{ color: splitRemaining > 0 ? "var(--warn, #b45309)" : "var(--danger)" }}>
                    {" · "}
                    {splitRemaining > 0 ? t("pos.splitLeft", { n: splitRemaining.toFixed(2) }) : t("pos.splitOver", { n: Math.abs(splitRemaining).toFixed(2) })}
                  </span>
                ) : (
                  <span style={{ color: "var(--success, #15803d)" }}>
                    {" · "}
                    {t("pos.splitBalanced")}
                  </span>
                )}
              </div>
            </div>
          ) : null}
          {!splitEnabled && (paymentMethod === "FAWRAN" || paymentMethod === "PAYMENT_LINK") ? (
            <p className="ux-note">{t("pos.paymentReferenceNote")}</p>
          ) : null}
          {!splitEnabled && paymentMethod === "BANK_TRANSFER" ? <p className="ux-note">{t("so.transferNotCash")}</p> : null}
          {!splitEnabled && paymentMethod === "PAYMENT_LINK" ? (
            <div style={{ display: "grid", gap: 8 }}>
              <button
                type="button"
                className="btn-touch"
                onClick={async () => {
                  try {
                    const link = await api("/api/sales/payment-link", {
                      method: "POST",
                      body: {
                        amount: amountDue,
                        branchId,
                        name: selectedCustomer?.name || "Customer",
                        phone: selectedCustomer?.phone || "",
                        email: selectedCustomer?.email || "",
                      },
                    });
                    setPayLink(link);
                    setPaymentReference(link.id || "");
                  } catch (err) {
                    setMsg(err.message);
                  }
                }}
              >
                {t("shop.payLink")}
              </button>
              {payLink?.payUrl ? (
                <>
                  <a href={payLink.payUrl} target="_blank" rel="noreferrer">
                    {payLink.payUrl}
                  </a>
                  {payLink.qr ? <img src={payLink.qr} alt="" width={180} height={180} /> : null}
                </>
              ) : null}
            </div>
          ) : null}
          {activeBranch?.kind !== "VAN" ? <TillDeliveryFields value={tillDelivery} onChange={setTillDelivery} /> : null}
          {canGiveFree && items.length ? (
            <label className="pos-free-toggle">
              <input type="checkbox" checked={wholeFree} onChange={(e) => setWholeFree(e.target.checked)} />
              <span>{t("so.wholeInvoiceFree")}</span>
            </label>
          ) : null}
          {msg ? <p className="ux-warn" role="alert">{msg}</p> : null}
        </div>
      </UxDialog>

      <div className={`print-invoice ${classFor("retail")}`} style={{ position: "fixed", left: -99999, top: 0, width: 400 }}>
        {drawerSlip ? <DrawerSlip slip={drawerSlip} /> : <InvoicePrint sale={lastSale} branchName={branchName} />}
      </div>
      {dlg.element}
    </div>
  );
}
