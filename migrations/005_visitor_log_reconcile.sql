-- ============================================================================
-- MIGRATION 005 — Reconcile "VisitorLog" to its final shape.
-- ============================================================================
-- WHY
--   Migration 004 shipped in two drafts. The first created "VisitorLog" with a
--   WHS induction acknowledgement (seven induction_* columns, four related
--   constraints, a partial index, plus two columns on "Business"). That feature
--   was then cut: the visitor's signature is the only evidence the register
--   carries.
--
--   004 was edited in place rather than superseded — a mistake, because any
--   database that ran the first draft is now out of step with the file. This
--   migration closes that gap.
--
-- THE BUG THIS FIXES
--   Under the first draft, saving a visitor WITH a signature always failed:
--
--     visitor_log_signature_ack_chk CHECK (
--         induction_acknowledged
--         OR (visitor_signature_url IS NULL AND induction_method = 'staff_attested'))
--
--   The current application no longer sends induction_acknowledged, so it
--   defaults to false. Attach a signature and neither branch holds:
--     23514: new row for relation "VisitorLog" violates check constraint
--            "visitor_log_signature_ack_chk"
--   Saving WITHOUT a signature passed, which is why the failure looked
--   signature-specific.
--
--   It also drops the foreign key on recorded_by. That column holds a Supabase
--   auth uid, and a plain employee has no "User" row (lib/auth.ts:174-186), so
--   the FK rejected every employee-recorded visit with 23503.
--
-- SAFETY
--   Every statement is IF EXISTS / idempotent. Running this against a database
--   created from the CORRECTED 004 is a complete no-op, and running it twice is
--   harmless. It drops only columns and constraints belonging to the cut
--   induction feature — no visitor identity, timing or signature data is
--   touched.
--
--   If you have live rows carrying induction snapshots you want to keep, take a
--   backup first: STEP 3 discards those columns.
--
-- ROLLBACK
--   None meaningful — these columns are no longer written or read by any code.
--   Restore from backup if you need the induction data back.
-- ============================================================================

BEGIN;


-- ────────────────────────────────────────────────────────────────────────────
-- 1. recorded_by must not reference "User"
-- ────────────────────────────────────────────────────────────────────────────
-- Owners and managers have a "User" row; plain employees do not. No single
-- table contains every actor, which is why ComplianceSubmission.user_id has no
-- FK either.

ALTER TABLE "VisitorLog"
    DROP CONSTRAINT IF EXISTS "VisitorLog_recorded_by_fkey";


-- ────────────────────────────────────────────────────────────────────────────
-- 2. Remove the cut induction feature's constraints
-- ────────────────────────────────────────────────────────────────────────────
-- visitor_log_signature_ack_chk is the one causing the reported failure.
-- The others are dropped because they reference columns removed in STEP 3.

ALTER TABLE "VisitorLog"
    DROP CONSTRAINT IF EXISTS visitor_log_signature_ack_chk,
    DROP CONSTRAINT IF EXISTS visitor_log_induction_evidence_chk,
    DROP CONSTRAINT IF EXISTS visitor_log_method_chk,
    -- Dropped and recreated in STEP 4: the first draft's version of this
    -- constraint referenced induction_method.
    DROP CONSTRAINT IF EXISTS visitor_log_signature_chk;

DROP INDEX IF EXISTS visitor_log_not_inducted_idx;


-- ────────────────────────────────────────────────────────────────────────────
-- 3. Remove the induction columns
-- ────────────────────────────────────────────────────────────────────────────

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


-- ────────────────────────────────────────────────────────────────────────────
-- 4. Restore the signature constraint in its final form
-- ────────────────────────────────────────────────────────────────────────────
-- A signature URL and the time it was given travel together. Half a signature
-- record is not evidence of anything.

ALTER TABLE "VisitorLog"
    ADD CONSTRAINT visitor_log_signature_chk
    CHECK ((visitor_signature_url IS NULL) = (visitor_signed_at IS NULL));


-- ────────────────────────────────────────────────────────────────────────────
-- 5. Verify before committing
-- ────────────────────────────────────────────────────────────────────────────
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

COMMIT;


-- ============================================================================
-- POST-COMMIT SMOKE TEST (optional)
-- ============================================================================
-- Inserts a signed visit, confirms it lands, then removes it. If STEP 2 did its
-- job this succeeds; before this migration it failed with 23514.
--
-- BEGIN;
--   INSERT INTO "VisitorLog"
--     (business_id, visitor_name, visitor_type, visit_date,
--      visitor_signature_url, visitor_signed_at)
--   SELECT business_id, 'MIGRATION SMOKE TEST', 'other', CURRENT_DATE,
--          'https://example.test/sig.png', now()
--     FROM "Business" LIMIT 1;
--
--   SELECT visit_id, visitor_name, visitor_signature_url IS NOT NULL AS has_signature
--     FROM "VisitorLog" WHERE visitor_name = 'MIGRATION SMOKE TEST';
-- ROLLBACK;   -- <- discards the test row
-- ============================================================================
