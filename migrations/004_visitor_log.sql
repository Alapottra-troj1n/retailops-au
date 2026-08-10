-- ============================================================================
-- MIGRATION 004 — VisitorLog table.
-- ============================================================================
-- WHY
--   Venues must keep a register of non-employees who enter the site
--   (contractors, delivery drivers, auditors, reps, guests). Nothing in this
--   system records that today — there is no visitor, guest or contractor
--   entity anywhere, and no site/location entity either ("Business" IS the
--   venue).
--
--   This is a compliance record, so it gets a REAL TABLE. Commits d7a49ef and
--   78c45a6 established that rule the hard way: AuditLog is not a store of
--   record. Anything read back to prove something happened owns its own table
--   with typed, indexed columns. logAudit is still called alongside — as a
--   genuine best-effort audit trail, which is what it is designed for.
--
--   The visitor's signature is the evidence this register carries. There is no
--   separate acknowledgement flag and no stored rules text: whatever a venue
--   shows or reads to a visitor happens outside this system, and recording a
--   tick-box that claimed otherwise would be worse than recording nothing.
--
-- MEASURED
--   NEW TABLE. There is NO backfill source — nothing in AuditLog or anywhere
--   else holds visitor data. STEP 4 therefore verifies STRUCTURE, not row
--   counts, and 0 rows is the expected result.
--
--   Assumptions checked before writing this:
--     * "Business"(business_id) and "User"(user_id) are uuid   — same as 001
--     * get_user_business_id() exists                          — used by 001
--
-- RLS
--   Enabled, with the policy copied VERBATIM from AuditLog / DailyOrderTask /
--   OrderCategory / OrderReport. Note that the application reads this table
--   through createAdminClient() (service role, RLS bypassed), so the policy is
--   defence in depth — the load-bearing guard is the explicit
--   .eq('business_id', …) in every handler, per lib/tenant.ts:3-14.
--
-- SAFETY
--   Purely additive. Creates one table. Nothing dropped, nothing overwritten,
--   no existing behaviour changed. No code reads it until the matching deploy,
--   so it is safe to run ahead of shipping. It has NO ordering constraint
--   against 001-003.
--
-- ROLLBACK
--   At the bottom of this file.
-- ============================================================================

BEGIN;


-- ────────────────────────────────────────────────────────────────────────────
-- 1. Table
-- ────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "VisitorLog" (
    visit_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id       uuid NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,

    -- ── who ────────────────────────────────────────────────────────────────
    visitor_name      text NOT NULL,
    visitor_company   text NULL,
    visitor_phone     text NULL,
    visitor_type      text NOT NULL DEFAULT 'other',
    visit_purpose     text NULL,

    -- ── when ───────────────────────────────────────────────────────────────
    arrived_at        timestamptz NOT NULL DEFAULT now(),
    visit_date        date NOT NULL,

    -- RESERVED for a future sign-out / "currently on site" feature. Nothing
    -- reads or writes this column in v1. It exists now so adding sign-out
    -- later is a UI change rather than another production migration.
    departed_at       timestamptz NULL,

    -- ── visitor signature ──────────────────────────────────────────────────
    -- url is the Supabase public URL; path is kept alongside it so the stored
    -- object can be deleted on a data-erasure request without string-parsing
    -- the URL. Visitor signatures are personal data belonging to people who
    -- are not employees, which is why they live under their own folder prefix.
    --
    -- Nullable: staff still record a visitor who could not or would not sign.
    -- An unsigned row is an honest record; a forced signature is not.
    visitor_signature_url      text NULL,
    visitor_signature_path     text NULL,
    visitor_signed_at          timestamptz NULL,

    -- ── provenance / lifecycle ─────────────────────────────────────────────
    -- ⚠️ NO FOREIGN KEY, deliberately. This holds a Supabase auth uid, and the
    -- person who signs a visitor in may be an owner/manager (who has a "User"
    -- row) OR a plain employee (who does NOT — see lib/auth.ts:174-186, where
    -- an account with no "User" row resolves to role 'employee' via
    -- "Employee".user_id). No single table contains every actor, so an FK to
    -- "User" would reject every employee-recorded visit.
    --
    -- Same reason ComplianceSubmission.user_id has no FK; names are resolved
    -- from both tables, as app/api/compliance-reports/route.ts:72-84 does.
    recorded_by       uuid NULL,
    notes             text NULL,

    -- Soft void, never DELETE. A WHS register that can be erased is not a
    -- register. A mis-keyed row is voided with a reason and stays visible.
    record_status     text NOT NULL DEFAULT 'active',
    voided_at         timestamptz NULL,
    -- Keeps its FK: voiding is owner-only (requireRole('owner')), and owners
    -- always have a "User" row. If voiding is ever opened to employees, this
    -- constraint must be dropped like recorded_by's above.
    voided_by         uuid NULL REFERENCES "User"(user_id) ON DELETE SET NULL,
    void_reason       text NULL,

    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NULL,

    -- ── enums ──────────────────────────────────────────────────────────────
    CONSTRAINT visitor_log_type_chk CHECK (
        visitor_type IN ('contractor','delivery','auditor','rep','guest','other')),

    CONSTRAINT visitor_log_record_status_chk CHECK (
        record_status IN ('active','voided')),

    -- ── invariants, enforced by the database rather than by hope ───────────

    -- A signature and the time it was given travel together. Half a signature
    -- record is not evidence of anything. STEP 5 proves this one bites.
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


-- ────────────────────────────────────────────────────────────────────────────
-- 2. Indexes
-- ────────────────────────────────────────────────────────────────────────────
-- NOTE: deliberately NO unique index. The same courier can legitimately arrive
-- twice in a day; any uniqueness rule would either reject a real visit or force
-- staff to invent distinguishing data.

-- Primary read: the register for a business, newest first, optionally narrowed
-- to a date range. Matches the list endpoint's default ordering exactly.
CREATE INDEX IF NOT EXISTS visitor_log_business_date_idx
    ON "VisitorLog" (business_id, visit_date DESC, arrived_at DESC);

-- Filter by company. lower() so the filter is case-insensitive without a seq scan.
CREATE INDEX IF NOT EXISTS visitor_log_company_idx
    ON "VisitorLog" (business_id, lower(visitor_company))
    WHERE visitor_company IS NOT NULL;

CREATE INDEX IF NOT EXISTS visitor_log_type_idx
    ON "VisitorLog" (business_id, visitor_type, visit_date DESC);

CREATE INDEX IF NOT EXISTS visitor_log_recorded_by_idx
    ON "VisitorLog" (recorded_by)
    WHERE recorded_by IS NOT NULL;


-- ────────────────────────────────────────────────────────────────────────────
-- 3. RLS — identical in shape to AuditLog / DailyOrderTask / OrderCategory /
--    OrderReport.
-- ────────────────────────────────────────────────────────────────────────────

ALTER TABLE "VisitorLog" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Business Isolation for VisitorLog" ON "VisitorLog";
CREATE POLICY "Business Isolation for VisitorLog" ON "VisitorLog"
    FOR ALL
    TO authenticated
    USING (business_id = get_user_business_id())
    WITH CHECK (business_id = get_user_business_id());


-- ────────────────────────────────────────────────────────────────────────────
-- 4. Verify before committing
-- ────────────────────────────────────────────────────────────────────────────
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

COMMIT;


-- ============================================================================
-- POST-COMMIT: prove the signature constraint actually bites.
-- ============================================================================
-- Run this AFTER committing. It MUST fail with:
--   new row for relation "VisitorLog" violates check constraint
--   "visitor_log_signature_chk"
-- A constraint nobody has seen reject anything is a constraint nobody should
-- rely on. Confirm the error, then move on — the row is never created.
--
-- INSERT INTO "VisitorLog" (business_id, visitor_name, visit_date, visitor_signature_url)
-- SELECT business_id, 'CONSTRAINT TEST', CURRENT_DATE, 'https://example.test/sig.png'
--   FROM "Business" LIMIT 1;


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- DROP TABLE IF EXISTS "VisitorLog";
-- ============================================================================
