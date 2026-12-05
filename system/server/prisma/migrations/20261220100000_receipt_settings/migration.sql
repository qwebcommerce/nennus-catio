-- fix-rcp: receipt content set in Settings → "Receipt content" (docs/testing/receipt-settings.md).
-- Additive: one new table. No rows are created: an organisation without a row prints today's receipt
-- (the defaults in src/lib/receiptSettings.js), so nothing changes until the owner edits it.

CREATE TABLE IF NOT EXISTS "ReceiptSettings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "headerEn" TEXT,
    "headerAr" TEXT,
    "footerEn" TEXT,
    "footerAr" TEXT,
    "policyEn" TEXT,
    "policyAr" TEXT,
    "contactEn" TEXT,
    "contactAr" TEXT,
    "titles" JSONB,
    "showLogo" BOOLEAN NOT NULL DEFAULT true,
    "showCashier" BOOLEAN NOT NULL DEFAULT true,
    "showCustomer" BOOLEAN NOT NULL DEFAULT true,
    "showPayments" BOOLEAN NOT NULL DEFAULT true,
    "showSku" BOOLEAN NOT NULL DEFAULT false,
    "showDiscounts" BOOLEAN NOT NULL DEFAULT true,
    "showSavings" BOOLEAN NOT NULL DEFAULT false,
    "receiptCode" TEXT NOT NULL DEFAULT 'NONE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReceiptSettings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ReceiptSettings_organizationId_key" ON "ReceiptSettings"("organizationId");

DO $$ BEGIN
  ALTER TABLE "ReceiptSettings" ADD CONSTRAINT "ReceiptSettings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- NFR-13: any write that does not move the version itself still bumps it.
DROP TRIGGER IF EXISTS nc_version_receipt_settings ON "ReceiptSettings";
CREATE TRIGGER nc_version_receipt_settings BEFORE UPDATE ON "ReceiptSettings" FOR EACH ROW EXECUTE FUNCTION nc_bump_record_version();
