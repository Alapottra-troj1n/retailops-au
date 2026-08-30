-- 034 — Two guarantees a compliance record needs from the database itself.
--
-- ── 1. A field that has been answered cannot be deleted ─────────────────────
--
-- ComplianceSubmissionValue.field_id referenced ComplianceField ON DELETE
-- CASCADE. Editing a template used to delete every field and re-insert the set,
-- so saving a wording change silently erased the readings of every log ever
-- submitted against it — the submission header survived with no values, which
-- reads as a completed check with nothing recorded.
--
-- The application no longer does that (syncComplianceFields updates in place and
-- refuses to drop an answered field), but that is a convention held in one
-- function. RESTRICT makes it a property of the database: any future code path,
-- migration or manual query that tries it fails loudly instead of quietly
-- destroying evidence.
--
-- Deleting a field that has never been answered still works, which is what the
-- template builder actually needs.
--
-- ── 2. A submission records which version of the form it answered ───────────
--
-- A template is editable after logs have been submitted against it. Without a
-- version on the submission, a reading is displayed through whatever the form
-- says TODAY: a range tightened in June makes a compliant April reading look
-- like a failure, and a renamed field relabels history. "What did this form say
-- when this was signed?" had no answer.
--
-- template_version points at AuditHistory.version, which now increments (it was
-- previously the literal 1 on every row). Nullable because every existing
-- submission predates versioning and cannot be attributed honestly — a NULL
-- reads as "unknown", which is true, where a 1 would be a guess.

BEGIN;

-- 1 ─────────────────────────────────────────────────────────────────────────
ALTER TABLE "ComplianceSubmissionValue"
    DROP CONSTRAINT IF EXISTS "ComplianceSubmissionValue_field_id_fkey";

ALTER TABLE "ComplianceSubmissionValue"
    ADD CONSTRAINT "ComplianceSubmissionValue_field_id_fkey"
    FOREIGN KEY (field_id) REFERENCES "ComplianceField"(field_id)
    ON DELETE RESTRICT;

-- 2 ─────────────────────────────────────────────────────────────────────────
ALTER TABLE "ComplianceSubmission"
    ADD COLUMN IF NOT EXISTS template_version integer;

COMMENT ON COLUMN "ComplianceSubmission".template_version IS
    'AuditHistory.version of the template as it stood when this log was submitted. NULL for submissions made before versioning existed.';

COMMIT;


-- ── Verification ────────────────────────────────────────────────────────────
--   SELECT pg_get_constraintdef(oid)
--   FROM pg_constraint
--   WHERE conname = 'ComplianceSubmissionValue_field_id_fkey';
--   -- expect: ... ON DELETE RESTRICT
--
--   SELECT column_name FROM information_schema.columns
--   WHERE table_name = 'ComplianceSubmission' AND column_name = 'template_version';


-- ── Rollback ────────────────────────────────────────────────────────────────
--   BEGIN;
--   ALTER TABLE "ComplianceSubmissionValue"
--       DROP CONSTRAINT IF EXISTS "ComplianceSubmissionValue_field_id_fkey";
--   ALTER TABLE "ComplianceSubmissionValue"
--       ADD CONSTRAINT "ComplianceSubmissionValue_field_id_fkey"
--       FOREIGN KEY (field_id) REFERENCES "ComplianceField"(field_id)
--       ON DELETE CASCADE;
--   ALTER TABLE "ComplianceSubmission" DROP COLUMN IF EXISTS template_version;
--   COMMIT;
