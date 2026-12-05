/**
 * fix-ops: toasts on setup / stock screens, the quick-supplier form, and "Stock report" (read-only,
 * it replaces "Stock count & adjustment"). docs/testing/stock-report-toasts.md
 * Merged after translationsInv.js in translations.js, so the renamed labels below win.
 */
export const opsEntries = [
  // Renamed screen: menu, title, permissions
  ["menu.item.count", "تقرير المخزون", "Stock report"],
  ["nav.count", "تقرير المخزون", "Stock report"],
  ["count.title", "تقرير المخزون", "Stock report"],
  ["permissions.key.stockCount", "تقرير المخزون", "Stock report"],
  ["permissions.keyHint.stockCount", "عرض الكميات في كل موقع وتصديرها وطباعتها (للعرض فقط، لا يغيّر المخزون)", "See, export and print the stock at each location (read-only: it never changes stock)"],
  ["perm.action.warehouses.edit", "التحويلات وتقرير المخزون وحدود المخزون المنخفض (لا تعديل يدوي للكميات)", "Transfers, stock report, low-stock levels (no manual stock changes)"],

  // Stock report
  ["ops.sr.intro", "للعرض فقط. تتغير الكميات بالمشتريات واستلام البضاعة والتحويلات والتالف والمبيعات والمرتجعات، ولا تُعدَّل يدوياً.", "Read-only. Quantities change through purchases and goods received, transfers, damaged stock, sales and returns; they are never changed by hand."],
  ["ops.sr.location", "الموقع", "Location"],
  ["ops.sr.allLocations", "كل المواقع", "All locations"],
  ["ops.sr.search", "بحث (اسم، SKU، باركود)", "Search (name, SKU, barcode)"],
  ["ops.sr.category", "الفئة", "Category"],
  ["ops.sr.allCategories", "كل الفئات", "All categories"],
  ["ops.sr.lowOnly", "المخزون المنخفض فقط", "Low stock only"],
  ["ops.sr.csv", "تصدير CSV", "Export CSV"],
  ["ops.sr.excel", "تصدير Excel", "Export Excel"],
  ["ops.sr.print", "طباعة", "Print"],
  ["ops.sr.exported", "تم تنزيل تقرير المخزون", "Stock report downloaded"],
  ["ops.sr.items", "{{n}} صنف", "{{n}} items"],
  ["ops.sr.lowCount", "{{n}} منخفض", "{{n}} low"],
  ["ops.sr.totalValue", "قيمة المخزون: {{v}} ر.ق", "Stock value: QAR {{v}}"],
  ["ops.sr.colProduct", "المنتج / الحجم", "Product / variant"],
  ["ops.sr.colCode", "SKU / الباركود", "SKU / barcode"],
  ["ops.sr.colOnHand", "المتوفر", "On hand"],
  ["ops.sr.colUnit", "الوحدة", "Unit"],
  ["ops.sr.colLowLevel", "حد المخزون المنخفض", "Low-stock level"],
  ["ops.sr.colLowAt", "منخفض في", "Low at"],
  ["ops.sr.colAvgCost", "متوسط التكلفة", "Average cost"],
  ["ops.sr.colValue", "قيمة المخزون", "Stock value"],
  ["ops.sr.colHistory", "الحركات", "Movements"],
  ["ops.sr.lowAtN", "{{n}} موقع", "{{n}} location(s)"],
  ["ops.sr.low", "منخفض", "Low"],
  ["ops.sr.history", "الحركات", "Movements"],
  ["ops.sr.hide", "إخفاء", "Hide"],
  ["ops.sr.empty", "لا توجد أصناف تطابق هذا الاختيار.", "No items match this choice."],
  ["ops.sr.noMoves", "لا توجد حركات بعد.", "No movements yet."],
  ["ops.sr.kg", "كغ", "kg"],
  ["ops.sr.pc", "قطعة", "pc"],
  ["ops.sr.reason.RECEIPT", "استلام / شراء", "Received / purchase"],
  ["ops.sr.reason.TRANSFER", "تحويل", "Transfer"],
  ["ops.sr.reason.SALE", "بيع", "Sale"],
  ["ops.sr.reason.RETURN", "مرتجع", "Return"],
  ["ops.sr.reason.ADJUSTMENT", "مخزون افتتاحي / تعديل سابق", "Opening stock / past adjustment"],
  ["ops.sr.reason.HOLD_COMMIT", "طلب موقع", "Website order"],
  ["ops.sr.reason.CANCEL", "إلغاء", "Cancelled"],

  // Product form: stock of an existing product is shown, not edited
  ["ops.prod.onHand", "المتوفر في هذا الموقع", "On hand at this location"],
  ["ops.prod.onHandHere", "المتوفر هنا", "On hand here"],
  ["ops.prod.openingStock", "المخزون الافتتاحي", "Opening stock"],
  ["ops.prod.stockHint", "لا يُعدَّل المخزون من هنا: يتغير بالمشتريات والتحويلات والتالف والمبيعات والمرتجعات. يمكنك تغيير حد المخزون المنخفض.", "Stock is not edited here: it changes through purchases, transfers, damaged stock, sales and returns. You can change the low-stock level."],
  ["ops.prod.importStockNote", "عمود «المخزون» هو المخزون الافتتاحي للمنتجات الجديدة فقط؛ لا يغيّر مخزون المنتجات الموجودة.", "The Stock column is the opening stock of NEW products only; it does not change the stock of products that already exist."],
  ["products.variantStockAfterSave", "بعد الحفظ يأتي المخزون من المشتريات أو التحويلات.", "After saving, stock comes from purchases or transfers."],
  ["products.stockPerVariant", "لهذا المنتج أصناف: المخزون وحد التنبيه لكل صنف أدناه.", "This product has variants: stock and the low-stock level are per variant below."],

  // Grooming setup (packages, grooming hours)
  ["ops.groom.packageAdded", "تمت إضافة الباقة «{{name}}»", "Package \"{{name}}\" added"],
  ["ops.groom.priceSaved", "تم حفظ سعر «{{name}}»", "Price of \"{{name}}\" saved"],
  ["ops.groom.packageOn", "تم تفعيل الباقة «{{name}}»", "Package \"{{name}}\" activated"],
  ["ops.groom.packageOff", "تم إيقاف الباقة «{{name}}»", "Package \"{{name}}\" deactivated"],
  ["ops.groom.hoursAdded", "تمت إضافة ساعات التجميل {{slot}}", "Grooming hours {{slot}} added"],
  ["ops.groom.hoursSaved", "تم حفظ ساعات التجميل", "Grooming hours saved"],
  ["ops.groom.hoursClosed", "تم إغلاق ساعات التجميل {{slot}}", "Grooming hours {{slot}} closed"],
  ["ops.groom.hoursReopened", "تمت إعادة فتح ساعات التجميل {{slot}}", "Grooming hours {{slot}} reopened"],

  // Pet types & delivery setup
  ["ops.setup.added", "تمت إضافة «{{name}}»", "\"{{name}}\" added"],
  ["ops.setup.saved", "تم حفظ «{{name}}»", "\"{{name}}\" saved"],
  ["ops.setup.activated", "تم تفعيل «{{name}}»", "\"{{name}}\" activated"],
  ["ops.setup.deactivated", "تم إيقاف «{{name}}»", "\"{{name}}\" deactivated"],

  // Damaged stock
  ["ops.damaged.sold", "تم تسجيل بيع {{name}}", "{{name}} sold"],
  ["ops.damaged.writtenOff", "تم شطب {{name}}", "{{name}} written off"],

  // Suppliers
  ["ops.sup.add", "إضافة مورد", "Add supplier"],
  ["ops.sup.requiredNote", "الحقول المعلّمة بـ * مطلوبة.", "Fields marked * are required."],
  ["ops.sup.nameRequired", "اكتب اسم المورد", "Enter the supplier's name"],
  ["ops.sup.termsInvalid", "مدة السداد من 0 إلى 365 يوماً", "Payment terms must be 0 to 365 days"],
  ["ops.sup.added", "تمت إضافة المورد «{{name}}»", "Supplier \"{{name}}\" added"],
  ["ops.sup.saved", "تم حفظ المورد «{{name}}»", "Supplier \"{{name}}\" saved"],
  ["ops.sup.activated", "تم تفعيل المورد «{{name}}»", "Supplier \"{{name}}\" activated"],
  ["ops.sup.deactivated", "تم إيقاف المورد «{{name}}»", "Supplier \"{{name}}\" deactivated"],
  ["ops.sup.deleted", "تم حذف المورد «{{name}}»", "Supplier \"{{name}}\" deleted"],
];
