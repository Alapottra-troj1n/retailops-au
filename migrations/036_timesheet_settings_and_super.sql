-- ============================================================================
-- MIGRATION 036 — Timesheet rules on Business, superannuation on Payroll
-- ============================================================================
-- WHY
--   The timesheet engine hard-coded a 5-minute grace snap, never rounded
--   worked time, and wrote every generated timesheet as 'pending'. The owner
--   wants each of these to be a business decision:
--
--     1. Auto-approve a generated timesheet when it matches the roster
--        (on/off, with a tolerance in minutes).
--     2. A configurable grace period (default 10 minutes).
--     3. Rounding of worked time to a block (default: 0 minutes / no rounding).
--     4. The day the pay week starts on, so "this week" means the same thing
--        in the list, the calendar and the Generate dialog.
--     5. The superannuation rate (default 12%, the SG rate from 1 July 2025),
--        reported as a separate figure beside gross on every payroll line.
--
--   These are per-business, so they sit on Business alongside the manager
--   notification toggles from migration 035. Super is an employer on-cost, not
--   a deduction, so PayrollLine gains a `super_amount` beside gross and net —
--   net is untouched.
--
-- SAFETY
--   ADD COLUMN IF NOT EXISTS with defaults — additive and idempotent. Existing
--   rows take the defaults; the application falls back to the same defaults on
--   a database that has not run this file.
-- ============================================================================


-- ══════════════════════ STEP 1 — Business ══════════════════════

ALTER TABLE "Business"
    ADD COLUMN IF NOT EXISTS timesheet_auto_approve                    BOOLEAN       NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS timesheet_auto_approve_tolerance_minutes  INTEGER       NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS timesheet_grace_minutes                   INTEGER       NOT NULL DEFAULT 10,
    ADD COLUMN IF NOT EXISTS timesheet_rounding_minutes                INTEGER       NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS timesheet_rounding_mode                   TEXT          NOT NULL DEFAULT 'up',
    ADD COLUMN IF NOT EXISTS pay_week_start_day                        SMALLINT      NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS super_rate                                NUMERIC(5,2)  NOT NULL DEFAULT 12.00;

-- Bounds match lib/timesheet-settings.ts. Named so they can be dropped.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_timesheet_tolerance_range') THEN
        ALTER TABLE "Business" ADD CONSTRAINT business_timesheet_tolerance_range
            CHECK (timesheet_auto_approve_tolerance_minutes BETWEEN 0 AND 60);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_timesheet_grace_range') THEN
        ALTER TABLE "Business" ADD CONSTRAINT business_timesheet_grace_range
            CHECK (timesheet_grace_minutes BETWEEN 0 AND 30);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_timesheet_rounding_block') THEN
        ALTER TABLE "Business" ADD CONSTRAINT business_timesheet_rounding_block
            CHECK (timesheet_rounding_minutes IN (0, 5, 10, 15, 30));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_timesheet_rounding_mode') THEN
        ALTER TABLE "Business" ADD CONSTRAINT business_timesheet_rounding_mode
            CHECK (timesheet_rounding_mode IN ('up', 'nearest'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_pay_week_start_day_range') THEN
        ALTER TABLE "Business" ADD CONSTRAINT business_pay_week_start_day_range
            CHECK (pay_week_start_day BETWEEN 0 AND 6);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_super_rate_range') THEN
        ALTER TABLE "Business" ADD CONSTRAINT business_super_rate_range
            CHECK (super_rate BETWEEN 0 AND 25);
    END IF;
END $$;

COMMENT ON COLUMN "Business".timesheet_auto_approve IS
    'Owner toggle: approve a generated timesheet immediately when its worked window matches the rostered one.';
COMMENT ON COLUMN "Business".timesheet_auto_approve_tolerance_minutes IS
    'Minutes the worked start/end may differ from the roster (after the grace snap) and still auto-approve.';
COMMENT ON COLUMN "Business".timesheet_grace_minutes IS
    'Clock-ins/outs within this many minutes of the rostered time snap to the roster. Was hard-coded 5.';
COMMENT ON COLUMN "Business".timesheet_rounding_minutes IS
    'Worked time is rounded to this block size in minutes; 0 = no rounding.';
COMMENT ON COLUMN "Business".timesheet_rounding_mode IS
    '''up'' rounds worked time up to the next block; ''nearest'' rounds to the closest.';
COMMENT ON COLUMN "Business".pay_week_start_day IS
    'Day the pay week starts: 0 = Sunday … 6 = Saturday. Drives week/fortnight ranges in timesheets.';
COMMENT ON COLUMN "Business".super_rate IS
    'Superannuation guarantee rate as a percentage of gross (ordinary-time) earnings. 12.00 from 1 July 2025.';


-- ══════════════════════ STEP 2 — Payroll ══════════════════════

ALTER TABLE "PayrollLine"
    ADD COLUMN IF NOT EXISTS super_amount NUMERIC(12,2) NOT NULL DEFAULT 0;

ALTER TABLE "Payroll"
    ADD COLUMN IF NOT EXISTS total_super NUMERIC(12,2) NOT NULL DEFAULT 0;

COMMENT ON COLUMN "PayrollLine".super_amount IS
    'Employer superannuation on gross_wages at the business super_rate when the run was generated. Not deducted from net_pay.';
COMMENT ON COLUMN "Payroll".total_super IS
    'Sum of PayrollLine.super_amount for the run.';


-- ══════════════════════ STEP 3 — verification ══════════════════════
-- EXPECTED: 7 Business rows, 1 PayrollLine row, 1 Payroll row.

SELECT table_name, column_name, data_type, column_default
FROM information_schema.columns
WHERE (table_name = 'Business' AND column_name IN (
          'timesheet_auto_approve',
          'timesheet_auto_approve_tolerance_minutes',
          'timesheet_grace_minutes',
          'timesheet_rounding_minutes',
          'timesheet_rounding_mode',
          'pay_week_start_day',
          'super_rate'))
   OR (table_name = 'PayrollLine' AND column_name = 'super_amount')
   OR (table_name = 'Payroll' AND column_name = 'total_super')
ORDER BY table_name, column_name;


-- ══════════════════════ ROLLBACK ══════════════════════
-- ALTER TABLE "Business"
--     DROP CONSTRAINT IF EXISTS business_timesheet_tolerance_range,
--     DROP CONSTRAINT IF EXISTS business_timesheet_grace_range,
--     DROP CONSTRAINT IF EXISTS business_timesheet_rounding_block,
--     DROP CONSTRAINT IF EXISTS business_timesheet_rounding_mode,
--     DROP CONSTRAINT IF EXISTS business_pay_week_start_day_range,
--     DROP CONSTRAINT IF EXISTS business_super_rate_range,
--     DROP COLUMN IF EXISTS timesheet_auto_approve,
--     DROP COLUMN IF EXISTS timesheet_auto_approve_tolerance_minutes,
--     DROP COLUMN IF EXISTS timesheet_grace_minutes,
--     DROP COLUMN IF EXISTS timesheet_rounding_minutes,
--     DROP COLUMN IF EXISTS timesheet_rounding_mode,
--     DROP COLUMN IF EXISTS pay_week_start_day,
--     DROP COLUMN IF EXISTS super_rate;
-- ALTER TABLE "PayrollLine" DROP COLUMN IF EXISTS super_amount;
-- ALTER TABLE "Payroll"     DROP COLUMN IF EXISTS total_super;
