-- fix-gl: accounting core (docs/testing/accounting-core.md). Additive only: the unused Account /
-- JournalEntry / JournalLine tables get the chart, posting and approval columns; new tables for
-- periods, the posting audit log and failed automatic posts. Triggers: 20261205100100_accounting_rules.

CREATE SEQUENCE IF NOT EXISTS nc_journal_ref_seq;

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "description" TEXT,
ADD COLUMN     "expenseCategory" TEXT,
ADD COLUMN     "isControl" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "isGroup" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "nameEn" TEXT,
ADD COLUMN     "normalBalance" TEXT NOT NULL DEFAULT 'DEBIT',
ADD COLUMN     "parentId" TEXT,
ADD COLUMN     "reportGroup" TEXT,
ADD COLUMN     "systemKey" TEXT,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "BusinessFile" ADD COLUMN     "journalEntryId" TEXT;

-- AlterTable
ALTER TABLE "JournalEntry" ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "approvedByUserId" TEXT,
ADD COLUMN     "createdByUserId" TEXT,
ADD COLUMN     "descriptionEn" TEXT,
ADD COLUMN     "event" TEXT,
ADD COLUMN     "eventDate" TIMESTAMP(3),
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'AUTO',
ADD COLUMN     "number" TEXT DEFAULT nc_ref('JE-'::text, 'nc_journal_ref_seq'::regclass),
ADD COLUMN     "periodId" TEXT,
ADD COLUMN     "postedAt" TIMESTAMP(3),
ADD COLUMN     "postedTxid" BIGINT,
ADD COLUMN     "rejectReason" TEXT,
ADD COLUMN     "rejectedAt" TIMESTAMP(3),
ADD COLUMN     "rejectedByUserId" TEXT,
ADD COLUMN     "reversalOfId" TEXT,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'POSTED',
ADD COLUMN     "submittedAt" TIMESTAMP(3),
ADD COLUMN     "submittedByUserId" TEXT,
ADD COLUMN     "totalCredit" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "totalDebit" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "JournalLine" ADD COLUMN     "branchId" TEXT,
ADD COLUMN     "channel" TEXT,
ADD COLUMN     "customerId" TEXT,
ADD COLUMN     "documentRef" TEXT,
ADD COLUMN     "lineNo" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "memo" TEXT,
ADD COLUMN     "supplierId" TEXT;

-- CreateTable
CREATE TABLE "AccountingPeriod" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "organizationId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "closedAt" TIMESTAMP(3),
    "closedByUserId" TEXT,
    "reopenedAt" TIMESTAMP(3),
    "reopenedByUserId" TEXT,
    "lockedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountingPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostingAudit" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "journalEntryId" TEXT NOT NULL,
    "number" TEXT,
    "kind" TEXT NOT NULL,
    "sourceType" TEXT,
    "sourceId" TEXT,
    "event" TEXT,
    "entryDate" TIMESTAMP(3) NOT NULL,
    "eventDate" TIMESTAMP(3),
    "periodId" TEXT,
    "totalDebit" INTEGER NOT NULL,
    "totalCredit" INTEGER NOT NULL,
    "lineCount" INTEGER NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostingAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerPostError" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "error" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "lastAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerPostError_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AccountingPeriod_organizationId_status_idx" ON "AccountingPeriod"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AccountingPeriod_organizationId_year_month_key" ON "AccountingPeriod"("organizationId", "year", "month");

-- CreateIndex
CREATE INDEX "PostingAudit_organizationId_createdAt_idx" ON "PostingAudit"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "PostingAudit_journalEntryId_idx" ON "PostingAudit"("journalEntryId");

-- CreateIndex
CREATE INDEX "LedgerPostError_organizationId_resolvedAt_idx" ON "LedgerPostError"("organizationId", "resolvedAt");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerPostError_organizationId_sourceType_sourceId_event_key" ON "LedgerPostError"("organizationId", "sourceType", "sourceId", "event");

-- CreateIndex
CREATE INDEX "Account_parentId_idx" ON "Account"("parentId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_organizationId_systemKey_key" ON "Account"("organizationId", "systemKey");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_number_key" ON "JournalEntry"("number");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_reversalOfId_key" ON "JournalEntry"("reversalOfId");

-- CreateIndex
CREATE INDEX "JournalEntry_organizationId_status_idx" ON "JournalEntry"("organizationId", "status");

-- CreateIndex
CREATE INDEX "JournalEntry_periodId_idx" ON "JournalEntry"("periodId");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_organizationId_sourceType_sourceId_event_key" ON "JournalEntry"("organizationId", "sourceType", "sourceId", "event");

-- CreateIndex
CREATE INDEX "JournalLine_organizationId_customerId_idx" ON "JournalLine"("organizationId", "customerId");

-- CreateIndex
CREATE INDEX "JournalLine_organizationId_supplierId_idx" ON "JournalLine"("organizationId", "supplierId");

-- CreateIndex
CREATE INDEX "JournalLine_organizationId_branchId_idx" ON "JournalLine"("organizationId", "branchId");

-- CreateIndex
CREATE INDEX "JournalLine_documentRef_idx" ON "JournalLine"("documentRef");

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Account"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "AccountingPeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "JournalEntry"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountingPeriod" ADD CONSTRAINT "AccountingPeriod_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostingAudit" ADD CONSTRAINT "PostingAudit_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BusinessFile" ADD CONSTRAINT "BusinessFile_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
