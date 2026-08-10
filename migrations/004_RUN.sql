-- ============================================================================
-- MIGRATION 004 — VisitorLog.  Paste-and-run for the Supabase SQL Editor.
-- ============================================================================
-- WHY
--   Venues must keep a register of non-employees who enter the site
--   (contractors, delivery drivers, auditors, reps, guests). Nothing in this
--   system records that today.
--
--   This is a compliance record, so it gets a REAL TABLE. Commits d7a49ef and
--   78c45a6 established the rule the hard way: AuditLog is not a store of
--   record. Anything read back to prove something happened owns its own table.
--
--   The visitor's signature is the evidence this register carries. There is no
--   acknowledgement flag and no stored rules text — whatever a venue shows or
--   reads to a visitor happens outside this system.
--
-- MEASURED
--   NEW TABLE — there is NO backfill source. Nothing to migrate, nothing to
--   reconcile. STEP 3 verifies STRUCTURE, not row counts; 0 rows is correct.
--
-- RLS
--   Enabled, policy copied verbatim from AuditLog / DailyOrderTask /
--   OrderCategory / OrderReport. The app reads this table through
--   createAdminClient() (RLS bypassed), so the policy is defence in depth —
--   the load-bearing guard is .eq('business_id', …) in every handler.
--
-- SAFETY
--   Purely additive: one new table. Nothing dropped, nothing overwritten. No
--   code reads it until the matching deploy, so it is safe to run ahead of
--   shipping. NO ordering constraint against 001-003 — run it whenever.
--
-- Run STEP 1, then 2, 3, 4. Select each block and Ctrl/Cmd+Enter.
-- ============================================================================


-- ══════════════════════ STEP 1 — table ══════════════════════

CREATE TABLE IF NOT EXISTS "VisitorLog" (
    visit_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id       uuid NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,

    -- ── who ──
    visitor_name      text NOT NULL,
    visitor_company   text NULL,
    visitor_phone     text NULL,
    visitor_type      text NOT NULL DEFAULT 'other',
    visit_purpose     text NULL,

    -- ── when ──
    -- visit_date is the BUSINESS-LOCAL day of arrived_at, written by the
    -- application. Denormalised on purpose: every list query filters by day,
    -- and a date column keeps that a plain btree range scan with no timezone
    -- logic in SQL. Same shape as OrderReport.order_date.
    arrived_at        timestamptz NOT NULL DEFAULT now(),
    visit_date        date NOT NULL,

    -- RESERVED for a future sign-out feature. Nothing reads or writes it in v1.
    departed_at       timestamptz NULL,

    -- ── visitor signature ──
    -- Nullable: staff still record a visitor who could not or would not sign.
    -- An unsigned row is an honest record; a forced signature is not.
    visitor_signature_url      text NULL,
    visitor_signature_path     text NULL,
    visitor_signed_at          timestamptz NULL,

    -- ── provenance / lifecycle ──
    -- ⚠️ NO FOREIGN KEY on recorded_by, deliberately. It holds a Supabase auth
    -- uid, and the person signing a visitor in may be an owner/manager (who
    -- has a "User" row) OR a plain employee (who does NOT — lib/auth.ts:174-186
    -- resolves such accounts via "Employee".user_id). No single table contains
    -- every actor, so an FK to "User" rejects every employee-recorded visit.
    -- Same reason ComplianceSubmission.user_id has no FK.
    recorded_by       uuid NULL,
    notes             text NULL,

    -- Soft void, never DELETE. A register that can be erased is not a register.
    record_status     text NOT NULL DEFAULT 'active',
    voided_at         timestamptz NULL,
    -- Keeps its FK: voiding is owner-only, and owners always have a "User" row.
    voided_by         uuid NULL REFERENCES "User"(user_id) ON DELETE SET NULL,
    void_reason       text NULL,

    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NULL,

    CONSTRAINT visitor_log_type_chk CHECK (
        visitor_type IN ('contractor','delivery','auditor','rep','guest','other')),

    CONSTRAINT visitor_log_record_status_chk CHECK (
        record_status IN ('active','voided')),

    -- A signature and the time it was given travel together. Half a signature
    -- record is not evidence of anything. STEP 4 proves this one bites.
    CONSTRAINT visitor_log_signature_chk CHECK (
        (visitor_signature_url IS NULL) = (visitor_signed_at IS NULL)),

    CONSTRAINT visitor_log_void_reason_chk CHECK (
        record_status <> 'voided'
        OR (voided_at IS NOT NULL AND void_reason IS NOT NULL))
);

COMMENT ON TABLE "VisitorLog" IS
    'Venue visitor sign-in register. Staff-entered record of a non-employee entering the site, with the visitor''s signature where one was given.';

COMMENT ON COLUMN "VisitorLog".visit_date IS
    'Business-local calendar day of arrived_at, written by lib/visitor-engine.ts via getDateInTimezone(). Do NOT compute this from arrived_at in SQL — the server runs in UTC and Australia is +8..+11, so a 22:00 Brisbane arrival falls on the NEXT UTC day.';

COMMENT ON COLUMN "VisitorLog".departed_at IS
    'RESERVED for a future sign-out feature. Nothing reads or writes it in v1.';

COMMENT ON COLUMN "VisitorLog".visitor_signature_path IS
    'Storage path within the compliance-signature bucket (folder prefix visitor/{business_id}/). Kept so the object can be deleted on a data-erasure request.';

COMMENT ON COLUMN "VisitorLog".record_status IS
    'Soft void only. Rows are never DELETEd — a register that can be erased is not a register.';

COMMENT ON COLUMN "VisitorLog".recorded_by IS
    'Supabase auth uid of whoever signed the visitor in. Intentionally has NO foreign key: owners/managers have a "User" row but plain employees do not (they resolve via "Employee".user_id), so no single table covers every actor. Resolve names from both tables.';


-- ⚠️ IF YOU ALREADY RAN AN EARLIER DRAFT OF 004, run migrations/005_RUN.sql.
-- This file was edited in place when the induction feature was cut, so a
-- database built from the first draft is out of step with it. 005 reconciles
-- the two and is a no-op on a fresh run of this file.


-- ══════════════════════ STEP 2 — indexes + RLS ══════════════════════
-- NOTE: deliberately NO unique index. The same courier can legitimately arrive
-- twice in a day; any uniqueness rule would reject a real visit.

CREATE INDEX IF NOT EXISTS visitor_log_business_date_idx
    ON "VisitorLog" (business_id, visit_date DESC, arrived_at DESC);

CREATE INDEX IF NOT EXISTS visitor_log_company_idx
    ON "VisitorLog" (business_id, lower(visitor_company))
    WHERE visitor_company IS NOT NULL;

CREATE INDEX IF NOT EXISTS visitor_log_type_idx
    ON "VisitorLog" (business_id, visitor_type, visit_date DESC);

CREATE INDEX IF NOT EXISTS visitor_log_recorded_by_idx
    ON "VisitorLog" (recorded_by)
    WHERE recorded_by IS NOT NULL;

-- RLS — identical in shape to AuditLog / DailyOrderTask / OrderCategory / OrderReport.
ALTER TABLE "VisitorLog" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Business Isolation for VisitorLog" ON "VisitorLog";
CREATE POLICY "Business Isolation for VisitorLog" ON "VisitorLog"
    FOR ALL
    TO authenticated
    USING (business_id = get_user_business_id())
    WITH CHECK (business_id = get_user_business_id());


-- ══════════════════════ STEP 3 — verify ══════════════════════
-- Paste this result back.
--
-- EXPECTED:
--   table_exists      t
--   columns          21
--   indexes           5    (4 above + the primary key)
--   rls_enabled       t
--   policies          1
--   visitor_rows      0    <- brand new table, no backfill source

SELECT
  (SELECT to_regclass('public."VisitorLog"') IS NOT NULL)                       AS table_exists,
  (SELECT count(*) FROM information_schema.columns
     WHERE table_name = 'VisitorLog')                                           AS columns,
  (SELECT count(*) FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = 'VisitorLog')                  AS indexes,
  (SELECT relrowsecurity FROM pg_class WHERE relname = 'VisitorLog')            AS rls_enabled,
  (SELECT count(*) FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'VisitorLog')                  AS policies,
  (SELECT count(*) FROM "VisitorLog")                                           AS visitor_rows;


-- ══════════════════════ STEP 4 — prove the constraint bites ══════════════════════
--
-- ⚠️ THIS BLOCK IS SUPPOSED TO FAIL. Run it and confirm the error.
--
-- A constraint nobody has watched reject anything is a constraint nobody should
-- rely on. This one says a signature URL and the time it was given must travel
-- together — half a signature record is not evidence of anything.
--
-- EXPECTED ERROR:
--   new row for relation "VisitorLog" violates check constraint
--   "visitor_log_signature_chk"
--
-- No row is created either way. Nothing to clean up.

INSERT INTO "VisitorLog" (business_id, visitor_name, visit_date, visitor_signature_url)
SELECT business_id, 'CONSTRAINT TEST', CURRENT_DATE, 'https://example.test/sig.png'
  FROM "Business" LIMIT 1;


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- DROP TABLE IF EXISTS "VisitorLog";
-- ============================================================================
