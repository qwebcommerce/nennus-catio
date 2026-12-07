-- fix-ph: purchase history and purchase-order actions (docs/testing/purchase-history.md).
-- Returns to the supplier, deletions (void with a reason) and edits of received purchases are
-- PurchaseChange rows; the order keeps a void flag and each line its returned quantity. Additive only.

DO $$ BEGIN
  CREATE TYPE "PurchaseChangeKind" AS ENUM ('RETURN', 'VOID', 'EDIT');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "voidReason" TEXT;
ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "voidedAt" TIMESTAMP(3);
ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "voidedByUserId" TEXT;
ALTER TABLE "PurchaseOrderLine" ADD COLUMN IF NOT EXISTS "quantityReturned" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "SupplierBill" ADD COLUMN IF NOT EXISTS "purchaseChangeId" TEXT;

CREATE TABLE IF NOT EXISTS "PurchaseChange" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "kind" "PurchaseChangeKind" NOT NULL,
    "reason" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,
    "stockValue" INTEGER NOT NULL DEFAULT 0,
    "creditAmount" INTEGER NOT NULL DEFAULT 0,
    "creditApplied" INTEGER NOT NULL DEFAULT 0,
    "refundAmount" INTEGER NOT NULL DEFAULT 0,
    "refundMethod" "SupplierPayMethod",
    "refundReference" TEXT,
    "refundProofFileId" TEXT,
    "before" JSONB,
    "after" JSONB,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PurchaseChange_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "PurchaseChangeLine" (
    "id" TEXT NOT NULL,
    "changeId" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "quantity" INTEGER NOT NULL,
    "unitCost" INTEGER NOT NULL,
    "costBefore" INTEGER,
    "costAfter" INTEGER,
    "value" INTEGER NOT NULL,
    "stockValue" INTEGER NOT NULL,
    CONSTRAINT "PurchaseChangeLine_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "PurchaseChangeCredit" (
    "id" TEXT NOT NULL,
    "changeId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PurchaseChangeCredit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PurchaseChange_organizationId_createdAt_idx" ON "PurchaseChange"("organizationId", "createdAt");
CREATE INDEX IF NOT EXISTS "PurchaseChange_purchaseOrderId_idx" ON "PurchaseChange"("purchaseOrderId");
CREATE INDEX IF NOT EXISTS "PurchaseChangeLine_changeId_idx" ON "PurchaseChangeLine"("changeId");
CREATE INDEX IF NOT EXISTS "PurchaseChangeCredit_billId_idx" ON "PurchaseChangeCredit"("billId");
CREATE INDEX IF NOT EXISTS "PurchaseChangeCredit_changeId_idx" ON "PurchaseChangeCredit"("changeId");

DO $$ BEGIN
  ALTER TABLE "SupplierBill" ADD CONSTRAINT "SupplierBill_purchaseChangeId_fkey" FOREIGN KEY ("purchaseChangeId") REFERENCES "PurchaseChange"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "PurchaseChange" ADD CONSTRAINT "PurchaseChange_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "PurchaseChange" ADD CONSTRAINT "PurchaseChange_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "PurchaseChange" ADD CONSTRAINT "PurchaseChange_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "PurchaseChange" ADD CONSTRAINT "PurchaseChange_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "PurchaseChange" ADD CONSTRAINT "PurchaseChange_refundProofFileId_fkey" FOREIGN KEY ("refundProofFileId") REFERENCES "BusinessFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "PurchaseChange" ADD CONSTRAINT "PurchaseChange_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "PurchaseChangeLine" ADD CONSTRAINT "PurchaseChangeLine_changeId_fkey" FOREIGN KEY ("changeId") REFERENCES "PurchaseChange"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "PurchaseChangeCredit" ADD CONSTRAINT "PurchaseChangeCredit_changeId_fkey" FOREIGN KEY ("changeId") REFERENCES "PurchaseChange"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE "PurchaseChangeCredit" ADD CONSTRAINT "PurchaseChangeCredit_billId_fkey" FOREIGN KEY ("billId") REFERENCES "SupplierBill"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
