import React from "react";
import { useI18n } from "../../context/LanguageContext.jsx";
import { companyName, useCompanyProfile } from "../../utils/companyProfile.js";
// fix-rx: one content column for every receipt (company block, title, table, totals)
import "./receiptColumn.css";

/**
 * fix-co: the company block printed at the top of every receipt and document — small logo, name,
 * country line, P.O. Box / address, tel / fax, email, contact, tax no., website
 * (docs/testing/company-profile-receipts.md). The one place to change the printed company details.
 *
 * Compact on purpose: on 80 / 58 mm thermal paper it stacks and centres (CSS .co-head in
 * index.css), on A4 the logo sits beside the text. Numbers, e-mail and web addresses are LTR
 * islands so they read correctly inside Arabic text. `profile` overrides the cached profile
 * (documents that bring their own copy from the API).
 */
export function CompanyHeader({ profile: override = null, className = "", showLogo = true }) {
  const { t, locale } = useI18n();
  const cached = useCompanyProfile();
  const p = override?.nameEn || override?.nameAr ? override : cached;
  if (!p) return null;
  const name = companyName(p, locale);
  // fix-rcp: receipts hide the logo when Settings → Receipt content says so
  const logo = showLogo ? p.logo?.dataUrl || null : null;
  const ltr = (v, testId) => <bdi dir="ltr" data-testid={testId}>{v}</bdi>;
  const sep = <span className="co-sep" aria-hidden="true"> · </span>;
  const contactLine = [
    p.tel ? <span key="tel">{t("co.tel")}: {ltr(p.tel, "company-tel")}</span> : null,
    p.fax ? <span key="fax">{t("co.fax")}: {ltr(p.fax, "company-fax")}</span> : null,
  ].filter(Boolean);
  const mailLine = [
    p.email ? <span key="email">{t("co.email")}: {ltr(p.email, "company-email")}</span> : null,
    p.website ? <span key="web">{ltr(p.website, "company-website")}</span> : null,
  ].filter(Boolean);
  const personLine = [
    p.contactPerson ? <span key="c">{t("co.contact")}: <bdi>{p.contactPerson}</bdi></span> : null,
    p.taxNumber ? <span key="tax">{t("co.tax")}: {ltr(p.taxNumber, "company-tax")}</span> : null,
  ].filter(Boolean);
  const joined = (parts) => parts.flatMap((el, i) => (i ? [<React.Fragment key={`s${i}`}>{sep}</React.Fragment>, el] : [el]));
  return (
    <div className={`co-head ${className}`.trim()} data-testid="company-header">
      {logo ? <img className="co-logo" src={logo} alt={name} data-testid="company-logo" data-logo-source={p.logo?.source || ""} /> : null}
      <div className="co-text">
        {p.country ? <div className="co-country">{p.country}</div> : null}
        <div className="co-name" data-testid="company-name">{name}</div>
        {p.poBox || p.address ? (
          <div>
            {p.poBox ? <span>{t("co.poBox")} {ltr(p.poBox, "company-pobox")}</span> : null}
            {p.poBox && p.address ? sep : null}
            {p.address ? <bdi>{p.address}</bdi> : null}
          </div>
        ) : null}
        {contactLine.length ? <div>{joined(contactLine)}</div> : null}
        {mailLine.length ? <div>{joined(mailLine)}</div> : null}
        {personLine.length ? <div>{joined(personLine)}</div> : null}
      </div>
    </div>
  );
}

export default CompanyHeader;
