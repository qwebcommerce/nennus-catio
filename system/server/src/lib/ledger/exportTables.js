/**
 * fix-gl phase 2: report – table for the exports (Excel, CSV with BOM, PDF), English or Arabic.
 * Money cells are dirhams here; the writer turns them into riyals with two decimals. Arabic PDFs use
 * the bundled Noto Sans Arabic through lib/pdfTable.js (the same writer as the other exports).
 */
import * as XLSX from "xlsx";
import { tablePdf } from "../pdfTable.js";
import { qatarDayKey } from "../qatarTime.js";
import { BUCKETS } from "./subledger.js";

const L = (lang, ar, en) => (lang === "ar" ? ar || en || "" : en || ar || "");
const nm = (lang, row) => L(lang, row?.name, row?.nameEn);
const day = (d) => (d ? qatarDayKey(new Date(d)) : "");

const T = {
  code: ["Code", "الرمز"],
  account: ["Account", "الحساب"],
  type: ["Type", "النوع"],
  openingDebit: ["Opening debit", "رصيد افتتاحي مدين"],
  openingCredit: ["Opening credit", "رصيد افتتاحي دائن"],
  debit: ["Debit", "مدين"],
  credit: ["Credit", "دائن"],
  closingDebit: ["Closing debit", "رصيد ختامي مدين"],
  closingCredit: ["Closing credit", "رصيد ختامي دائن"],
  total: ["Total", "الإجمالي"],
  date: ["Date", "التاريخ"],
  number: ["Journal", "القيد"],
  description: ["Description", "البيان"],
  ref: ["Document", "المستند"],
  balance: ["Balance", "الرصيد"],
  charge: ["Charge", "مدين (مستحق)"],
  settlement: ["Settlement", "دائن (سداد)"],
  party: ["Name", "الاسم"],
  current: ["Current", "غير مستحق"],
  d1_30: ["1–30 days", "1–30 يوماً"],
  d31_60: ["31–60 days", "31–60 يوماً"],
  d61_90: ["61–90 days", "61–90 يوماً"],
  d90plus: ["Over 90 days", "أكثر من 90 يوماً"],
  location: ["Location", "الموقع"],
  product: ["Product", "المنتج"],
  sku: ["SKU", "رمز المنتج"],
  quantity: ["Quantity", "الكمية"],
  unit: ["Unit", "الوحدة"],
  unitCost: ["Unit cost", "تكلفة الوحدة"],
  value: ["Value", "القيمة"],
  stockValue: ["Stock value", "قيمة المخزون"],
  ledger: ["General ledger", "دفتر الأستاذ"],
  difference: ["Difference", "الفرق"],
  line: ["Line", "البند"],
  amount: ["Amount", "المبلغ"],
  compare: ["Comparison", "المقارنة"],
  asset: ["Asset", "الأصل"],
  category: ["Category", "الفئة"],
  acquired: ["Acquired", "تاريخ الشراء"],
  cost: ["Cost", "التكلفة"],
  life: ["Life (months)", "العمر (شهور)"],
  accumulated: ["Accumulated depreciation", "مجمع الإهلاك"],
  bookValue: ["Book value", "القيمة الدفترية"],
  status: ["Status", "الحالة"],
  month: ["Month", "الشهر"],
  posted: ["Posted", "مُرحّل"],
  user: ["User", "المستخدم"],
  action: ["Action", "الإجراء"],
  summary: ["Details", "التفاصيل"],
  counted: ["Counted", "المعدود"],
};

const col = (key, kind = "text", label = null) => ({ key, kind, en: label?.[0] || T[key]?.[0] || key, ar: label?.[1] || T[key]?.[1] || key });

const SECTION = {
  assets: ["Assets", "الأصول"],
  liabilities: ["Liabilities", "الالتزامات"],
  equity: ["Equity", "حقوق الملكية"],
  priorYearsProfit: ["Profit of earlier years not yet closed", "أرباح سنوات سابقة لم تُقفل"],
  currentYearProfit: ["Current-year profit", "ربح السنة الحالية"],
  totalAssets: ["Total assets", "إجمالي الأصول"],
  totalLiabilities: ["Total liabilities", "إجمالي الالتزامات"],
  totalEquity: ["Total equity", "إجمالي حقوق الملكية"],
  le: ["Total liabilities and equity", "إجمالي الالتزامات وحقوق الملكية"],
  revenue: ["Revenue", "الإيرادات"],
  discounts: ["Less coupon discounts", "ناقص خصومات الكوبونات"],
  returns: ["Less returns and refunds", "ناقص المرتجعات"],
  netRevenue: ["Net revenue", "صافي الإيرادات"],
  costOfSales: ["Cost of sales", "تكلفة المبيعات"],
  grossProfit: ["Gross profit", "مجمل الربح"],
  operatingExpenses: ["Operating expenses", "المصروفات التشغيلية"],
  operatingProfit: ["Operating profit (= Finance net profit)", "الربح التشغيلي (= صافي ربح المالية)"],
  otherIncome: ["Other income", "إيرادات أخرى"],
  otherExpenses: ["Other expenses", "مصروفات أخرى"],
  netProfit: ["Net profit", "صافي الربح"],
};
const S = (lang, k) => L(lang, SECTION[k][1], SECTION[k][0]);

const CHANNEL = { IN_STORE: ["Shop", "المتجر"], VAN: ["Van", "السيارة"], WEBSITE: ["Website", "الموقع"], SALES_ORDER: ["Sales orders / B2B", "طلبات البيع والجملة"], GROOMING: ["Grooming", "التجميل"], RELOCATION: ["Relocation", "نقل الحيوانات"], NONE: ["Business-wide", "على مستوى المنشأة"] };
const STATUS = {
  ACTIVE: ["Active", "نشط"], DISPOSED: ["Disposed", "مُستبعد"], DISPOSAL_PENDING: ["Disposal awaiting approval", "استبعاد بانتظار الموافقة"],
  ACQUISITION_SUBMITTED: ["Awaiting approval", "بانتظار الموافقة"], ACQUISITION_DRAFT: ["Draft", "مسودة"], ACQUISITION_REJECTED: ["Rejected", "مرفوض"], ACQUISITION_MISSING: ["No journal", "بلا قيد"],
  DRAFT: ["Draft", "مسودة"], FINALISED: ["Finalised", "مُعتمدة"], SUBMITTED: ["Awaiting approval", "بانتظار الموافقة"], DONE: ["Done", "منتهية"], CANCELLED: ["Cancelled", "ملغاة"],
};
const CATEGORY = { FURNITURE: ["Furniture", "أثاث"], EQUIPMENT: ["Equipment", "معدات"], VEHICLE: ["Vehicle", "سيارة"], IT: ["Computers / IT", "حواسيب وتقنية"], FITOUT: ["Shop fit-out", "تجهيزات المحل"], OTHER: ["Other", "أخرى"] };
const ACC_TYPE = { ASSET: ["Asset", "أصل"], LIABILITY: ["Liability", "التزام"], EQUITY: ["Equity", "حقوق ملكية"], INCOME: ["Income", "إيراد"], EXPENSE: ["Expense", "مصروف"] };
const tr = (map, k, lang) => (map[k] ? L(lang, map[k][1], map[k][0]) : k || "");

/** Builds { title, subtitle, columns, rows } for a report. */
export function buildTable(report, data, lang, ctx = {}) {
  const sub = (txt) => txt;
  switch (report) {
    case "trial-balance":
      return {
        title: L(lang, "ميزان المراجعة", "Trial balance"),
        subtitle: sub(`${data.from} – ${data.to}${ctx.branchName ? ` · ${ctx.branchName}` : ""}`),
        columns: [col("code"), col("account"), col("type"), col("openingDebit", "money"), col("openingCredit", "money"), col("debit", "money"), col("credit", "money"), col("closingDebit", "money"), col("closingCredit", "money")],
        rows: [
          ...data.rows.map((r) => ({ ...r, account: nm(lang, r), type: tr(ACC_TYPE, r.type, lang) })),
          { code: "", account: L(lang, "الإجمالي", "Total"), type: "", ...data.totals },
        ],
      };
    case "balance-sheet": {
      const n = data.days.length;
      const cols = [col("code"), col("line", "text", ["Line", "البند"]), ...data.days.map((d, i) => col(`a${i}`, "money", [d, d]))];
      const rows = [];
      const line = (label, amounts, code = "") => rows.push({ code, line: label, ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`a${i}`, amounts[i] ?? ""])) });
      const head = (label) => rows.push({ code: "", line: label });
      const section = (key, sec) => {
        head(S(lang, key));
        for (const r of sec.rows) line(`${"  ".repeat(r.level)}${nm(lang, r)}`, r.amounts, r.code);
      };
      section("assets", data.assets);
      line(S(lang, "totalAssets"), data.assets.total);
      section("liabilities", data.liabilities);
      line(S(lang, "totalLiabilities"), data.liabilities.total);
      section("equity", data.equity);
      line(S(lang, "priorYearsProfit"), data.equity.priorYearsProfit);
      line(S(lang, "currentYearProfit"), data.equity.currentYearProfit);
      line(S(lang, "totalEquity"), data.equity.total);
      line(S(lang, "le"), data.liabilitiesAndEquity);
      return { title: L(lang, "الميزانية العمومية", "Balance sheet"), subtitle: `${data.days.join(" / ")}${ctx.branchName ? ` · ${ctx.branchName}` : ""}`, columns: cols, rows };
    }
    case "income-statement": {
      const per = data.periods.length;
      const chans = data.byChannel ? data.channels : [];
      const cols = [col("code"), col("line", "text", ["Line", "البند"]), ...chans.map((c) => col(`c_${c}`, "money", CHANNEL[c] || [c, c])), ...data.periods.map((p, i) => col(`a${i}`, "money", i === 0 ? [`${p.from} – ${p.to}`, `${p.from} – ${p.to}`] : [`${p.from} – ${p.to}`, `${p.from} – ${p.to}`]))];
      const rows = [];
      const line = (label, amounts, channels = null, code = "") => rows.push({ code, line: label, ...Object.fromEntries(Array.from({ length: per }, (_, i) => [`a${i}`, amounts[i]])), ...(channels ? Object.fromEntries(chans.map((c) => [`c_${c}`, channels[c] ?? ""])) : {}) });
      const section = (k) => {
        const sec = data.sections[k];
        rows.push({ code: "", line: S(lang, k) });
        for (const r of sec.rows) line(`  ${nm(lang, r)}`, r.amounts, r.channels, r.code);
        line(`${L(lang, "مجموع", "Total")} ${S(lang, k)}`, sec.total.amounts, sec.total.channels);
      };
      const ch = (k) => (data.channelTotals ? Object.fromEntries(chans.map((c) => [c, data.channelTotals[c][k]])) : null);
      section("revenue");
      section("discounts");
      section("returns");
      line(S(lang, "netRevenue"), data.netRevenue, ch("netRevenue"));
      section("costOfSales");
      line(S(lang, "grossProfit"), data.grossProfit, ch("grossProfit"));
      section("operatingExpenses");
      line(S(lang, "operatingProfit"), data.operatingProfit);
      section("otherIncome");
      section("otherExpenses");
      line(S(lang, "netProfit"), data.netProfit);
      return { title: L(lang, "قائمة الدخل", "Income statement"), subtitle: `${data.from} – ${data.to}${ctx.branchName ? ` · ${ctx.branchName}` : ""}`, columns: cols, rows };
    }
    case "account-statement":
      return {
        title: `${L(lang, "كشف حساب", "Account statement")} ${data.account.code} ${nm(lang, data.account)}`,
        subtitle: `${data.from} – ${data.to}${ctx.branchName ? ` · ${ctx.branchName}` : ""}`,
        columns: [col("date"), col("number"), col("description"), col("ref"), col("debit", "money"), col("credit", "money"), col("balance", "money")],
        rows: [
          { date: data.from, number: "", description: L(lang, "الرصيد الافتتاحي", "Opening balance"), balance: data.opening },
          ...data.rows.map((r) => ({ date: day(r.entryDate), number: r.number, description: L(lang, r.description, r.descriptionEn) + (r.memo ? ` (${r.memo})` : ""), ref: r.documentRef || "", debit: r.debit || "", credit: r.credit || "", balance: r.balance })),
          { date: data.to, number: "", description: L(lang, "الرصيد الختامي", "Closing balance"), debit: data.debit, credit: data.credit, balance: data.closing },
        ],
      };
    case "customer-statement":
    case "supplier-statement":
      return {
        title: `${report === "customer-statement" ? L(lang, "كشف حساب عميل", "Customer statement") : L(lang, "كشف حساب مورد", "Supplier statement")}: ${data.partyName ? nm(lang, data.partyName) : ""}`,
        subtitle: `${data.from} – ${data.to}`,
        columns: [col("date"), col("number"), col("description"), col("account"), col("ref"), col("charge", "money"), col("settlement", "money"), col("balance", "money")],
        rows: [
          { date: data.from, description: L(lang, "الرصيد الافتتاحي", "Opening balance"), balance: data.opening },
          ...data.rows.map((r) => ({ date: day(r.entryDate), number: r.number, description: L(lang, r.description, r.descriptionEn), account: `${r.account.code} ${nm(lang, r.account)}`, ref: r.documentRef || "", charge: r.charge || "", settlement: r.settlement || "", balance: r.balance })),
          { date: data.to, description: L(lang, "الرصيد الختامي", "Closing balance"), charge: data.charges, settlement: data.settlements, balance: data.closing },
        ],
      };
    case "aging":
      return {
        title: data.party === "supplier" ? L(lang, "أعمار ديون الموردين", "Supplier aging") : L(lang, "أعمار ديون العملاء", "Customer aging"),
        subtitle: `${L(lang, "حتى", "As of")} ${data.asOf} · ${data.basis === "due" ? L(lang, "حسب تاريخ الاستحقاق", "by due date") : L(lang, "حسب تاريخ المستند", "by document date")}${data.tieOut ? ` · ${L(lang, "الحسابات الرقابية", "Control accounts")} ${(data.tieOut.controlTotal / 100).toFixed(2)} ${data.tieOut.ok ? "✓" : "≠"}` : ""}`,
        columns: [col("party"), ...BUCKETS.map((b) => col(b, "money")), col("total", "money")],
        rows: [
          ...data.rows.map((r) => ({ party: r.partyId ? nm(lang, r) || r.partyId : L(lang, "بدون عميل / مورد", "No customer / supplier"), ...r.buckets, total: r.total })),
          { party: L(lang, "الإجمالي", "Total"), ...data.totals },
        ],
      };
    case "inventory-valuation":
      return {
        title: L(lang, "تقييم المخزون مقابل دفتر الأستاذ", "Inventory valuation against the ledger"),
        subtitle: `${L(lang, "حتى", "As of")} ${data.asOf}`,
        columns: [col("location"), col("product"), col("sku"), col("quantity", "num"), col("unit"), col("unitCost", "money"), col("value", "money"), col("ledger", "money"), col("difference", "money")],
        rows: [
          ...data.rows.map((r) => ({ location: L(lang, r.location, r.locationEn), product: `${L(lang, r.product, r.productEn)}${r.damaged ? ` (${L(lang, "تالف", "damaged")})` : ""}`, sku: r.sku, quantity: r.sellBy === "WEIGHT" ? r.quantity / 1000 : r.quantity, unit: r.sellBy === "WEIGHT" ? "kg" : L(lang, "قطعة", "pc"), unitCost: r.unitCost, value: r.value })),
          ...data.locations.map((x) => ({ location: nm(lang, x), product: L(lang, "مجموع الموقع", "Location total"), value: x.stockValue, ledger: x.ledger, difference: x.difference })),
          { location: L(lang, "الإجمالي", "Total"), value: data.total.stockValue, ledger: data.total.ledger, difference: data.total.difference },
        ],
      };
    case "fixed-assets":
      return {
        title: L(lang, "سجل الأصول الثابتة", "Fixed asset register"),
        subtitle: ctx.today || "",
        columns: [col("number", "text", ["Number", "الرقم"]), col("asset"), col("category"), col("location"), col("acquired"), col("cost", "money"), col("life", "num"), col("accumulated", "money"), col("bookValue", "money"), col("status")],
        rows: data.map((a) => ({ number: a.number, asset: L(lang, a.name, a.nameEn), category: tr(CATEGORY, a.category, lang), location: a.branchName ? L(lang, a.branchName.name, a.branchName.nameEn) : "", acquired: day(a.acquisitionDate), cost: a.cost, life: a.usefulLifeMonths, accumulated: a.accumulated, bookValue: a.bookValue, status: tr(STATUS, a.status, lang) })),
      };
    case "asset-schedule":
      return {
        title: `${L(lang, "جدول إهلاك", "Depreciation schedule")} ${data.number} ${L(lang, data.name, data.nameEn)}`,
        subtitle: `${L(lang, "التكلفة", "Cost")} ${(data.cost / 100).toFixed(2)} · ${L(lang, "الخردة", "Salvage")} ${(data.salvage / 100).toFixed(2)}`,
        columns: [col("month"), col("amount", "money"), col("accumulated", "money"), col("bookValue", "money"), col("posted")],
        rows: data.schedule.map((s) => ({ ...s, posted: s.posted ? L(lang, "نعم", "Yes") : L(lang, "لا", "No") })),
      };
    case "reconciliation": {
      const s = data.summary;
      const rows = [
        { line: L(lang, "رصيد دفتر الأستاذ", "Balance per ledger"), amount: s.ledgerBalance },
        { line: L(lang, "رصيد الكشف (المُدخل)", "Balance per statement"), amount: s.statementBalance },
        { line: L(lang, "قيود في الدفتر لم تظهر في الكشف", "In the ledger, not yet on the statement"), amount: s.ledgerNotOnStatement },
        { line: L(lang, "بنود في الكشف لم تُسجّل في الدفتر", "On the statement, not yet in the ledger"), amount: s.statementNotInLedger },
        { line: L(lang, "الرصيد المعدّل حسب الكشف", "Adjusted statement balance"), amount: s.adjustedStatement },
        { line: L(lang, "الرصيد المعدّل حسب الدفتر", "Adjusted ledger balance"), amount: s.adjustedLedger },
        { line: L(lang, "الفرق", "Difference"), amount: s.difference },
        { line: "" },
        { line: L(lang, "البنود المعلّقة", "Outstanding items") },
        ...data.outstanding.ledger.map((l) => ({ line: `${day(l.entryDate)} ${l.number || ""} ${L(lang, l.description, l.descriptionEn)}`, amount: l.amount ?? Number(l.debit) - Number(l.credit) })),
        ...data.outstanding.statement.map((x) => ({ line: `${day(x.lineDate)} ${L(lang, "كشف", "Statement")}: ${x.description}`, amount: x.amount })),
      ];
      return {
        title: `${L(lang, "تسوية", "Reconciliation")} ${data.number} — ${data.account.code} ${nm(lang, data.account)}`,
        subtitle: `${L(lang, "حتى", "As of")} ${data.statementDay} · ${tr(STATUS, data.status, lang)}`,
        columns: [col("line", "text", ["Line", "البند"]), col("amount", "money")],
        rows,
      };
    }
    case "cash-counts":
      return {
        title: L(lang, "عدّ النقد", "Cash counts"),
        subtitle: ctx.today || "",
        columns: [col("number", "text", ["Number", "الرقم"]), col("date"), col("location"), col("counted", "money"), col("ledger", "money"), col("difference", "money"), col("status")],
        rows: data.map((r) => ({ number: r.number, date: day(r.statementDate), location: r.branch ? L(lang, r.branch.name, r.branch.nameEn) : "", counted: r.closingBalance, ledger: r.ledgerBalance, difference: r.difference, status: tr(STATUS, r.status, lang) })),
      };
    case "audit-log":
      return {
        title: L(lang, "سجل تدقيق المحاسبة", "Accounting audit log"),
        subtitle: ctx.filters || "",
        columns: [col("date", "text", ["Time", "الوقت"]), col("user"), col("action"), col("summary")],
        rows: data.map((r) => ({ date: r.createdAt ? new Date(new Date(r.createdAt).getTime() + 3 * 3600000).toISOString().slice(0, 16).replace("T", " ") : "", user: r.user ? L(lang, r.user.name, r.user.nameEn) : "", action: r.action, summary: r.summary || "" })),
      };
    default:
      return null;
  }
}

const riyal = (v) => (typeof v === "number" ? Math.round(v) / 100 : v);

/** Writes the table in a format. Returns { buffer, mime, ext }. */
export async function writeTable(table, format, lang, company = null) {
  const headers = table.columns.map((c) => (lang === "ar" ? c.ar : c.en));
  const cells = table.rows.map((r) => table.columns.map((c) => {
    const v = r[c.key];
    if (v === "" || v == null) return "";
    if (c.kind === "money") return typeof v === "number" ? riyal(v) : v;
    return v;
  }));
  if (format === "xlsx") {
    const aoa = [[table.title], [table.subtitle || ""], [], headers, ...cells];
    const sheet = XLSX.utils.aoa_to_sheet(aoa);
    cells.forEach((row, r) => row.forEach((v, c) => {
      if (table.columns[c].kind === "money" && typeof v === "number") {
        const cell = sheet[XLSX.utils.encode_cell({ r: r + 4, c })];
        if (cell) cell.z = "#,##0.00";
      }
    }));
    sheet["!cols"] = table.columns.map((c) => ({ wch: c.kind === "text" ? 34 : 15 }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, String(table.title).replace(/[\\/?*[\]:]/g, " ").slice(0, 31));
    if (lang === "ar") book.Workbook = { Views: [{ RTL: true }] };
    return { buffer: XLSX.write(book, { type: "buffer", bookType: "xlsx" }), mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx" };
  }
  if (format === "pdf") {
    const buffer = await tablePdf({
      title: table.title,
      subtitle: table.subtitle,
      headers,
      rows: cells.map((row) => row.map((v, c) => (table.columns[c].kind === "money" && typeof v === "number" ? v.toFixed(2) : v))),
      rtl: lang === "ar",
      numeric: table.columns.map((c) => c.kind !== "text"),
      company, // fix-co: company block + logo
    });
    return { buffer, mime: "application/pdf", ext: "pdf" };
  }
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [esc(table.title), esc(table.subtitle || ""), "", headers.map(esc).join(","), ...cells.map((row) => row.map((v, c) => esc(table.columns[c].kind === "money" && typeof v === "number" ? v.toFixed(2) : v)).join(","))];
  return { buffer: Buffer.from(`﻿${lines.join("\r\n")}`, "utf8"), mime: "text/csv; charset=utf-8", ext: "csv" };
}
