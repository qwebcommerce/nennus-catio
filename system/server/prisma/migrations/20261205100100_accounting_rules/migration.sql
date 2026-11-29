-- fix-gl: rules the database enforces for the ledger (docs/testing/accounting-core.md).
--  * a posted journal and its lines can never change or be deleted (corrections are reversals);
--  * a posted journal balances (sum of debits = sum of credits = its totals), checked at commit;
--  * nothing posts into a period that is not OPEN, and the posting date lies inside its period;
--  * system accounts (systemKey) cannot be deleted, retyped or re-keyed;
--  * the posting audit log is append-only.
-- The only bypass is the demo-data removal (SET LOCAL nc.ledger_bypass = 'on'), like the audit log.

-- NFR-13 record versions
DROP TRIGGER IF EXISTS nc_version_account ON "Account";
CREATE TRIGGER nc_version_account BEFORE UPDATE ON "Account" FOR EACH ROW EXECUTE FUNCTION nc_bump_record_version();
DROP TRIGGER IF EXISTS nc_version_journalentry ON "JournalEntry";
CREATE TRIGGER nc_version_journalentry BEFORE UPDATE ON "JournalEntry" FOR EACH ROW EXECUTE FUNCTION nc_bump_record_version();
DROP TRIGGER IF EXISTS nc_version_accountingperiod ON "AccountingPeriod";
CREATE TRIGGER nc_version_accountingperiod BEFORE UPDATE ON "AccountingPeriod" FOR EACH ROW EXECUTE FUNCTION nc_bump_record_version();

-- One side per line, never negative.
ALTER TABLE "JournalLine" DROP CONSTRAINT IF EXISTS "JournalLine_one_side";
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_one_side"
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0));

CREATE OR REPLACE FUNCTION nc_ledger_bypass() RETURNS boolean AS $$
  SELECT coalesce(current_setting('nc.ledger_bypass', true), '') = 'on'
$$ LANGUAGE sql STABLE;

-- Posting stamps the transaction (lines may be added to a posted journal only inside it) and checks the period.
CREATE OR REPLACE FUNCTION nc_journal_entry_rules() RETURNS trigger AS $$
DECLARE
  p RECORD;
BEGIN
  IF nc_ledger_bypass() THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'POSTED' THEN
      RAISE EXCEPTION 'LEDGER_IMMUTABLE: a posted journal cannot be deleted' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'POSTED' THEN
    RAISE EXCEPTION 'LEDGER_IMMUTABLE: a posted journal cannot be changed' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status = 'POSTED' THEN
    NEW."postedTxid" := txid_current();
    NEW."postedAt" := COALESCE(NEW."postedAt", now());
    IF NEW."periodId" IS NULL THEN
      RAISE EXCEPTION 'LEDGER_PERIOD_REQUIRED: a posted journal needs a period' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO p FROM "AccountingPeriod" WHERE id = NEW."periodId";
    IF NOT FOUND OR p."organizationId" <> NEW."organizationId" THEN
      RAISE EXCEPTION 'LEDGER_PERIOD_REQUIRED: unknown period' USING ERRCODE = 'P0001';
    END IF;
    IF p.status <> 'OPEN' THEN
      RAISE EXCEPTION 'LEDGER_PERIOD_CLOSED: period %-% is %', p.year, p.month, p.status USING ERRCODE = 'P0001';
    END IF;
    IF NEW."entryDate" < p."startsAt" OR NEW."entryDate" >= p."endsAt" THEN
      RAISE EXCEPTION 'LEDGER_PERIOD_DATE: the posting date is outside its period' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS nc_journal_entry_rules ON "JournalEntry";
CREATE TRIGGER nc_journal_entry_rules BEFORE INSERT OR UPDATE OR DELETE ON "JournalEntry"
  FOR EACH ROW EXECUTE FUNCTION nc_journal_entry_rules();

CREATE OR REPLACE FUNCTION nc_journal_line_rules() RETURNS trigger AS $$
DECLARE
  e RECORD;
  eid text;
BEGIN
  IF nc_ledger_bypass() THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    eid := OLD."journalEntryId";
  ELSE
    eid := NEW."journalEntryId";
  END IF;
  SELECT status, "postedTxid" INTO e FROM "JournalEntry" WHERE id = eid;
  IF NOT FOUND THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."journalEntryId" <> NEW."journalEntryId" THEN
    RAISE EXCEPTION 'LEDGER_IMMUTABLE: a line cannot move to another journal' USING ERRCODE = 'P0001';
  END IF;
  IF e.status = 'POSTED' AND NOT (TG_OP = 'INSERT' AND e."postedTxid" = txid_current()) THEN
    RAISE EXCEPTION 'LEDGER_IMMUTABLE: the lines of a posted journal cannot change' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS nc_journal_line_rules ON "JournalLine";
CREATE TRIGGER nc_journal_line_rules BEFORE INSERT OR UPDATE OR DELETE ON "JournalLine"
  FOR EACH ROW EXECUTE FUNCTION nc_journal_line_rules();

-- Balanced at commit: debits = credits = the stored totals, at least two lines.
CREATE OR REPLACE FUNCTION nc_journal_balanced() RETURNS trigger AS $$
DECLARE
  eid text;
  e RECORD;
  dr bigint;
  cr bigint;
  n int;
BEGIN
  IF nc_ledger_bypass() THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'JournalEntry' THEN
    eid := NEW.id;
  ELSE
    eid := NEW."journalEntryId";
  END IF;
  SELECT status, "totalDebit", "totalCredit" INTO e FROM "JournalEntry" WHERE id = eid;
  IF NOT FOUND OR e.status <> 'POSTED' THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0), COUNT(*) INTO dr, cr, n FROM "JournalLine" WHERE "journalEntryId" = eid;
  IF n < 2 OR dr <> cr OR dr <= 0 OR dr <> e."totalDebit" OR cr <> e."totalCredit" THEN
    RAISE EXCEPTION 'LEDGER_UNBALANCED: journal % debits % credits % (totals % / %), % lines', eid, dr, cr, e."totalDebit", e."totalCredit", n USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS nc_journal_entry_balanced ON "JournalEntry";
CREATE CONSTRAINT TRIGGER nc_journal_entry_balanced AFTER INSERT OR UPDATE ON "JournalEntry"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'POSTED') EXECUTE FUNCTION nc_journal_balanced();
DROP TRIGGER IF EXISTS nc_journal_line_balanced ON "JournalLine";
CREATE CONSTRAINT TRIGGER nc_journal_line_balanced AFTER INSERT ON "JournalLine"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION nc_journal_balanced();

-- System accounts keep their key, type and normal balance and cannot be deleted.
CREATE OR REPLACE FUNCTION nc_account_rules() RETURNS trigger AS $$
BEGIN
  IF nc_ledger_bypass() THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD."systemKey" IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNT_SYSTEM: a system account cannot be deleted' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."systemKey" IS NOT NULL AND (NEW."systemKey" IS DISTINCT FROM OLD."systemKey" OR NEW.type <> OLD.type OR NEW."normalBalance" <> OLD."normalBalance") THEN
    RAISE EXCEPTION 'ACCOUNT_SYSTEM: a system account cannot be retyped' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS nc_account_rules ON "Account";
CREATE TRIGGER nc_account_rules BEFORE UPDATE OR DELETE ON "Account"
  FOR EACH ROW EXECUTE FUNCTION nc_account_rules();

-- The posting audit log is append-only.
CREATE OR REPLACE FUNCTION nc_posting_audit_immutable() RETURNS trigger AS $$
BEGIN
  IF nc_ledger_bypass() THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'PostingAudit rows cannot be changed or deleted' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS nc_posting_audit_immutable ON "PostingAudit";
CREATE TRIGGER nc_posting_audit_immutable BEFORE UPDATE OR DELETE ON "PostingAudit"
  FOR EACH ROW EXECUTE FUNCTION nc_posting_audit_immutable();
