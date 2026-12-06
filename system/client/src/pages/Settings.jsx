import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useI18n } from "../context/LanguageContext.jsx";
import { useTheme } from "../context/ThemeContext.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { api, editErrorMessage, isStaleEdit } from "../api/client.js";
import { useToast } from "../context/ToastContext.jsx";
import PrintSettings from "./PrintSettings.jsx";
import { LanguageSwitcher } from "../components/LanguageSwitcher.jsx";
import { useBranchContext } from "../context/BranchContext.jsx";
import LocationsSettings from "../components/LocationsSettings.jsx";
import CompanyProfileSettings from "../components/CompanyProfileSettings.jsx";
import ReceiptSettingsForm from "../components/ReceiptSettingsForm.jsx";

const NOTIF_PREF_KEY = "pos-notifications-enabled";

function readNotifPref() {
  try {
    const v = localStorage.getItem(NOTIF_PREF_KEY);
    if (v === null) {
      return typeof Notification !== "undefined" && Notification.permission === "granted";
    }
    return v === "true";
  } catch {
    return false;
  }
}

function SettingRow({ label, hint, control }) {
  return (
    <div className="settings-row">
      <div className="settings-row-copy">
        <div className="settings-row-label">{label}</div>
        {hint ? <div className="settings-row-hint">{hint}</div> : null}
      </div>
      <div className="settings-row-control">{control}</div>
    </div>
  );
}

export default function Settings() {
  const { t, locale } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const { isAdmin, isManager, isOrgOwner, canModule } = useAuth();
  const { showToast } = useToast();
  const [notifEnabled, setNotifEnabled] = useState(readNotifPref);
  const [notifPermission, setNotifPermission] = useState(() =>
    typeof Notification !== "undefined" ? Notification.permission : "unsupported",
  );
  const { branches } = useBranchContext();
  const [websiteBranchId, setWebsiteBranchId] = useState("");
  const [whatsappNumber, setWhatsappNumber] = useState("");
  const [homeVisitFee, setHomeVisitFee] = useState("0");
  const [bookingCancelHours, setBookingCancelHours] = useState("24");
  const [businessName, setBusinessName] = useState("");
  const [profile, setProfile] = useState({ phone: "", publicEmail: "", publicAddress: "", hoursText: "", hoursTextEn: "", notifyEmail: "", alertOrder: true, alertBooking: true, alertRelocation: true, alertLowStock: false });
  /** NFR-13: the settings row version the form was loaded at; every save sends it. */
  const [orgVersion, setOrgVersion] = useState(null);

  const applySettings = (s) => {
    setOrgVersion(s?.version ?? null);
    setWebsiteBranchId(s?.websiteBranchId || "");
    setWhatsappNumber(s?.whatsappNumber || "");
    setHomeVisitFee(s?.homeVisitFee != null ? String(s.homeVisitFee) : "0");
    setBookingCancelHours(s?.bookingCancelHours != null ? String(s.bookingCancelHours) : "24");
    setBusinessName(s?.name || "");
    setProfile({
      phone: s?.phone || "",
      publicEmail: s?.publicEmail || "",
      publicAddress: s?.publicAddress || "",
      hoursText: s?.hoursText || "",
      hoursTextEn: s?.hoursTextEn || "",
      notifyEmail: s?.notifyEmail || "",
      alertOrder: s?.alertOrder !== false,
      alertBooking: s?.alertBooking !== false,
      alertRelocation: s?.alertRelocation !== false,
      alertLowStock: s?.alertLowStock === true,
    });
  };

  /** A failed settings save: on a stale copy show the notice and reload the latest settings. */
  const settingsSaveFailed = async (err) => {
    showToast(editErrorMessage(err, t), "error");
    if (isStaleEdit(err)) {
      const fresh = await api("/api/org-settings").catch(() => null);
      if (fresh) applySettings(fresh);
    }
  };

  useEffect(() => {
    if (!isAdmin && !isManager) return undefined;
    let cancelled = false;
    api("/api/org-settings")
      .then((s) => {
        if (!cancelled) applySettings(s);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isAdmin, isManager]);

  const toggleNotifications = async () => {
    if (typeof Notification === "undefined") {
      setNotifPermission("unsupported");
      return;
    }
    if (notifEnabled) {
      setNotifEnabled(false);
      try {
        localStorage.setItem(NOTIF_PREF_KEY, "false");
      } catch {
        /* ignore */
      }
      return;
    }
    let permission = Notification.permission;
    if (permission === "default") {
      permission = await Notification.requestPermission();
      setNotifPermission(permission);
    } else {
      setNotifPermission(permission);
    }
    const on = permission === "granted";
    setNotifEnabled(on);
    try {
      localStorage.setItem(NOTIF_PREF_KEY, String(on));
    } catch {
      /* ignore */
    }
  };

  const notifHint =
    notifPermission === "unsupported"
      ? t("nav.settings.notificationsUnsupported")
      : notifPermission === "denied"
        ? t("nav.settings.notificationsDenied")
        : notifEnabled
          ? t("nav.settings.notificationsOn")
          : t("nav.settings.notificationsOff");

  return (
    <div className="settings-page">
      <header className="settings-page-header">
        <h1>{t("settings.title")}</h1>
        <p>{t("settings.intro")}</p>
      </header>

      <section className="settings-card" aria-labelledby="settings-prefs-heading">
        <h2 id="settings-prefs-heading">{t("settings.preferences")}</h2>

        <SettingRow
          label={t("nav.settings.notifications")}
          hint={notifHint}
          control={
            <button
              type="button"
              className={`settings-switch${notifEnabled ? " is-on" : ""}`}
              role="switch"
              aria-checked={notifEnabled}
              disabled={notifPermission === "unsupported" || notifPermission === "denied"}
              onClick={toggleNotifications}
            >
              <span className="settings-switch-knob" />
            </button>
          }
        />

        <SettingRow
          label={t("nav.settings.theme")}
          hint={theme === "dark" ? t("theme.darkTitle") : t("theme.lightTitle")}
          control={
            <button
              type="button"
              className={`settings-switch${theme === "dark" ? " is-on" : ""}`}
              role="switch"
              aria-checked={theme === "dark"}
              onClick={toggleTheme}
              title={theme === "dark" ? t("theme.lightTitle") : t("theme.darkTitle")}
            >
              <span className="settings-switch-knob" />
            </button>
          }
        />

        <SettingRow
          label={t("nav.settings.language")}
          hint={t("lang.hint")}
          control={<LanguageSwitcher variant="segmented" />}
        />
      </section>

      {/* FR-09: business settings are reserved for the owner. */}
      {isOrgOwner ? (
        <section className="settings-card">
          <h2>{t("settings.websiteLocation")}</h2>
          <p>{t("settings.websiteLocationHint")}</p>
          <select
            aria-label={t("settings.websiteLocation")}
            style={{ width: "100%" }}
            value={websiteBranchId}
            onChange={async (e) => {
              const next = e.target.value;
              setWebsiteBranchId(next);
              try {
                const saved = await api("/api/org-settings", { method: "PATCH", body: { websiteBranchId: next || null, version: orgVersion } });
                setWebsiteBranchId(saved.websiteBranchId || "");
                setOrgVersion(saved.version ?? null);
                showToast(t("shop.saved"), "success");
              } catch (err) {
                await settingsSaveFailed(err);
              }
            }}
          >
            <option value="">{t("shop.noLocation")}</option>
            {branches.filter((b) => b.isActive !== false && b.kind !== "VAN").map((b) => (
              <option key={b.id} value={b.id}>{locale === "en" ? b.nameEn || b.name : b.name}</option>
            ))}
          </select>
          <h2 style={{ marginTop: 18 }}>{t("settings.business")}</h2>
          <div className="settings-fields">
          <label>
            <span>{t("fd.businessName")}</span>
            <input value={businessName} onChange={(e) => setBusinessName(e.target.value)} maxLength={120} required />
          </label>
          <label>
            <span>{t("shop.whatsapp")}</span>
            <input value={whatsappNumber} onChange={(e) => setWhatsappNumber(e.target.value)} placeholder="97433130153" />
          </label>
          <label>
            <span>{t("shop.homeFee")}</span>
            <input type="number" min="0" step="0.01" value={homeVisitFee} onChange={(e) => setHomeVisitFee(e.target.value)} />
          </label>
          <label>
            <span>{t("shop.bookingCancelHours")}</span>
            <input type="number" min="0" max="336" step="1" value={bookingCancelHours} onChange={(e) => setBookingCancelHours(e.target.value)} />
          </label>
          {["phone", "publicEmail", "publicAddress", "hoursText", "hoursTextEn", "notifyEmail"].map((key) => (
            <label key={key}>
              <span>{t(`shop.${key}`)}</span>
              <input dir={key === "hoursText" ? "rtl" : key === "hoursTextEn" ? "ltr" : undefined} value={profile[key]} onChange={(e) => setProfile({ ...profile, [key]: e.target.value })} />
            </label>
          ))}
          {["alertOrder", "alertBooking", "alertRelocation", "alertLowStock"].map((key) => (
            <label key={key} className="settings-check">
              <input type="checkbox" checked={Boolean(profile[key])} onChange={(e) => setProfile({ ...profile, [key]: e.target.checked })} />
              <span>{t(`shop.${key}`)}</span>
            </label>
          ))}
          </div>
          <button
            type="button"
            className="btn-touch"
            style={{ background: "var(--accent)", color: "#fff", marginTop: 12 }}
            onClick={async () => {
              try {
                const saved = await api("/api/org-settings", {
                  method: "PATCH",
                  body: { name: businessName, whatsappNumber, homeVisitFee: Number(homeVisitFee), bookingCancelHours: Number(bookingCancelHours), ...profile, version: orgVersion },
                });
                setBusinessName(saved.name || businessName);
                setWhatsappNumber(saved.whatsappNumber || "");
                setHomeVisitFee(String(saved.homeVisitFee ?? 0));
                setBookingCancelHours(String(saved.bookingCancelHours ?? 24));
                setOrgVersion(saved.version ?? null);
                showToast(t("shop.saved"), "success");
              } catch (err) {
                await settingsSaveFailed(err);
              }
            }}
          >
            {t("common.save")}
          </button>
        </section>
      ) : null}

      {/* fix-ra: location names (Arabic / English) and the main location — owner only. */}
      {isOrgOwner ? <LocationsSettings /> : null}

      {/* fix-co: company details + logo printed on every receipt (Settings → edit). */}
      {canModule("settings", "edit") ? <CompanyProfileSettings /> : null}

      {/* fix-rcp: receipt content — header / footer lines, titles, what is shown (Settings → edit). */}
      {canModule("settings", "edit") ? <ReceiptSettingsForm /> : null}

      {/* fix-hw: receipt printer, cash drawer and scanner test page */}
      {isManager ? (
        <Link to="/settings/devices" className="card settings-devices-link" data-testid="settings-devices-link">
          {t("hw.devices.link")}
        </Link>
      ) : null}

      <section className="settings-print" aria-label={t("nav.printSettings")}>
        <PrintSettings />
      </section>
    </div>
  );
}
