import React, { useEffect, useRef, useState } from "react";
import { api, editErrorMessage, isStaleEdit } from "../api/client.js";
import { useI18n } from "../context/LanguageContext.jsx";
import { useToast } from "../context/ToastContext.jsx";
import { setCompanyProfile } from "../utils/companyProfile.js";
import { CompanyHeader } from "./docs/CompanyHeader.jsx";
import useUxDialog from "./useUxDialog.jsx";

/**
 * fix-co: Settings → "Company details on receipts" (docs/testing/company-profile-receipts.md).
 * The company block and logo printed on every receipt and document. Settings → edit only.
 */
const FIELDS = [
  ["nameEn", 120, true, "ltr"],
  ["nameAr", 120, false, "rtl"],
  ["country", 80],
  ["poBox", 40, false, "ltr"],
  ["address", 160],
  ["tel", 40, false, "ltr"],
  ["fax", 40, false, "ltr"],
  ["email", 120, false, "ltr"],
  ["contactPerson", 80],
  ["taxNumber", 60, false, "ltr", true],
  ["website", 120, false, "ltr", true],
];
const LOGO_MAX = 2 * 1024 * 1024;
const LOGO_ACCEPT = ".png,.jpg,.jpeg,.svg,.webp,image/png,image/jpeg,image/svg+xml,image/webp";

function formOf(p) {
  return Object.fromEntries(FIELDS.map(([k]) => [k, p?.[k] || ""]));
}

export default function CompanyProfileSettings() {
  const { t } = useI18n();
  const dlg = useUxDialog();
  const { showToast } = useToast();
  const [profile, setProfile] = useState(null);
  const [form, setForm] = useState(formOf(null));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);

  const apply = (p) => {
    setProfile(p);
    setForm(formOf(p));
    setCompanyProfile(p);
  };
  const reload = () => api("/api/company-profile").then(apply);

  useEffect(() => {
    reload().catch((e) => setError(editErrorMessage(e, t)));
  }, []);

  const failed = async (e) => {
    setError(editErrorMessage(e, t));
    if (isStaleEdit(e)) await reload().catch(() => null);
  };

  const save = async (e) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      apply(await api("/api/company-profile", { method: "PATCH", body: { ...form, version: profile?.version } }));
      showToast(t("co.saved"), "success");
    } catch (err) {
      await failed(err);
    } finally {
      setBusy(false);
    }
  };

  const upload = async (file) => {
    if (!file) return;
    setError("");
    if (file.size > LOGO_MAX) {
      setError(t("co.logoTooBig"));
      return;
    }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("version", String(profile?.version ?? ""));
      fd.append("file", file);
      apply(await api("/api/company-profile/logo", { method: "POST", body: fd }));
      showToast(t("co.logoSaved"), "success");
    } catch (err) {
      await failed(err);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const removeLogo = async () => {
    if (!(await dlg.ask({ title: t("co.logoRemove"), message: t("co.logoRemoveConfirm"), confirmLabel: t("co.logoRemove"), danger: true, testId: "dlg-logo-remove" }))) return;
    setError("");
    setBusy(true);
    try {
      apply(await api("/api/company-profile/logo", { method: "DELETE", body: { version: profile?.version } }));
      showToast(t("co.logoRemoved"), "success");
    } catch (err) {
      await failed(err);
    } finally {
      setBusy(false);
    }
  };

  if (!profile) {
    return (
      <section className="settings-card" aria-labelledby="co-heading" data-testid="company-settings">
        <h2 id="co-heading">{t("co.title")}</h2>
        {error ? <div role="alert" className="fd-alert">{error}</div> : <p>{t("common.loading")}</p>}
      </section>
    );
  }

  const uploaded = profile.logo?.source === "UPLOAD";
  const preview = { ...profile, ...form };

  return (
    <section className="settings-card co-settings" aria-labelledby="co-heading" data-testid="company-settings">
      <h2 id="co-heading">{t("co.title")}</h2>
      <p>{t("co.intro")}</p>
      {error ? <div role="alert" className="fd-alert" data-testid="co-error">{error}</div> : null}
      <form onSubmit={save}>
        <div className="settings-fields">
          {FIELDS.map(([key, max, required, dir, optional]) => (
            <label key={key}>
              <span>
                {t(key === "contactPerson" ? "co.contactPerson" : `co.${key}`)}
                {optional ? <small> ({t("co.optional")})</small> : null}
              </span>
              <input
                name={`co-${key}`}
                value={form[key]}
                maxLength={max}
                required={!!required}
                dir={dir || "auto"}
                type={key === "email" ? "email" : "text"}
                onChange={(e) => setForm({ ...form, [key]: e.target.value })}
              />
              {key === "nameAr" ? <small className="co-hint">{t("co.nameArHint")}</small> : null}
            </label>
          ))}
        </div>
        <button type="submit" className="btn-touch biz-primary co-save" disabled={busy} data-testid="co-save">{t("co.save")}</button>
      </form>

      <h3 className="co-sub">{t("co.logo")}</h3>
      <p className="co-hint">{t("co.logoHint")}</p>
      <div className="co-logo-row">
        {profile.logo?.dataUrl ? <img className="co-logo-preview" src={profile.logo.dataUrl} alt={t("co.logo")} data-testid="co-logo-preview" /> : null}
        <div className="co-logo-actions">
          <div className="co-hint" data-testid="co-logo-source">{uploaded ? `${t("co.logoUploaded")}: ${profile.logo.fileName || ""}` : t("co.logoDefault")}</div>
          <label className="btn-touch co-file">
            {busy ? t("co.uploading") : uploaded ? t("co.logoReplace") : t("co.logoUpload")}
            <input ref={fileRef} type="file" accept={LOGO_ACCEPT} data-testid="co-logo-input" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} />
          </label>
          {uploaded ? <button type="button" className="btn-touch" onClick={removeLogo} disabled={busy} data-testid="co-logo-remove">{t("co.logoRemove")}</button> : null}
        </div>
      </div>

      <h3 className="co-sub">{t("co.preview")}</h3>
      <div className="co-previews">
        <figure>
          <figcaption>{t("co.previewThermal")}</figcaption>
          <div className="co-preview co-preview--thermal print-paper--thermal80" data-testid="co-preview-thermal"><CompanyHeader profile={preview} /></div>
        </figure>
        <figure>
          <figcaption>{t("co.previewA4")}</figcaption>
          <div className="co-preview co-preview--a4" data-testid="co-preview-a4"><CompanyHeader profile={preview} /></div>
        </figure>
      </div>
      {dlg.element}
    </section>
  );
}
