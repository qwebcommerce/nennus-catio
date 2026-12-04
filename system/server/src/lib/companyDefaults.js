/**
 * fix-co: default company details printed on receipts until an admin changes them in Settings
 * (owner decision: the details from the reference image). No imports, so the seed can use it.
 * Keep in step with migration 20261212100000_company_profile.
 */
export const DEFAULT_COMPANY = Object.freeze({
  nameEn: "Al Nawras Medi-Lab Supplies",
  nameAr: null,
  country: "UNITED ARAB EMIRATES",
  poBox: "27426",
  address: "Sharjah - U.A.E",
  tel: "9716 5344550",
  fax: "9716 5340255",
  email: "alnawras@emirates.net.ae",
  contactPerson: "Ms. Mohini Sanil",
  taxNumber: null,
  website: null,
});
