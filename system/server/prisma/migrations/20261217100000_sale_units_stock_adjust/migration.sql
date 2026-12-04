-- fix-inv: "Sold by" units per organisation, and stock adjustments (Add / Reduce with a reason).
-- Additive only. Product.sellBy stays the stock behaviour (PIECE = whole numbers, WEIGHT = grams /
-- price per kg); each unit has a kind and a product's sellBy always follows its unit's kind.

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "StockAdjustDirection" AS ENUM ('ADD', 'REDUCE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "saleUnitId" TEXT;

-- CreateTable
CREATE TABLE "SaleUnit" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "kind" "SellBy" NOT NULL DEFAULT 'PIECE',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SaleUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockAdjustment" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "direction" "StockAdjustDirection" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "before" INTEGER NOT NULL,
    "after" INTEGER NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "note" TEXT,
    "unitCost" INTEGER,
    "value" INTEGER,
    "stockMovementId" TEXT,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SaleUnit_organizationId_sortOrder_idx" ON "SaleUnit"("organizationId", "sortOrder");
CREATE UNIQUE INDEX "StockAdjustment_stockMovementId_key" ON "StockAdjustment"("stockMovementId");
CREATE INDEX "StockAdjustment_organizationId_branchId_createdAt_idx" ON "StockAdjustment"("organizationId", "branchId", "createdAt");
CREATE INDEX "StockAdjustment_productId_idx" ON "StockAdjustment"("productId");

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_saleUnitId_fkey" FOREIGN KEY ("saleUnitId") REFERENCES "SaleUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SaleUnit" ADD CONSTRAINT "SaleUnit_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockAdjustment" ADD CONSTRAINT "StockAdjustment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockAdjustment" ADD CONSTRAINT "StockAdjustment_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockAdjustment" ADD CONSTRAINT "StockAdjustment_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockAdjustment" ADD CONSTRAINT "StockAdjustment_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockAdjustment" ADD CONSTRAINT "StockAdjustment_stockMovementId_fkey" FOREIGN KEY ("stockMovementId") REFERENCES "StockMovement"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "StockAdjustment" ADD CONSTRAINT "StockAdjustment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- NFR-13: a write that does not move the version itself still bumps it.
DROP TRIGGER IF EXISTS nc_version_sale_unit ON "SaleUnit";
CREATE TRIGGER nc_version_sale_unit BEFORE UPDATE ON "SaleUnit" FOR EACH ROW EXECUTE FUNCTION nc_bump_record_version();

-- The two units every organisation had ("Piece" and "Weight"), so existing products keep working.
INSERT INTO "SaleUnit" ("id", "organizationId", "name", "nameEn", "kind", "isActive", "sortOrder", "updatedAt")
SELECT 'su' || substr(md5(o.id || ':PIECE'), 1, 23), o.id, 'بالقطعة', 'Piece', 'PIECE', true, 1, CURRENT_TIMESTAMP
FROM "Organization" o
ON CONFLICT ("id") DO NOTHING;
INSERT INTO "SaleUnit" ("id", "organizationId", "name", "nameEn", "kind", "isActive", "sortOrder", "updatedAt")
SELECT 'su' || substr(md5(o.id || ':WEIGHT'), 1, 23), o.id, 'بالوزن (كغ)', 'Weight (kg)', 'WEIGHT', true, 2, CURRENT_TIMESTAMP
FROM "Organization" o
ON CONFLICT ("id") DO NOTHING;

-- Existing products point at the unit of their current kind. The column is new, so this changes no
-- data a form holds; the version trigger is skipped for this one backfill so open forms stay valid.
ALTER TABLE "Product" DISABLE TRIGGER USER;
UPDATE "Product" p
SET "saleUnitId" = 'su' || substr(md5(p."organizationId" || ':' || p."sellBy"::text), 1, 23)
WHERE p."saleUnitId" IS NULL;
ALTER TABLE "Product" ENABLE TRIGGER USER;
