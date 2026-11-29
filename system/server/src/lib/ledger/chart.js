/**
 * fix-gl: default chart of accounts for a Qatar pet retail / grooming business (bilingual),
 * seeded per organisation, idempotent (an account that exists by system key or code is kept as
 * the staff left it). The posting engine finds accounts by `systemKey`; staff may rename those
 * accounts, never delete or retype them (database trigger nc_account_rules).
 *
 * reportGroup (P&L accounts) is what the Finance reconciliation and phase-2 reports sum:
 *   REVENUE, DISCOUNT (coupon discounts, posted gross), RETURNS, COGS, COMPLIMENTARY,
 *   FREIGHT_SOLD, OPEX (the Finance expense categories), OTHER (not in Finance: stock count and
 *   valuation differences, cash over / short, customer balance adjustments, other income).
 */

/** [code, systemKey|null, type, normalBalance, nameAr, nameEn, extra] — parents by code prefix (see PARENTS). */
const A = (code, systemKey, type, normal, nameAr, nameEn, extra = {}) => ({ code, systemKey, type, normalBalance: normal, name: nameAr, nameEn, ...extra });
const G = (code, type, normal, nameAr, nameEn) => A(code, null, type, normal, nameAr, nameEn, { isGroup: true });

export const DEFAULT_CHART = [
  G("1000", "ASSET", "DEBIT", "الأصول", "Assets"),
  G("1100", "ASSET", "DEBIT", "النقد والبنوك", "Cash and bank"),
  A("1110", "CASH", "ASSET", "DEBIT", "النقد في الصندوق", "Cash on hand", { isControl: true, description: "One account; the location is a dimension on each line." }),
  A("1120", "BANK", "ASSET", "DEBIT", "البنك", "Bank"),
  A("1130", "CARD_CLEARING", "ASSET", "DEBIT", "تسوية البطاقات (SkipCash)", "Card clearing (SkipCash / card)", { isControl: true }),
  A("1140", "FAWRAN_CLEARING", "ASSET", "DEBIT", "تسوية فوراً وروابط الدفع", "Fawran / payment-link clearing", { isControl: true }),
  A("1190", "SUSPENSE", "ASSET", "DEBIT", "حساب معلّق", "Suspense"),
  G("1200", "ASSET", "DEBIT", "الذمم المدينة", "Receivables"),
  A("1210", "AR", "ASSET", "DEBIT", "ذمم العملاء (البيع الآجل)", "Accounts receivable – customer accounts", { isControl: true }),
  A("1220", "AR_SO", "ASSET", "DEBIT", "ذمم طلبات البيع والجملة", "Accounts receivable – sales orders / B2B", { isControl: true }),
  A("1230", "COD_RECEIVABLE", "ASSET", "DEBIT", "مبالغ الدفع عند الاستلام", "Cash on delivery receivable", { isControl: true }),
  A("1240", "SUPPLIER_PREPAY", "ASSET", "DEBIT", "دفعات مقدمة للموردين", "Supplier prepayments", { isControl: true }),
  G("1300", "ASSET", "DEBIT", "المخزون", "Inventory"),
  A("1310", "INVENTORY", "ASSET", "DEBIT", "المخزون", "Inventory", { isControl: true }),
  A("1320", "DAMAGED_STOCK", "ASSET", "DEBIT", "بضاعة تالفة محتجزة", "Damaged stock held", { isControl: true }),
  A("1330", "FREIGHT_PENDING", "ASSET", "DEBIT", "شحن بانتظار الاستلام (تكلفة الوصول)", "Freight awaiting receipt (landed cost)", { isControl: true }),
  G("1500", "ASSET", "DEBIT", "الأصول الثابتة", "Fixed assets"),
  A("1510", "FIXED_ASSETS", "ASSET", "DEBIT", "أثاث ومعدات", "Furniture and equipment"),
  A("1520", "VEHICLES", "ASSET", "DEBIT", "السيارات", "Vehicles"),
  A("1590", "ACCUM_DEPRECIATION", "ASSET", "CREDIT", "مجمع الإهلاك", "Accumulated depreciation"),

  G("2000", "LIABILITY", "CREDIT", "الالتزامات", "Liabilities"),
  A("2100", "AP", "LIABILITY", "CREDIT", "ذمم الموردين (والشحن)", "Accounts payable (suppliers and freight)", { isControl: true, description: "The supplier is a dimension on each line; freight companies are suppliers." }),
  A("2200", "CUSTOMER_DEPOSITS", "LIABILITY", "CREDIT", "دفعات العملاء المقدمة", "Customer deposits (paid before delivery)", { isControl: true }),
  A("2300", "REFUNDS_PAYABLE", "LIABILITY", "CREDIT", "مبالغ مستحقة للعملاء (مرتجعات السيارات)", "Customer refunds payable (van returns)", { isControl: true }),
  A("2900", "OTHER_PAYABLES", "LIABILITY", "CREDIT", "ذمم دائنة أخرى", "Other payables"),

  G("3000", "EQUITY", "CREDIT", "حقوق الملكية", "Equity"),
  A("3100", "CAPITAL", "EQUITY", "CREDIT", "رأس المال", "Owner's capital"),
  A("3200", "OPENING_EQUITY", "EQUITY", "CREDIT", "حقوق ملكية الأرصدة الافتتاحية", "Opening balance equity"),
  A("3300", "RETAINED_EARNINGS", "EQUITY", "CREDIT", "الأرباح المحتجزة", "Retained earnings"),

  G("4000", "INCOME", "CREDIT", "الإيرادات", "Income"),
  G("4100", "INCOME", "CREDIT", "إيرادات المبيعات", "Sales revenue"),
  A("4110", "REVENUE_IN_STORE", "INCOME", "CREDIT", "مبيعات المتجر", "Shop sales", { reportGroup: "REVENUE" }),
  A("4120", "REVENUE_VAN", "INCOME", "CREDIT", "مبيعات السيارة", "Van sales", { reportGroup: "REVENUE" }),
  A("4130", "REVENUE_WEBSITE", "INCOME", "CREDIT", "مبيعات الموقع", "Website sales", { reportGroup: "REVENUE" }),
  A("4140", "REVENUE_SALES_ORDER", "INCOME", "CREDIT", "طلبات البيع والجملة", "Sales orders / B2B", { reportGroup: "REVENUE" }),
  A("4150", "REVENUE_GROOMING", "INCOME", "CREDIT", "إيرادات التجميل", "Grooming", { reportGroup: "REVENUE" }),
  A("4160", "REVENUE_RELOCATION", "INCOME", "CREDIT", "إيرادات نقل الحيوانات", "Pet relocation", { reportGroup: "REVENUE" }),
  A("4170", "REVENUE_DAMAGED", "INCOME", "CREDIT", "مبيعات البضاعة التالفة", "Damaged stock sales", { reportGroup: "REVENUE" }),
  A("4200", "SALES_RETURNS", "INCOME", "DEBIT", "المرتجعات والمبالغ المستردة", "Sales returns and refunds", { reportGroup: "RETURNS" }),
  A("4300", "SALES_DISCOUNTS", "INCOME", "DEBIT", "خصومات الكوبونات", "Coupon discounts", { reportGroup: "DISCOUNT" }),
  A("4900", "OTHER_INCOME", "INCOME", "CREDIT", "إيرادات أخرى", "Other income", { reportGroup: "OTHER" }),
  // fix-gl phase 2: bank interest, gain / loss on disposal of fixed assets, bank and card charges.
  A("4910", "INTEREST_INCOME", "INCOME", "CREDIT", "فوائد بنكية", "Bank interest", { reportGroup: "OTHER" }),
  A("4920", "ASSET_DISPOSAL", "INCOME", "CREDIT", "أرباح / خسائر بيع الأصول الثابتة", "Gain / loss on disposal of fixed assets", { reportGroup: "OTHER" }),

  G("5000", "EXPENSE", "DEBIT", "تكلفة المبيعات", "Cost of sales"),
  A("5100", "COGS", "EXPENSE", "DEBIT", "تكلفة البضاعة المباعة", "Cost of goods sold", { reportGroup: "COGS" }),
  A("5200", "FREIGHT_ON_SOLD", "EXPENSE", "DEBIT", "شحن على بضاعة مباعة", "Freight on goods already sold", { reportGroup: "FREIGHT_SOLD" }),
  A("5300", "COMPLIMENTARY", "EXPENSE", "DEBIT", "بضاعة مجانية (بالتكلفة)", "Complimentary goods (at cost)", { reportGroup: "COMPLIMENTARY" }),
  A("5400", "DAMAGED_WRITE_OFF", "EXPENSE", "DEBIT", "شطب بضاعة تالفة", "Damaged stock written off", { reportGroup: "COGS" }),
  A("5500", "STOCK_ADJUSTMENTS", "EXPENSE", "DEBIT", "فروقات الجرد (عجز / زيادة)", "Stock count adjustments (shrinkage)", { reportGroup: "OTHER" }),
  A("5600", "INVENTORY_VALUATION", "EXPENSE", "DEBIT", "فروقات تقييم المخزون", "Inventory valuation differences", { reportGroup: "OTHER" }),

  G("6000", "EXPENSE", "DEBIT", "المصروفات التشغيلية", "Operating expenses"),
  A("6100", "EXP_RENT", "EXPENSE", "DEBIT", "الإيجار", "Rent", { reportGroup: "OPEX", expenseCategory: "RENT" }),
  A("6200", "EXP_PAYROLL", "EXPENSE", "DEBIT", "الرواتب", "Payroll", { reportGroup: "OPEX", expenseCategory: "PAYROLL" }),
  A("6300", "EXP_ELECTRICITY", "EXPENSE", "DEBIT", "الكهرباء", "Electricity", { reportGroup: "OPEX", expenseCategory: "ELECTRICITY" }),
  A("6400", "EXP_INTERNET", "EXPENSE", "DEBIT", "الإنترنت والاتصالات", "Internet and telecom", { reportGroup: "OPEX", expenseCategory: "INTERNET" }),
  A("6900", "EXP_OTHER", "EXPENSE", "DEBIT", "مصروفات أخرى", "Other expenses", { reportGroup: "OPEX", expenseCategory: "OTHER" }),
  A("6950", "DEPRECIATION", "EXPENSE", "DEBIT", "مصروف الإهلاك", "Depreciation", { reportGroup: "OTHER" }),
  A("6960", "CASH_OVER_SHORT", "EXPENSE", "DEBIT", "عجز / زيادة الصندوق", "Cash over / short", { reportGroup: "OTHER" }),
  A("6970", "ROUNDING", "EXPENSE", "DEBIT", "فروقات التقريب", "Rounding differences", { reportGroup: "OTHER" }),
  A("6980", "CUSTOMER_ADJUSTMENTS", "EXPENSE", "DEBIT", "تسويات أرصدة العملاء", "Customer balance adjustments", { reportGroup: "OTHER" }),
  A("6990", "BANK_CHARGES", "EXPENSE", "DEBIT", "رسوم البنك والبطاقات", "Bank and card charges", { reportGroup: "OTHER" }),
];

/** Parent of a default account: the nearest group whose code is a prefix pattern (1110 → 1100 → 1000). */
function parentCode(code) {
  const n = Number(code);
  for (const step of [100, 1000]) {
    const p = String(Math.floor(n / step) * step);
    if (p !== code && DEFAULT_CHART.some((a) => a.code === p && a.isGroup)) return p;
  }
  return null;
}

export const ACCOUNT_TYPES = ["ASSET", "LIABILITY", "EQUITY", "INCOME", "EXPENSE"];
export const NORMAL_FOR_TYPE = { ASSET: "DEBIT", EXPENSE: "DEBIT", LIABILITY: "CREDIT", EQUITY: "CREDIT", INCOME: "CREDIT" };
export const REPORT_GROUPS = ["REVENUE", "DISCOUNT", "RETURNS", "COGS", "COMPLIMENTARY", "FREIGHT_SOLD", "OPEX", "OTHER"];
export const SYSTEM_KEYS = DEFAULT_CHART.filter((a) => a.systemKey).map((a) => a.systemKey);

const seeded = new Map(); // orgId -> Promise (per process)

/**
 * Creates the missing default accounts of an organisation. Accounts are created one by one with
 * `create` (so the demo loader records them) and a unique-violation is ignored (another instance).
 */
export async function ensureChart(db, orgId) {
  const existing = await db.account.findMany({ where: { organizationId: orgId }, select: { id: true, code: true, systemKey: true } });
  const byCode = new Map(existing.map((a) => [a.code, a]));
  const byKey = new Map(existing.filter((a) => a.systemKey).map((a) => [a.systemKey, a]));
  let created = 0;
  for (const acc of DEFAULT_CHART) {
    if ((acc.systemKey && byKey.has(acc.systemKey)) || byCode.has(acc.code)) continue;
    const pc = parentCode(acc.code);
    const parent = pc ? byCode.get(pc) : null;
    try {
      const row = await db.account.create({
        data: {
          organizationId: orgId,
          code: acc.code,
          name: acc.name,
          nameEn: acc.nameEn,
          type: acc.type,
          normalBalance: acc.normalBalance,
          isGroup: Boolean(acc.isGroup),
          isControl: Boolean(acc.isControl),
          systemKey: acc.systemKey || null,
          reportGroup: acc.reportGroup || null,
          expenseCategory: acc.expenseCategory || null,
          description: acc.description || null,
          parentId: parent?.id || null,
        },
        select: { id: true, code: true, systemKey: true },
      });
      byCode.set(row.code, row);
      if (row.systemKey) byKey.set(row.systemKey, row);
      created += 1;
    } catch (e) {
      if (e?.code !== "P2002") throw e;
    }
  }
  return created;
}

/** Map systemKey -> account (id, code, type, …) for the organisation; seeds the chart first when keys are missing. */
export async function systemAccounts(db, orgId) {
  let rows = await db.account.findMany({ where: { organizationId: orgId, systemKey: { not: null } } });
  if (SYSTEM_KEYS.some((k) => !rows.some((r) => r.systemKey === k))) {
    if (!seeded.has(orgId)) seeded.set(orgId, ensureChart(db, orgId).finally(() => seeded.delete(orgId)));
    await seeded.get(orgId);
    rows = await db.account.findMany({ where: { organizationId: orgId, systemKey: { not: null } } });
  }
  return new Map(rows.map((r) => [r.systemKey, r]));
}

/** Expense account for an Expense category (by expenseCategory, else EXP_OTHER). */
export function expenseAccountKey(category) {
  const hit = DEFAULT_CHART.find((a) => a.expenseCategory === category);
  return hit ? hit.systemKey : "EXP_OTHER";
}
