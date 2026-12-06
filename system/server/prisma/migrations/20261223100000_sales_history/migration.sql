-- fix-sh: sales history — edit and delete (void) of a posted till sale.
-- Sale: NFR-13 version (bumped by the shared trigger), edit revision (each edit re-posts the GL),
-- and the void record (who, when, why). Refund.kind tells a customer return from the money given
-- back when a sale is deleted. Indexes for the history list (returns per sale).

ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "editedAt" TIMESTAMP(3);
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "voidedAt" TIMESTAMP(3);
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "voidReason" TEXT;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "voidedByUserId" TEXT;

DROP TRIGGER IF EXISTS nc_version_sale ON "Sale";
CREATE TRIGGER nc_version_sale BEFORE UPDATE ON "Sale" FOR EACH ROW EXECUTE FUNCTION nc_bump_record_version();

ALTER TABLE "Refund" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'RETURN';

CREATE INDEX IF NOT EXISTS "Refund_saleId_idx" ON "Refund"("saleId");
CREATE INDEX IF NOT EXISTS "RefundItem_refundId_idx" ON "RefundItem"("refundId");
CREATE INDEX IF NOT EXISTS "Sale_voidedAt_idx" ON "Sale"("voidedAt");
