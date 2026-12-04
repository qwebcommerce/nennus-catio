-- fix-co: company profile printed on every receipt and document (docs/testing/company-profile-receipts.md).
-- Additive: one new table; every existing organisation without a profile gets the default company
-- details (owner decision). Rows that already exist are never touched.

CREATE TABLE IF NOT EXISTS "CompanyProfile" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT,
    "country" TEXT,
    "poBox" TEXT,
    "address" TEXT,
    "tel" TEXT,
    "fax" TEXT,
    "email" TEXT,
    "contactPerson" TEXT,
    "taxNumber" TEXT,
    "website" TEXT,
    "logoFileId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CompanyProfile_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CompanyProfile_organizationId_key" ON "CompanyProfile"("organizationId");

DO $$ BEGIN
  ALTER TABLE "CompanyProfile" ADD CONSTRAINT "CompanyProfile_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "CompanyProfile" ADD CONSTRAINT "CompanyProfile_logoFileId_fkey" FOREIGN KEY ("logoFileId") REFERENCES "BusinessFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- NFR-13: any write that does not move the version itself still bumps it.
DROP TRIGGER IF EXISTS nc_version_company_profile ON "CompanyProfile";
CREATE TRIGGER nc_version_company_profile BEFORE UPDATE ON "CompanyProfile" FOR EACH ROW EXECUTE FUNCTION nc_bump_record_version();

-- Default company details for organisations that have no profile yet (same values as
-- src/lib/companyProfile.js DEFAULT_COMPANY, used by the seed and for organisations created later).
INSERT INTO "CompanyProfile" ("id", "organizationId", "nameEn", "nameAr", "country", "poBox", "address", "tel", "fax", "email", "contactPerson", "updatedAt")
SELECT 'cp_' || md5(o."id"), o."id", 'Al Nawras Medi-Lab Supplies', NULL, 'UNITED ARAB EMIRATES', '27426', 'Sharjah - U.A.E',
       '9716 5344550', '9716 5340255', 'alnawras@emirates.net.ae', 'Ms. Mohini Sanil', CURRENT_TIMESTAMP
FROM "Organization" o
WHERE NOT EXISTS (SELECT 1 FROM "CompanyProfile" c WHERE c."organizationId" = o."id");
