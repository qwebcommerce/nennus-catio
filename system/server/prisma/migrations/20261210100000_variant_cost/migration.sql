-- fix-pp (docs/testing/product-pricing.md): purchase price (cost) per variant, whole dirhams like
-- Product.cost (NFR-03). Used when a variant is sold from a location that has no average cost yet,
-- for opening stock and stock counts, and to fill empty unit costs. Additive only.
ALTER TABLE "ProductVariant" ADD COLUMN IF NOT EXISTS "cost" INTEGER;
