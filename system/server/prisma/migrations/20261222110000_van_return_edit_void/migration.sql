-- fix-rx: van returns can be edited (with a reason) and deleted (voided with a reason, kept as
-- "Deleted" in the history). docs/testing/receipts-inputs-van-returns.md. Additive only.

-- A deleted (voided) return: stock, money and the accounts reversed, the record kept.
ALTER TYPE "VanReturnStatus" ADD VALUE IF NOT EXISTS 'VOIDED';
-- Damaged stock of a deleted return, or of a line changed to "good" / removed after receipt.
ALTER TYPE "DamagedStockStatus" ADD VALUE IF NOT EXISTS 'VOIDED';

ALTER TABLE "VanReturn" ADD COLUMN IF NOT EXISTS "voidedAt" TIMESTAMP(3);
ALTER TABLE "VanReturn" ADD COLUMN IF NOT EXISTS "voidedByUserId" TEXT;
ALTER TABLE "VanReturn" ADD COLUMN IF NOT EXISTS "voidReason" TEXT;
-- Received before it was deleted (the status becomes VOIDED; this keeps where it had got to).
ALTER TABLE "VanReturn" ADD COLUMN IF NOT EXISTS "voidedFromStatus" TEXT;
-- Accounting revision: 0 = journals posted per event (RECEIVE / PAY); n > 0 = an edit changed
-- posted figures, so the journals are reversed and the return is posted again (event REV:n).
ALTER TABLE "VanReturn" ADD COLUMN IF NOT EXISTS "glRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "VanReturn" ADD COLUMN IF NOT EXISTS "editedAt" TIMESTAMP(3);
ALTER TABLE "VanReturn" ADD COLUMN IF NOT EXISTS "editCount" INTEGER NOT NULL DEFAULT 0;

DO $$ BEGIN
  ALTER TABLE "VanReturn" ADD CONSTRAINT "VanReturn_voidedByUserId_fkey" FOREIGN KEY ("voidedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
CREATE INDEX IF NOT EXISTS "VanReturn_voidedAt_idx" ON "VanReturn"("voidedAt");
