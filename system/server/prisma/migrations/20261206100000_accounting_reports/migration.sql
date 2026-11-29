-- fix-gl phase 2 (docs/testing/accounting-reports.md): bank / cash reconciliation, statement lines and
-- matches, fixed asset register and monthly depreciation. Additive only.
CREATE SEQUENCE IF NOT EXISTS nc_bank_rec_ref_seq;
CREATE SEQUENCE IF NOT EXISTS nc_fixed_asset_ref_seq;

-- CreateTable
CREATE TABLE "BankReconciliation" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "organizationId" TEXT NOT NULL,
    "number" TEXT DEFAULT nc_ref('REC-'::text, 'nc_bank_rec_ref_seq'::regclass),
    "kind" TEXT NOT NULL DEFAULT 'BANK',
    "accountId" TEXT NOT NULL,
    "branchId" TEXT,
    "statementDate" TIMESTAMP(3) NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "openingBalance" INTEGER NOT NULL DEFAULT 0,
    "closingBalance" INTEGER NOT NULL DEFAULT 0,
    "ledgerBalance" INTEGER,
    "difference" INTEGER,
    "snapshot" JSONB,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "journalEntryId" TEXT,
    "note" TEXT,
    "createdByUserId" TEXT,
    "finalisedByUserId" TEXT,
    "finalisedAt" TIMESTAMP(3),
    "reopenedAt" TIMESTAMP(3),
    "reopenedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankReconciliation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankStatementLine" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "organizationId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "branchId" TEXT,
    "lineDate" TIMESTAMP(3) NOT NULL,
    "description" TEXT NOT NULL,
    "reference" TEXT,
    "amount" INTEGER NOT NULL,
    "balance" INTEGER,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "importBatch" TEXT,
    "matchId" TEXT,
    "reconciliationId" TEXT,
    "journalEntryId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankStatementLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankMatch" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "branchId" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'MANUAL',
    "reconciliationId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BankMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankMatchLedger" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "journalLineId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,

    CONSTRAINT "BankMatchLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FixedAsset" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "organizationId" TEXT NOT NULL,
    "number" TEXT DEFAULT nc_ref('FA-'::text, 'nc_fixed_asset_ref_seq'::regclass),
    "name" TEXT NOT NULL,
    "nameEn" TEXT,
    "category" TEXT NOT NULL DEFAULT 'EQUIPMENT',
    "branchId" TEXT,
    "cost" INTEGER NOT NULL,
    "salvage" INTEGER NOT NULL DEFAULT 0,
    "acquisitionDate" TIMESTAMP(3) NOT NULL,
    "usefulLifeMonths" INTEGER NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'STRAIGHT_LINE',
    "startMonth" TEXT NOT NULL,
    "openingAccumulated" INTEGER NOT NULL DEFAULT 0,
    "assetAccountId" TEXT NOT NULL,
    "accumAccountId" TEXT NOT NULL,
    "expenseAccountId" TEXT NOT NULL,
    "fundingAccountId" TEXT NOT NULL,
    "supplierId" TEXT,
    "acquisitionJournalId" TEXT,
    "disposalDate" TIMESTAMP(3),
    "disposalProceeds" INTEGER,
    "disposalAccountId" TEXT,
    "disposalJournalId" TEXT,
    "note" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FixedAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FixedAssetDepreciation" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "amount" INTEGER NOT NULL,
    "postingDate" TIMESTAMP(3) NOT NULL,
    "runByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixedAssetDepreciation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BankReconciliation_number_key" ON "BankReconciliation"("number");

-- CreateIndex
CREATE INDEX "BankReconciliation_organizationId_accountId_statementDate_idx" ON "BankReconciliation"("organizationId", "accountId", "statementDate");

-- CreateIndex
CREATE INDEX "BankStatementLine_organizationId_accountId_lineDate_idx" ON "BankStatementLine"("organizationId", "accountId", "lineDate");

-- CreateIndex
CREATE INDEX "BankStatementLine_matchId_idx" ON "BankStatementLine"("matchId");

-- CreateIndex
CREATE INDEX "BankMatch_organizationId_accountId_idx" ON "BankMatch"("organizationId", "accountId");

-- CreateIndex
CREATE UNIQUE INDEX "BankMatchLedger_journalLineId_key" ON "BankMatchLedger"("journalLineId");

-- CreateIndex
CREATE INDEX "BankMatchLedger_matchId_idx" ON "BankMatchLedger"("matchId");

-- CreateIndex
CREATE UNIQUE INDEX "FixedAsset_number_key" ON "FixedAsset"("number");

-- CreateIndex
CREATE INDEX "FixedAsset_organizationId_idx" ON "FixedAsset"("organizationId");

-- CreateIndex
CREATE INDEX "FixedAssetDepreciation_organizationId_year_month_idx" ON "FixedAssetDepreciation"("organizationId", "year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "FixedAssetDepreciation_assetId_year_month_key" ON "FixedAssetDepreciation"("assetId", "year", "month");

-- AddForeignKey
ALTER TABLE "BankStatementLine" ADD CONSTRAINT "BankStatementLine_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "BankMatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankStatementLine" ADD CONSTRAINT "BankStatementLine_reconciliationId_fkey" FOREIGN KEY ("reconciliationId") REFERENCES "BankReconciliation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankMatch" ADD CONSTRAINT "BankMatch_reconciliationId_fkey" FOREIGN KEY ("reconciliationId") REFERENCES "BankReconciliation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankMatchLedger" ADD CONSTRAINT "BankMatchLedger_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "BankMatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "FixedAssetDepreciation" ADD CONSTRAINT "FixedAssetDepreciation_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- NFR-13 record versions
DROP TRIGGER IF EXISTS nc_version_bankreconciliation ON "BankReconciliation";
CREATE TRIGGER nc_version_bankreconciliation BEFORE UPDATE ON "BankReconciliation" FOR EACH ROW EXECUTE FUNCTION nc_bump_record_version();
DROP TRIGGER IF EXISTS nc_version_bankstatementline ON "BankStatementLine";
CREATE TRIGGER nc_version_bankstatementline BEFORE UPDATE ON "BankStatementLine" FOR EACH ROW EXECUTE FUNCTION nc_bump_record_version();
DROP TRIGGER IF EXISTS nc_version_fixedasset ON "FixedAsset";
CREATE TRIGGER nc_version_fixedasset BEFORE UPDATE ON "FixedAsset" FOR EACH ROW EXECUTE FUNCTION nc_bump_record_version();

-- A depreciation month is never changed or removed once recorded (its journal is posted); demo
-- removal uses the ledger bypass like the journals.
CREATE OR REPLACE FUNCTION nc_depreciation_immutable() RETURNS trigger AS $$
BEGIN
  IF current_setting('nc.ledger_bypass', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION 'LEDGER_IMMUTABLE: a depreciation month cannot be changed or deleted' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS nc_depreciation_immutable ON "FixedAssetDepreciation";
CREATE TRIGGER nc_depreciation_immutable BEFORE UPDATE OR DELETE ON "FixedAssetDepreciation" FOR EACH ROW EXECUTE FUNCTION nc_depreciation_immutable();
