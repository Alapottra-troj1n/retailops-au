-- ============================================================================
-- MIGRATION 014 — record which Xero timesheet each employee/payroll produced
-- ============================================================================
-- WHY
--   `payrollAUApi.createTimesheet` has no natural key. Posting the same employee
--   and period twice creates TWO timesheets in Xero, and both get picked up by
--   the pay run — the employee is paid twice. Nothing in the current schema can
--   detect that: XeroSync tracks one row per payroll, not per employee, and the
--   `xero_pay_run_id` column added in migration 010 does not fit, because this
--   design pushes timesheets and lets the owner post the pay run inside Xero.
--
--   This is the same class of bug migration 009 fixed for worked hours locally.
--   The remedy is the same: record the fact of payment, and check it before
--   paying again.
--
-- WHY A TABLE RATHER THAN A COLUMN
--   The grain is (payroll, employee) — one Xero timesheet per employee per pay
--   period. That does not fit on Payroll (one row per period) or on TimeSheet
--   (one row per day).
--
-- SAFETY
--   New table only. No business is connected to Xero yet, so nothing is affected.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: table_exists 0

SELECT
  (SELECT count(*) FROM information_schema.tables
    WHERE table_schema='public' AND table_name='XeroTimesheetSync') AS table_exists;


-- ══════════════════════ STEP 2 — the table ══════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS "XeroTimesheetSync" (
    sync_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id       uuid NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    -- character varying to match Payroll.payroll_id, which is NOT uuid. Same
    -- trap as migration 009 — a uuid column here is rejected outright.
    payroll_id        character varying NOT NULL REFERENCES "Payroll"(payroll_id) ON DELETE CASCADE,
    employee_id       character varying NOT NULL REFERENCES "Employee"(employee_id) ON DELETE CASCADE,
    xero_timesheet_id text NOT NULL,
    hours             numeric NULL,
    created_at        timestamptz NOT NULL DEFAULT now(),

    -- The idempotency guarantee: one Xero timesheet per employee per pay run.
    CONSTRAINT xero_timesheet_sync_unique UNIQUE (payroll_id, employee_id)
);

COMMENT ON TABLE "XeroTimesheetSync" IS
    'One row per employee per payroll pushed to Xero Payroll as a timesheet. The unique (payroll_id, employee_id) is what stops a re-run creating a duplicate timesheet in Xero and paying the employee twice. ON DELETE CASCADE from Payroll so deleting a pay run releases it for re-push, matching the local paid_in_payroll_id behaviour.';

CREATE INDEX IF NOT EXISTS xero_timesheet_sync_payroll_idx
    ON "XeroTimesheetSync" (payroll_id);

ALTER TABLE "XeroTimesheetSync" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Business Isolation for XeroTimesheetSync"
    ON "XeroTimesheetSync"
    FOR ALL
    TO authenticated
    USING (business_id = get_user_business_id());

COMMIT;


-- ══════════════════════ STEP 3 — verify ══════════════════════
-- EXPECTED: table_exists 1, rls_enabled true, policy_count 1, unique_constraint 1

SELECT
  (SELECT count(*) FROM information_schema.tables
    WHERE table_schema='public' AND table_name='XeroTimesheetSync')       AS table_exists,
  (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='XeroTimesheetSync')           AS rls_enabled,
  (SELECT count(*) FROM pg_policies WHERE tablename='XeroTimesheetSync')  AS policy_count,
  (SELECT count(*) FROM pg_constraint
    WHERE conrelid='"XeroTimesheetSync"'::regclass
      AND conname='xero_timesheet_sync_unique')                            AS unique_constraint;


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- DROP TABLE IF EXISTS "XeroTimesheetSync";
--
-- Dropping this reopens the double-push hole: a second sync of the same payroll
-- would create duplicate Xero timesheets and pay everyone twice.
-- ============================================================================
