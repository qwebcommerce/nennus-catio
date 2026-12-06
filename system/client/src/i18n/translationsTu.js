/**
 * fix-tu: global toasts, clearer English / Arabic field labels, till payment fields
 * (docs/testing/toasts-labels-till-payment.md). Merged last in translations.js, so the relabelled
 * keys below replace the older wording.
 */
export const tuEntries = [
  // Toasts
  ["tu.toast.close", "إغلاق الرسالة", "Close message"],
  ["tu.toast.saved", "تم الحفظ.", "Saved."],
  ["tu.toast.updated", "تم حفظ التغييرات.", "Changes saved."],
  ["tu.toast.deleted", "تم الحذف.", "Deleted."],

  // Till
  ["tu.pos.saleDone", "تم البيع {{ref}} — {{total}} {{cur}}", "Sale {{ref}} done — {{total}} {{cur}}"],
  ["tu.pay.paidNow", "المبلغ المدفوع الآن", "Amount paid now"],
  ["tu.pay.payPart", "العميل يدفع جزءاً فقط", "Customer pays only part"],
  ["tu.pay.payFull", "دفع كامل", "Pay in full"],
  ["tu.pay.leaveDue", "اترك {{amount}} {{cur}} مستحقاً على حساب {{name}}", "Leave {{cur}} {{amount}} as due on {{name}}'s account"],
  ["tu.pay.short", "ناقص {{amount}} {{cur}}.", "{{cur}} {{amount}} short."],
  ["tu.pay.needCustomer", "اختر العميل لترك الباقي مستحقاً عليه، أو استلم المبلغ كاملاً.", "Choose the customer to leave the rest as due, or take the full amount."],
  ["tu.pay.notApproved", "{{name}} غير معتمد للبيع بالآجل — استلم المبلغ كاملاً.", "{{name}} is not approved to buy on credit — take the full amount."],
  ["tu.pay.overLimit", "يتجاوز حد الائتمان لـ {{name}} (المتاح {{room}} {{cur}}).", "This passes {{name}}'s credit limit ({{cur}} {{room}} left)."],
  ["tu.pay.tickLeaveDue", "المبلغ أقل من الإجمالي. اختر «اترك {{amount}} {{cur}} مستحقاً» أو استلم المبلغ كاملاً.", "The amount is less than the total. Tick “Leave {{cur}} {{amount}} as due” or take the full amount."],
  ["tu.pay.enterPaid", "أدخل المبلغ الذي دفعه العميل. لترك الفاتورة كلها على الحساب اختر «على الحساب».", "Enter the amount the customer paid. To put the whole bill on the account choose “On account”."],

  // Clear labels for English / Arabic field pairs
  ["products.nameEnField", "الاسم (بالإنجليزية)", "Name (English)"],
  ["products.nameArField", "الاسم (بالعربية)", "Name (Arabic)"],
  ["products.variantLabel", "اسم الصنف (بالعربية)", "Variant name (Arabic)"],
  ["products.variantLabelEn", "اسم الصنف (بالإنجليزية)", "Variant name (English)"],
  ["products.shortTitleEn", "العنوان القصير (بالإنجليزية)", "Short title (English)"],
  ["products.shortTitleAr", "العنوان القصير (بالعربية)", "Short title (Arabic)"],
  ["products.descriptionEn", "الوصف (بالإنجليزية)", "Description (English)"],
  ["products.descriptionAr", "الوصف (بالعربية)", "Description (Arabic)"],
  ["products.featuresEn", "المميزات (بالإنجليزية، سطر لكل ميزة)", "Features (English, one per line)"],
  ["products.featuresAr", "المميزات (بالعربية، سطر لكل ميزة)", "Features (Arabic, one per line)"],
  ["shop.included", "ماذا تشمل (بالعربية)", "What is included (Arabic)"],
  ["shop.includedEn", "ماذا تشمل (بالإنجليزية)", "What is included (English)"],
  ["branches.nameAr", "الاسم (بالعربية)", "Name (Arabic)"],
  ["branches.nameEn", "الاسم (بالإنجليزية)", "Name (English)"],
  ["gl.descriptionAr", "البيان (بالعربية)", "Description (Arabic)"],
  ["gl.descriptionEn", "البيان (بالإنجليزية)", "Description (English)"],
  ["gl.chart.nameAr", "الاسم (بالعربية)", "Name (Arabic)"],
  ["gl.chart.nameEn", "الاسم (بالإنجليزية)", "Name (English)"],
  ["gl2.assets.nameAr", "الاسم (بالعربية)", "Name (Arabic)"],
  ["gl2.assets.nameEn", "الاسم (بالإنجليزية)", "Name (English)"],
  ["cp.name", "اسم الحملة (بالعربية)", "Campaign name (Arabic)"],
  ["cp.nameEn", "اسم الحملة (بالإنجليزية)", "Campaign name (English)"],
  ["shop.hoursText", "ساعات العمل (بالعربية)", "Opening hours (Arabic)"],
  ["shop.hoursTextEn", "ساعات العمل (بالإنجليزية)", "Opening hours (English)"],
  ["pui.terms.en", "الشروط (بالإنجليزية)", "Terms (English)"],
  ["pui.terms.ar", "الشروط (بالعربية)", "Terms (Arabic)"],
];
