/**
 * fix-pos: touch-friendly product search on the till (results stay open under the Windows touch
 * keyboard) and held carts in a modal (docs/testing/pos-search-held-carts.md).
 */
export const posEntries = [
  // Product search results panel
  ["pos.search.results", "{{n}} نتيجة", "{{n}} results"],
  ["pos.search.close", "إغلاق نتائج البحث", "Close search results"],
  ["pos.search.hideKeyboard", "إخفاء لوحة المفاتيح", "Hide keyboard"],
  ["pos.search.label", "البحث عن منتج", "Product search"],

  // Held carts modal
  ["pos.held.open", "السلال المعلّقة ({{n}})", "Held carts ({{n}})"],
  ["pos.held.title", "السلال المعلّقة", "Held carts"],
  ["pos.held.hint", "استرجع سلة لإكمال البيع، أو احذف ما لم يعد مطلوباً.", "Resume a cart to finish the sale, or delete one that is no longer needed."],
  ["pos.held.resume", "استرجاع", "Resume"],
  ["pos.held.delete", "حذف", "Delete"],
  ["pos.held.customer", "العميل", "Customer"],
  ["pos.held.walkIn", "عميل نقدي", "Walk-in"],
  ["pos.held.items", "الأصناف", "Items"],
  ["pos.held.itemsValue", "{{n}} أصناف", "{{n}} items"],
  ["pos.held.itemsOne", "صنف واحد", "1 item"],
  ["pos.held.total", "الإجمالي", "Total"],
  ["pos.held.heldAt", "عُلّقت", "Held"],
  ["pos.held.heldBy", "بواسطة {{name}}", "by {{name}}"],
  ["pos.held.untitled", "سلة #{{id}}", "Cart #{{id}}"],
  ["pos.held.confirmDelete", "حذف هذه السلة المعلّقة؟ لا يمكن التراجع.", "Delete this held cart? This cannot be undone."],
  ["pos.held.confirmDeleteYes", "نعم، احذف", "Yes, delete"],
  ["pos.held.keep", "إبقاء", "Keep"],
  ["pos.held.confirmReplace", "السلة الحالية ليست فارغة ({{n}} سطر). الاسترجاع يستبدلها بهذه السلة المعلّقة.", "The current cart is not empty ({{n}} lines). Resuming replaces it with this held cart."],
  ["pos.held.confirmReplaceYes", "استبدال السلة", "Replace cart"],
  ["pos.held.deleted", "تم حذف السلة المعلّقة", "Held cart deleted"],
  ["pos.held.holdTitle", "تعليق السلة الحالية", "Hold the current cart"],
];
