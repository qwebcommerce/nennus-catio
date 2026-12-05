import { productDisplayName } from "./productName.js";
import { companyName, getCompanyProfile } from "./companyProfile.js";
import { getReceiptSettings, receiptLines, receiptTitle } from "./receiptSettings.js";

const PAY_AR = {
  CASH: "نقدي",
  CARD: "بطاقة",
  ONLINE: "أونلاين",
  FAWRAN: "فوراً",
  PAYMENT_LINK: "رابط دفع",
  SPLIT: "تقسيم",
  ON_ACCOUNT: "على الحساب",
  ON_DELIVERY: "عند الاستلام",
};
const PAY_EN = {
  CASH: "Cash",
  CARD: "Card",
  ONLINE: "Online",
  FAWRAN: "Fawran",
  PAYMENT_LINK: "Payment link",
  SPLIT: "Split",
  ON_ACCOUNT: "On account",
  ON_DELIVERY: "On delivery",
};

function payLabel(method, locale) {
  const m = String(method || "").toUpperCase();
  return locale === "en" ? PAY_EN[m] || m : PAY_AR[m] || m;
}

/**
 * نص فاتورة بسيط للطابعة النصية أو الحافظة
 */
export function buildReceiptPlainText(sale, branchName, locale) {
  if (!sale) return "";
  const loc = locale === "en" ? "en-US" : "ar-SA";
  const cur = locale === "en" ? "QAR" : "ر.ق";
  const lines = [];
  // fix-co: company block at the top of the text receipt too (no logo in plain text).
  const co = getCompanyProfile();
  if (co) {
    const en = locale === "en";
    if (co.country) lines.push(co.country);
    lines.push(companyName(co, locale));
    const box = [co.poBox ? `${en ? "P.O. Box" : "ص.ب"} ${co.poBox}` : "", co.address || ""].filter(Boolean).join(" · ");
    if (box) lines.push(box);
    const tel = [co.tel ? `${en ? "Tel" : "هاتف"}: ${co.tel}` : "", co.fax ? `${en ? "Fax" : "فاكس"}: ${co.fax}` : ""].filter(Boolean).join(" · ");
    if (tel) lines.push(tel);
    if (co.email) lines.push(`${en ? "Email" : "البريد"}: ${co.email}`);
    if (co.contactPerson) lines.push(`${en ? "Contact" : "جهة الاتصال"}: ${co.contactPerson}`);
    if (co.taxNumber) lines.push(`${en ? "Tax No." : "الرقم الضريبي"}: ${co.taxNumber}`);
    if (co.website) lines.push(co.website);
    lines.push("---");
  }
  // fix-rcp: Settings → Receipt content (extra header lines, title, toggles, footer)
  const rs = getReceiptSettings();
  const extra = receiptLines(rs, "header", locale);
  if (extra.length) lines.push(...extra, "---");
  lines.push(receiptTitle(rs, "sale", locale, locale === "en" ? "SALES INVOICE" : "فاتورة بيع"));
  lines.push("---");
  const storeLine = branchName || sale.branch?.name || "";
  if (storeLine) lines.push(storeLine);
  lines.push(`${locale === "en" ? "Date" : "التاريخ"}: ${new Date(sale.createdAt).toLocaleString(loc)}`);
  lines.push(`${locale === "en" ? "Invoice #" : "رقم الفاتورة"}: ${sale.invoiceNumber || sale.id}`);
  const sellerName =
    locale === "en" && sale.user?.nameEn?.trim()
      ? sale.user.nameEn.trim()
      : sale.user?.name || "—";
  const sellerLabel = locale === "en" ? "Cashier" : "الكاشير";
  if (rs.showCashier) lines.push(`${sellerLabel}: ${sellerName}${sale.user?.email ? ` (${sale.user.email})` : ""}`);
  if (sale.orderChannel === "VAN") {
    lines.push(locale === "en" ? "Location: Van" : "الموقع: سيارة");
  }
  if (!rs.showPayments) {
    /* payment breakdown hidden */
  } else if (sale.paymentMethod === "SPLIT" && Array.isArray(sale.paymentSplits)) {
    lines.push(`${locale === "en" ? "Payment" : "الدفع"}:`);
    for (const row of sale.paymentSplits) {
      lines.push(
        `  ${payLabel(row.method, locale)}: ${Number(row.amount).toFixed(2)} ${cur}`
      );
    }
  } else {
    lines.push(
      `${locale === "en" ? "Payment" : "الدفع"}: ${payLabel(sale.paymentMethod, locale)}`
    );
  }
  if (sale.paymentReference && rs.showPayments) {
    lines.push(`${locale === "en" ? "Reference" : "المرجع"}: ${sale.paymentReference}`);
  }
  if (sale.customer && rs.showCustomer) {
    lines.push(
      `${locale === "en" ? "Customer" : "العميل"}: ${sale.customer.name}${sale.customer.phone ? ` — ${sale.customer.phone}` : ""}`
    );
  }
  if (sale.orderNote) {
    lines.push(`${locale === "en" ? "Note" : "ملاحظة"}: ${sale.orderNote}`);
  }
  lines.push("---");
  for (const it of sale.items || []) {
    const nm = productDisplayName(it.product, locale);
    const qty = it.product?.sellBy === "WEIGHT" ? `${(Number(it.quantity) / 1000).toFixed(3)} kg` : it.quantity;
    lines.push(`${nm} ×${qty} = ${it.isFree ? (locale === "en" ? "Free" : "مجاناً") : `${Number(it.subtotal).toFixed(2)} ${cur}`}`);
    const sku = it.variant?.sku || it.product?.sku;
    if (rs.showSku && sku) lines.push(`  SKU ${sku}`);
  }
  lines.push("---");
  const sub = sale.items?.reduce((s, it) => s + Number(it.subtotal), 0) ?? Number(sale.total);
  const disc = Number(sale.discountAmount ?? 0);
  const offers = Number(sale.promotionDiscount ?? 0);
  if (rs.showDiscounts || disc + offers <= 0) lines.push(`${locale === "en" ? "Subtotal" : "المجموع"}: ${sub.toFixed(2)} ${cur}`);
  if (disc > 0 && rs.showDiscounts) lines.push(`${locale === "en" ? "Discount" : "الخصم"}: -${disc.toFixed(2)} ${cur}`);
  if (offers > 0 && rs.showDiscounts) lines.push(`${locale === "en" ? "Offers" : "العروض"}: -${offers.toFixed(2)} ${cur}`);
  lines.push(`${locale === "en" ? "TOTAL" : "الإجمالي"}: ${Number(sale.total).toFixed(2)} ${cur}`);
  const dueLine = Number(sale.amountDue ?? 0);
  if (dueLine > 0.001) {
    lines.push(
      `${locale === "en" ? "Paid" : "المدفوع"}: ${Number(sale.amountPaid ?? sale.total).toFixed(2)} ${cur}`
    );
    lines.push(
      `${locale === "en" ? "On account" : "متبقٍ على الحساب"}: ${dueLine.toFixed(2)} ${cur}`
    );
  }
  if (rs.showSavings && disc + offers > 0) lines.push(locale === "en" ? `You saved ${(disc + offers).toFixed(2)} ${cur}` : `وفّرت ${(disc + offers).toFixed(2)} ${cur}`);
  const foot = [...receiptLines(rs, "footer", locale), ...receiptLines(rs, "policy", locale), ...receiptLines(rs, "contact", locale)];
  if (foot.length) lines.push("---", ...foot);
  return lines.join("\n");
}
