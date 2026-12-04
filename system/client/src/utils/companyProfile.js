import { useEffect, useState } from "react";
import { api } from "../api/client.js";

/**
 * fix-co: the company profile printed on every receipt / document (docs/testing/company-profile-receipts.md).
 * Fetched once per page load and kept in localStorage, so a till prints the header and logo at
 * once and offline too (the logo is a data URL inside the profile: nothing else to download).
 */
const KEY = "nc-company-profile-v1";

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

let profile = load();
let inflight = null;
let fetchedThisLoad = false;
const listeners = new Set();

function publish(next) {
  profile = next;
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage full / private mode: still printed from memory */
  }
  listeners.forEach((fn) => fn(next));
}

/** Loads the profile from the server (once per page load unless `force`). */
export function refreshCompanyProfile(force = false) {
  if (inflight) return inflight;
  if (fetchedThisLoad && !force) return Promise.resolve(profile);
  inflight = api("/api/company-profile")
    .then((p) => {
      fetchedThisLoad = true;
      publish(p);
      return p;
    })
    .catch(() => profile)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** After a save in Settings: every open document shows the new details at once. */
export function setCompanyProfile(next) {
  fetchedThisLoad = true;
  publish(next);
}

export function getCompanyProfile() {
  return profile;
}

/** Clears the cached profile (sign-out). */
export function clearCompanyProfile() {
  profile = null;
  fetchedThisLoad = false;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  listeners.forEach((fn) => fn(null));
}

/** The company profile (cached copy first, refreshed from the server once per page load). */
export function useCompanyProfile() {
  const [value, setValue] = useState(profile);
  useEffect(() => {
    listeners.add(setValue);
    setValue(profile);
    refreshCompanyProfile();
    return () => {
      listeners.delete(setValue);
    };
  }, []);
  return value;
}

/** Company name in the document language (Arabic falls back to English). */
export function companyName(p, locale) {
  if (!p) return "";
  return (locale === "ar" ? p.nameAr || p.nameEn : p.nameEn || p.nameAr) || "";
}
