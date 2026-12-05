import * as XLSX from "xlsx";
import { riyals, toDirhams } from "./money.js";

export const PRODUCTS_SHEET = "Products";

/** Sample and import columns, in the same order as the product form. */
export const PRODUCT_IMPORT_COLUMNS = [
  { key: "imageUrl", header: "Image URL" },
  { key: "category", header: "Category" },
  { key: "subcategory", header: "Sub-category" },
  { key: "nameEn", header: "Name (English)" },
  { key: "name", header: "Name (Arabic)" },
  // fix-pp: purchase price vs selling price, separate columns (old "Price" / "Cost" still read).
  { key: "cost", header: "Purchase price" },
  { key: "price", header: "Selling price" },
  { key: "wholesalePrice", header: "Wholesale price" },
  { key: "shortTitleEn", header: "Short title (English)" },
  { key: "shortTitle", header: "Short title (Arabic)" },
  { key: "descriptionEn", header: "Description (English)" },
  { key: "description", header: "Description (Arabic)" },
  { key: "heightCm", header: "Height (cm)" },
  { key: "widthCm", header: "Width (cm)" },
  { key: "depthCm", header: "Depth (cm)" },
  { key: "featuresEn", header: "Features (English)" },
  { key: "features", header: "Features (Arabic)" },
  { key: "sku", header: "SKU" },
  { key: "barcode", header: "Barcode" },
  { key: "stockQty", header: "Stock" },
  { key: "minStock", header: "Stock threshold" },
  { key: "piecesPerCarton", header: "Pieces per carton" },
  // fix-inv: the "Sold by" unit, by its English or Arabic name (empty = keep / Piece for new products).
  { key: "saleUnit", header: "Sold by" },
];

const HEADER_ALIASES = {
  "image url": "imageUrl",
  imageurl: "imageUrl",
  image: "imageUrl",
  category: "category",
  "sub-category": "subcategory",
  subcategory: "subcategory",
  "name (english)": "nameEn",
  nameen: "nameEn",
  "english name": "nameEn",
  "name (arabic)": "name",
  name: "name",
  "arabic name": "name",
  price: "price",
  // fix-pp: purchase / selling / wholesale price columns (English and Arabic headers).
  "selling price": "price",
  "selling price (retail)": "price",
  "retail price": "price",
  "سعر البيع": "price",
  "السعر": "price",
  cost: "cost",
  "purchase price": "cost",
  "purchase price (cost)": "cost",
  "cost price": "cost",
  "سعر الشراء": "cost",
  "التكلفة": "cost",
  "wholesale price": "wholesalePrice",
  wholesaleprice: "wholesalePrice",
  "wholesale price (b2b)": "wholesalePrice",
  "سعر الجملة": "wholesalePrice",
  id: "id",
  "short title (english)": "shortTitleEn",
  shorttitleen: "shortTitleEn",
  "short title (arabic)": "shortTitle",
  shorttitle: "shortTitle",
  "description (english)": "descriptionEn",
  descriptionen: "descriptionEn",
  "description (arabic)": "description",
  description: "description",
  "height (cm)": "heightCm",
  heightcm: "heightCm",
  height: "heightCm",
  "width (cm)": "widthCm",
  widthcm: "widthCm",
  width: "widthCm",
  "depth (cm)": "depthCm",
  depthcm: "depthCm",
  depth: "depthCm",
  "features (english)": "featuresEn",
  featuresen: "featuresEn",
  "features (arabic)": "features",
  features: "features",
  sku: "sku",
  barcode: "barcode",
  stock: "stockQty",
  stockqty: "stockQty",
  "stock threshold": "minStock",
  minstock: "minStock",
  minstocklevel: "minStock",
  "pieces per carton": "piecesPerCarton",
  piecespercarton: "piecesPerCarton",
  "carton size": "piecesPerCarton",
  // fix-inv
  "sold by": "saleUnit",
  saleunit: "saleUnit",
  unit: "saleUnit",
  "يُباع": "saleUnit",
  "يباع": "saleUnit",
  "وحدة البيع": "saleUnit",
};

function canonicalizeImportRow(raw) {
  const out = {};
  for (const [key, value] of Object.entries(raw || {})) {
    const alias = HEADER_ALIASES[String(key).trim().toLowerCase()];
    out[alias || key] = value;
  }
  return out;
}

/** Blank template plus one example row. Products are saved as drafts after review. */
export function buildProductSampleExcelBuffer() {
  const headers = PRODUCT_IMPORT_COLUMNS.map((col) => col.header);
  const example = [
    "",
    "Villas",
    "Outdoor",
    "Garden villa",
    "فيلا الحديقة",
    1650,
    2499,
    2200,
    "Outdoor cat villa",
    "فيلا قطط خارجية",
    "A weatherproof villa with a shaded lounge.",
    "فيلا مقاومة للطقس مع جلسة مظللة.",
    120,
    80,
    80,
    "Weatherproof\nEasy to clean",
    "مقاومة للطقس\nسهلة التنظيف",
    "",
    "",
    4,
    2,
    "",
    "Piece",
  ];
  const ws = XLSX.utils.aoa_to_sheet([headers, example]);
  ws["!cols"] = headers.map((header) => ({ wch: Math.max(18, header.length + 2) }));
  const notes = XLSX.utils.aoa_to_sheet([
    ["Column", "How to fill it"],
    ["Image URL", "Optional. Leave blank and add the photo when you edit the draft."],
    ["Category", "Must match a category name already in the catalog."],
    ["Sub-category", "Optional. Must belong to the category when used."],
    ["Name (English)", "Required."],
    ["Name (Arabic)", "Required."],
    ["Purchase price", "Optional. What you pay the supplier per piece (per kg for weight goods), for example 1650. Used for profit and margins. Leave blank to keep the current purchase price."],
    ["Selling price", "Required. The retail price per piece (per kg for weight goods), for example 2499. An old \"Price\" column is read the same way."],
    ["Wholesale price", "Optional. The B2B (wholesale) list price, for example 2200. Leave blank to keep it as it is."],
    ["Short title (English)", "Optional."],
    ["Short title (Arabic)", "Optional."],
    ["Description (English)", "Optional."],
    ["Description (Arabic)", "Optional."],
    ["Height (cm)", "Optional number."],
    ["Width (cm)", "Optional number."],
    ["Depth (cm)", "Optional number."],
    ["Features (English)", "Optional. One feature per line inside the cell."],
    ["Features (Arabic)", "Optional. One feature per line inside the cell."],
    ["SKU", "Optional. Use a SKU code from the catalog."],
    ["Barcode", "Optional. Leave blank to generate one later in the product form."],
    ["Stock", "Opening stock of a NEW product at the branch selected when you import. Ignored for products that already exist: their stock changes only through purchases, transfers, damaged stock, sales and returns."],
    ["Stock threshold", "Low-stock alert level for that branch."],
    ["Pieces per carton", "Optional. A whole number of 2 or more; lets staff transfer by the carton."],
    ["Sold by", "Optional. The name of a sale unit, in English or Arabic (for example Piece or Weight (kg)). Leave blank to keep the product's unit."],
    ["", "Delete the example row before you import. Imported products are saved as drafts."],
  ]);
  notes["!cols"] = [{ wch: 28 }, { wch: 78 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, PRODUCTS_SHEET);
  XLSX.utils.book_append_sheet(wb, notes, "Instructions");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

function categoryName(p) {
  return p.productCategory?.name || p.category || "";
}

function subcategoryName(p) {
  return p.productSubcategory?.name || "";
}

/**
 * Export columns aligned with current product + catalog model.
 */
export function buildProductsExcelBuffer(products, inventoryByProductId, { withCosts = false } = {}) {
  // fix-pp: readable headers that the import reads back; purchase price and margin only for staff
  // who may see costs (Costs → view).
  const rows = products.map((p) => {
    const inv = inventoryByProductId?.get(p.id);
    const price = Number(p.price);
    const cost = p.cost != null ? Number(p.cost) : null;
    const row = {
      ID: p.id,
      "Name (English)": p.nameEn ?? "",
      "Name (Arabic)": p.name ?? "",
      SKU: p.sku ?? "",
      Barcode: p.barcode ?? "",
      Category: categoryName(p),
      "Sub-category": subcategoryName(p),
    };
    if (withCosts) row["Purchase price"] = cost != null ? riyals(cost) : "";
    row["Selling price"] = riyals(price);
    row["Wholesale price"] = p.wholesalePrice != null ? riyals(p.wholesalePrice) : "";
    if (withCosts) row["Margin %"] = cost != null && price > 0 ? Math.round(((price - cost) * 1000) / price) / 10 : "";
    Object.assign(row, {
      "Image URL": p.imageUrl ?? "",
      Active: p.isActive ? "yes" : "no",
      Stock: inv ? inv.quantity : "",
      "Stock threshold": inv ? inv.minStockLevel : "",
      "Pieces per carton": p.piecesPerCarton ?? "",
      // fix-inv: the unit's English name (the import reads English or Arabic names back).
      "Sold by": p.saleUnit ? p.saleUnit.nameEn || p.saleUnit.name : p.sellBy === "WEIGHT" ? "Weight (kg)" : "Piece",
      "Description (Arabic)": p.description ?? "",
    });
    return row;
  });
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, PRODUCTS_SHEET);
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

export function readFirstSheetRows(buffer) {
  const wb = XLSX.read(buffer, { type: "buffer" });
  const name = wb.SheetNames[0];
  if (!name) throw new Error("الملف لا يحتوي ورقة عمل");
  return XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: "", raw: false });
}

export function parseYesNo(v) {
  const s = String(v ?? "")
    .trim()
    .toLowerCase();
  if (s === "" || s === "yes" || s === "true" || s === "1" || s === "y" || s === "نعم") return true;
  if (s === "no" || s === "false" || s === "0" || s === "n" || s === "لا") return false;
  return true;
}

export function parsePetType(v) {
  const s = String(v ?? "")
    .trim()
    .toUpperCase();
  if (s === "CAT" || s === "DOG" || s === "OTHER") return s;
  return "OTHER";
}

export function parseNumber(v) {
  if (v === "" || v == null) return null;
  const n = Number(String(v).replace(/,/g, ".").replace(/\s/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** A sheet money cell (riyals, at most 2 decimals) → whole dirhams; null when empty or invalid (NFR-03). */
export function parseMoneyCell(v) {
  if (v === "" || v == null) return null;
  return toDirhams(typeof v === "number" ? v : String(v).replace(/,/g, ".").replace(/\s/g, ""));
}

/**
 * Normalize sheet rows for import preview / confirm.
 * Skips blank name+nameEn rows. Preserves Excel field names used by the importer.
 */
function cellText(value) {
  return value == null ? "" : String(value).trim();
}

export function normalizeImportPreviewRows(rawRows) {
  const out = [];
  for (let i = 0; i < rawRows.length; i++) {
    const r = canonicalizeImportRow(rawRows[i] || {});
    const name = cellText(r.name);
    const nameEn = cellText(r.nameEn);
    if (!name && !nameEn && !cellText(r.category) && !cellText(r.sku)) continue;
    const priceNum = parseMoneyCell(r.price);
    const rowNum = i + 2;
    out.push({
      key: `excel-${rowNum}-${out.length}`,
      rowNum,
      id: cellText(r.id),
      name,
      nameEn,
      sku: cellText(r.sku),
      barcode: cellText(r.barcode),
      category: cellText(r.category),
      subcategory: cellText(r.subcategory),
      price: r.price ?? "",
      // fix-pp: purchase price and wholesale price (empty = keep as it is).
      cost: r.cost ?? "",
      wholesalePrice: r.wholesalePrice ?? "",
      imageUrl: cellText(r.imageUrl),
      stockQty: r.stockQty ?? "",
      minStock: r.minStock ?? "",
      piecesPerCarton: r.piecesPerCarton ?? "",
      saleUnit: cellText(r.saleUnit),
      shortTitle: cellText(r.shortTitle),
      shortTitleEn: cellText(r.shortTitleEn),
      description: cellText(r.description),
      descriptionEn: cellText(r.descriptionEn),
      heightCm: r.heightCm ?? "",
      widthCm: r.widthCm ?? "",
      depthCm: r.depthCm ?? "",
      features: cellText(r.features),
      featuresEn: cellText(r.featuresEn),
      invalidName: !name || !nameEn,
      invalidPrice: priceNum === null || priceNum < 0,
      invalidCost: cellText(r.cost) !== "" && (parseMoneyCell(r.cost) === null || parseMoneyCell(r.cost) < 0),
      invalidWholesale: cellText(r.wholesalePrice) !== "" && (parseMoneyCell(r.wholesalePrice) === null || parseMoneyCell(r.wholesalePrice) < 0),
    });
  }
  return out;
}
