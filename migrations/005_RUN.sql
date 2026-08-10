-- ============================================================================
-- MIGRATION 005 — Reconcile "VisitorLog".  Paste-and-run for the Supabase editor.
-- ============================================================================
-- WHY — read this before running.
--
--   Migration 004 shipped in two drafts. The first created "VisitorLog" with a
--   WHS induction acknowledgement; that feature was then cut, and 004 was
--   edited in place rather than superseded. Any database that ran the first
--   draft is now out of step with the file, and this fixes it.
--
--   THE REPORTED BUG: saving a visitor WITH a signature always failed, while
--   saving without one worked. Cause — this constraint from the first draft:
--
--     visitor_log_signature_ack_chk CHECK (
--         induction_acknowledged
--         OR (visitor_signature_url IS NULL AND induction_method = 'staff_attested'))
--
--   The app no longer sends induction_acknowledged, so it defaults to false.
--   Attach a signature and neither branch holds:
--     23514: violates check constraint "visitor_log_signature_ack_chk"
--
--   It also drops the foreign key on recorded_by, which rejected every visit
--   recorded by a plain employee (they have no "User" row) with 23503.
--
-- SAFETY
--   Every statement is IF EXISTS / idempotent. A complete NO-OP against a
--   database built from the corrected 004, and harmless to run twice. It
--   removes only the cut feature's columns and constraints — no visitor
--   identity, timing or signature data is touched.
--
--   ⚠️ STEP 3 drops the induction_* columns. If you have live rows whose
--   induction snapshots you want to keep, back up first.
--
-- Run STEP 1 through 5 in order. Select each block and Ctrl/Cmd+Enter.
-- ============================================================================


-- ══════════════════════ STEP 1 — recorded_by must not reference "User" ══════════════════════
-- Owners and managers have a "User" row; plain employees do not
-- (lib/auth.ts:174-186). No single table contains every actor, which is why
-- ComplianceSubmission.user_id has no FK either.

ALTER TABLE "VisitorLog"
    DROP CONSTRAINT IF EXISTS "VisitorLog_recorded_by_fkey";


-- ══════════════════════ STEP 2 — drop the cut feature's constraints ══════════════════════
-- visitor_log_signature_ack_chk is the one causing the reported failure.
-- visitor_log_signature_chk is dropped here and recreated in STEP 4, because
-- the first draft's version of it referenced induction_method.

ALTER TABLE "VisitorLog"
    DROP CONSTRAINT IF EXISTS visitor_log_signature_ack_chk,
    DROP CONSTRAINT IF EXISTS visitor_log_induction_evidence_chk,
    DROP CONSTRAINT IF EXISTS visitor_log_method_chk,
    DROP CONSTRAINT IF EXISTS visitor_log_signature_chk;

DROP INDEX IF EXISTS visitor_log_not_inducted_idx;


-- ══════════════════════ STEP 3 — drop the induction columns ══════════════════════
-- ⚠️ Destructive to the induction data only. Back up first if you need it.

ALTER TABLE "VisitorLog"
    DROP COLUMN IF EXISTS induction_acknowledged,
    DROP COLUMN IF EXISTS induction_acknowledged_at,
    DROP COLUMN IF EXISTS induction_version,
    DROP COLUMN IF EXISTS induction_text_snapshot,
    DROP COLUMN IF EXISTS induction_text_sha256,
    DROP COLUMN IF EXISTS induction_source,
    DROP COLUMN IF EXISTS induction_method;

ALTER TABLE "Business"
    DROP COLUMN IF EXISTS visitor_induction_text,
    DROP COLUMN IF EXISTS visitor_induction_updated_at;


-- ══════════════════════ STEP 4 — restore the signature constraint ══════════════════════
-- A signature URL and the time it was given travel together. Half a signature
-- record is not evidence of anything.

ALTER TABLE "VisitorLog"
    ADD CONSTRAINT visitor_log_signature_chk
    CHECK ((visitor_signature_url IS NULL) = (visitor_signed_at IS NULL));


-- ══════════════════════ STEP 5 — verify ══════════════════════
-- Paste this result back.
--
-- EXPECTED:
--   induction_columns       0
--   business_induction_cols 0
--   recorded_by_fk          0    <- no FK on recorded_by
--   voided_by_fk            1    <- voiding is owner-only, so this one stays
--   signature_chk           1
--   stale_checks            0    <- none of the cut feature's checks remain

SELECT
  (SELECT count(*) FROM information_schema.columns
     WHERE table_name = 'VisitorLog' AND column_name LIKE 'induction%')        AS induction_columns,
  (SELECT count(*) FROM information_schema.columns
     WHERE table_name = 'Business' AND column_name LIKE 'visitor_induction%')  AS business_induction_cols,
  (SELECT count(*) FROM pg_constraint
     WHERE conrelid = '"VisitorLog"'::regclass AND contype = 'f'
       AND pg_get_constraintdef(oid) ILIKE '%recorded_by%')                    AS recorded_by_fk,
  (SELECT count(*) FROM pg_constraint
     WHERE conrelid = '"VisitorLog"'::regclass AND contype = 'f'
       AND pg_get_constraintdef(oid) ILIKE '%voided_by%')                      AS voided_by_fk,
  (SELECT count(*) FROM pg_constraint
     WHERE conrelid = '"VisitorLog"'::regclass
       AND conname = 'visitor_log_signature_chk')                              AS signature_chk,
  (SELECT count(*) FROM pg_constraint
     WHERE conrelid = '"VisitorLog"'::regclass
       AND conname IN ('visitor_log_signature_ack_chk',
                       'visitor_log_induction_evidence_chk',
                       'visitor_log_method_chk'))                              AS stale_checks;


-- ══════════════════════ STEP 6 — smoke test (optional but recommended) ══════════════════════
-- Proves a SIGNED visit now inserts. Before this migration it failed with
-- 23514. The ROLLBACK at the end discards the test row, so nothing is left
-- behind — run the whole block at once.

BEGIN;
  INSERT INTO "VisitorLog"
    (business_id, visitor_name, visitor_type, visit_date,
     visitor_signature_url, visitor_signed_at)
  SELECT business_id, 'MIGRATION SMOKE TEST', 'other', CURRENT_DATE,
         'https://example.test/sig.png', now()
    FROM "Business" LIMIT 1;

  SELECT visit_id, visitor_name, visitor_signature_url IS NOT NULL AS has_signature
    FROM "VisitorLog" WHERE visitor_name = 'MIGRATION SMOKE TEST';
ROLLBACK;
