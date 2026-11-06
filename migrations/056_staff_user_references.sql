-- ============================================================================
-- 056 — Columns that name a signed-in person point at auth.users, not "User"
-- ============================================================================
--
-- Plain employees sign in like everyone else, but they have no "User" row:
-- they live in "Employee" only (lib/auth.ts). Four columns that record "who
-- did this" were declared REFERENCES "User"(user_id), so whenever an employee
-- was that person the write was refused:
--
--   ShiftSale.entered_by          staff submitting a Sales Entry      (seen live:
--   ShiftSale.reviewed_by           "ShiftSale_reviewed_by_fkey", 2026-11-06)
--   UserNotificationPreference.user_id   staff saving notification settings
--   ComplianceSubmission.entered_by      staff typing in a manual compliance log
--
-- 13 of the 23 staff with a login had no "User" row on 2026-11-06.
--
-- Every signed-in person has an auth.users row, and "User".user_id is that
-- same id, so pointing these columns at auth.users keeps every existing value
-- valid and lets employees in. The app already falls back (writes null, or
-- explains) when this has not been run.
--
-- The other "User" references are written only by owners, managers,
-- supervisors and custom roles, who all have "User" rows, and are left alone:
-- Approval.manager_id, AttendanceEditRequest.reviewed_by,
-- ShiftSwapRequest.manager_id, UserCustomRole.user_id, VisitorLog.voided_by.
--
-- Idempotent. Rollback: point each constraint back at "User"(user_id).
-- ============================================================================

DO $$
DECLARE
    target record;
    con record;
BEGIN
    FOR target IN
        SELECT * FROM (VALUES
            ('ShiftSale',                  'entered_by',  'SET NULL'),
            ('ShiftSale',                  'reviewed_by', 'SET NULL'),
            ('UserNotificationPreference', 'user_id',     'CASCADE'),
            ('ComplianceSubmission',       'entered_by',  'SET NULL')
        ) AS t(tbl, col, on_delete)
    LOOP
        -- Skip a table or column this database does not have.
        IF NOT EXISTS (
            SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = target.tbl AND column_name = target.col
        ) THEN
            CONTINUE;
        END IF;

        -- Drop whatever foreign key sits on this one column today.
        FOR con IN
            SELECT c.conname
              FROM pg_constraint c
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
             WHERE c.contype = 'f'
               AND c.conrelid = format('public.%I', target.tbl)::regclass
               AND array_length(c.conkey, 1) = 1
               AND a.attname = target.col
        LOOP
            EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', target.tbl, con.conname);
        END LOOP;

        -- NOT VALID: enforced for every new row at once; old rows are checked
        -- just below, without blocking the migration on a stray orphan.
        EXECUTE format(
            'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES auth.users(id) ON DELETE %s NOT VALID',
            target.tbl, target.tbl || '_' || target.col || '_auth_fkey', target.col, target.on_delete
        );
        BEGIN
            EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', target.tbl, target.tbl || '_' || target.col || '_auth_fkey');
        EXCEPTION WHEN foreign_key_violation THEN
            RAISE NOTICE '% has rows naming a deleted account; left NOT VALID (new rows are still checked).', target.tbl || '.' || target.col;
        END;
    END LOOP;
END $$;

-- Verify (expect 4 rows, each referencing users):
--   SELECT conrelid::regclass AS tbl, conname, confrelid::regclass AS points_at, convalidated
--     FROM pg_constraint
--    WHERE conname LIKE '%\_auth\_fkey' ESCAPE '\';
