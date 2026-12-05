import { useEffect, useState } from "react";
import { api } from "../api/client.js";

/**
 * fix-rcp: receipt content from Settings → "Receipt content" (docs/testing/receipt-settings.md).
 * Like the company profile: fetched once per page load and kept in localStorage, so a till prints
 * with it at once and offline too. Until the server answers, DEFAULT_RECEIPT (= today's receipt).
 */
const KEY = "nc-receipt-settings-v1";

export const DEFAULT_RECEIPT = Object.freeze({
  version: 1,
  headerEn: "",
  headerAr: "",
  footerEn: "",
  footerAr: "",
  policyEn: "",
  policyAr: "",
  contactEn: "",
  contactAr: "",
  titles: {},
  showLogo: true,
  showCashier: true,
  showCustomer: true,
  showPayments: true,
  showSku: false,
  showDiscounts: true,
  showSavings: false,
  receiptCode: "NONE",
});

export const RECEIPT_TITLE_KINDS = ["sale", "refund", "account", "order", "booking", "transfer", "vanReturn", "drawer"];

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULT_RECEIPT, ...JSON.parse(raw) } : null;
  } catch {
    return null;
  }
}

let settings = load();
let inflight = null;
let fetchedThisLoad = false;
const listeners = new Set();

function publish(next) {
  settings = next ? { ...DEFAULT_RECEIPT, ...next } : null;
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* storage full / private mode: still printed from memory */
  }
  listeners.forEach((fn) => fn(settings));
}

export function refreshReceiptSettings(force = false) {
  if (inflight) return inflight;
  if (fetchedThisLoad && !force) return Promise.resolve(settings);
  inflight = api("/api/receipt-settings")
    .then((s) => {
      fetchedThisLoad = true;
      publish(s);
      return settings;
    })
    .catch(() => settings)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** After a save in Settings: every open receipt uses the new content at once. */
export function setReceiptSettings(next) {
  fetchedThisLoad = true;
  publish(next);
}

export function getReceiptSettings() {
  return settings || DEFAULT_RECEIPT;
}

export function clearReceiptSettings() {
  settings = null;
  fetchedThisLoad = false;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  listeners.forEach((fn) => fn(null));
}

/** The receipt settings (cached copy first, refreshed once per page load); never null. */
export function useReceiptSettings(override = null) {
  const [value, setValue] = useState(settings);
  useEffect(() => {
    if (override) return undefined;
    listeners.add(setValue);
    setValue(settings);
    refreshReceiptSettings();
    return () => {
      listeners.delete(setValue);
    };
  }, [Boolean(override)]);
  return override ? { ...DEFAULT_RECEIPT, ...override } : value || DEFAULT_RECEIPT;
}

/** Text of a bilingual field in the receipt language; empty → the other language. */
export function receiptText(s, field, locale) {
  const en = String(s?.[`${field}En`] || "").trim();
  const ar = String(s?.[`${field}Ar`] || "").trim();
  return locale === "en" ? en || ar : ar || en;
}

/** Non-empty lines of a bilingual multi-line field. */
export function receiptLines(s, field, locale) {
  return receiptText(s, field, locale)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * The receipt title: the owner's text in the receipt language, else the built-in title in that
 * language (`fallback`) — a title is never printed in the other language.
 */
export function receiptTitle(s, kind, locale, fallback) {
  const t = s?.titles?.[kind];
  return String((locale === "en" ? t?.en : t?.ar) || "").trim() || fallback;
}
