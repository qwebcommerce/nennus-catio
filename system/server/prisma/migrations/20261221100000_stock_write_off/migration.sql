-- fix-wo: stock write-off (docs/testing/stock-write-off.md). A write-off is a StockAdjustment row
-- with direction REDUCE and source WRITE_OFF; older rows are the manual adjustments (ADJUSTMENT).
-- Additive only.

ALTER TABLE "StockAdjustment" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'ADJUSTMENT';
-- The client's request id: a double tap or a retry saves one write-off.
ALTER TABLE "StockAdjustment" ADD COLUMN IF NOT EXISTS "clientMutationId" TEXT;
-- Optional photo (BusinessFile, purpose WRITE_OFF_PHOTO).
ALTER TABLE "StockAdjustment" ADD COLUMN IF NOT EXISTS "photoFileId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "StockAdjustment_organizationId_clientMutationId_key" ON "StockAdjustment"("organizationId", "clientMutationId");
CREATE UNIQUE INDEX IF NOT EXISTS "StockAdjustment_photoFileId_key" ON "StockAdjustment"("photoFileId");
CREATE INDEX IF NOT EXISTS "StockAdjustment_organizationId_source_createdAt_idx" ON "StockAdjustment"("organizationId", "source", "createdAt");

DO $$ BEGIN
  ALTER TABLE "StockAdjustment" ADD CONSTRAINT "StockAdjustment_photoFileId_fkey" FOREIGN KEY ("photoFileId") REFERENCES "BusinessFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
