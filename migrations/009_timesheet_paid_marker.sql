-- ============================================================================
-- MIGRATION 009 — TimeSheet paid marker
-- ============================================================================
-- WHY
--   Worked hours are re-payable, indefinitely.
--
--   `generatePayroll` refuses to run twice for the same period, but that guard is
--   an EXACT match on (business_id, period_start, period_end). It says nothing
--   about OVERLAPPING periods. Generate 1-14 Aug, then generate 8-21 Aug, and the
--   approved timesheets for 8-14 Aug are read a second time and PAID A SECOND
--   TIME. Nothing on the timesheet records that a payroll already settled it, and
--   `app/api/payroll/route.ts` validates only date format and ordering — an owner
--   is free to create whatever periods they like.
--
--   Migration 008 closed exactly this hole for LEAVE, via
--   `LeaveRequest.paid_in_payroll_id`. Leave has been idempotent since; worked
--   hours — the larger number on almost every pay run — were not.
--
-- WHY `ON DELETE SET NULL` IS THE POINT
--   Deleting a payroll should RELEASE its timesheets for repayment. That makes
--   delete-then-regenerate do the right thing in both directions rather than
--   either double-paying or stranding the hours unpayable. Identical semantics to
--   008, deliberately — one rule for both inputs to a pay run.
--
-- SAFETY
--   Additive and nullable. Existing timesheets read as unpaid, which is the
--   correct default: nothing has been stamped yet.
--
--   ⚠️ BACK-FILL — READ BEFORE RUNNING ON A DATABASE WITH PAY HISTORY.
--   Every existing approved timesheet becomes eligible for the NEXT pay run,
--   including any already paid by a past payroll. On a database that has run
--   payroll in production, run the back-fill in STEP 3 to stamp historical
--   timesheets against the run that paid them. On a database with no payroll
--   history, STEP 3 is a no-op and can be run regardless.
--
-- 📌 COLUMN TYPE — measured, not assumed.
--   `Payroll.payroll_id` is `character varying`, NOT uuid, despite
--   `types/database.ts` declaring it `string` and `generatePayroll` filling it
--   with `crypto.randomUUID()`. A uuid column here is rejected outright:
--
--     42804: foreign key constraint cannot be implemented
--     DETAIL: Key columns "paid_in_payroll_id" and "payroll_id" are of
--             incompatible types: uuid and character varying.
--
--   Confirm the live type before running — see the STEP 1 precondition, which
--   reports it rather than assuming it.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: column_exists 0, payroll_id_type 'character varying'
--           timesheet_rows / approved_rows are informational — they size the
--           back-fill in STEP 3.

SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name   = 'TimeSheet'
      AND column_name  = 'paid_in_payroll_id')                           AS column_exists,
  (SELECT data_type FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name   = 'Payroll'
      AND column_name  = 'payroll_id')                                   AS payroll_id_type,
  (SELECT count(*) FROM "TimeSheet")                                     AS timesheet_rows,
  (SELECT count(*) FROM "TimeSheet" WHERE status = 'approved')           AS approved_rows,
  (SELECT count(*) FROM "Payroll")                                       AS payroll_rows;


-- ══════════════════════ STEP 2 — add the marker ══════════════════════

BEGIN;

-- character varying to match Payroll.payroll_id — see the note above.
ALTER TABLE "TimeSheet"
    ADD COLUMN IF NOT EXISTS paid_in_payroll_id character varying NULL
        REFERENCES "Payroll"(payroll_id) ON DELETE SET NULL;

COMMENT ON COLUMN "TimeSheet".paid_in_payroll_id IS
    'The payroll run that paid these hours. NULL means unpaid. ON DELETE SET NULL so deleting a payroll releases its timesheets for repayment rather than double-paying them. Mirrors LeaveRequest.paid_in_payroll_id (migration 008).';

-- Supports the "has this been paid?" filter on every payroll generation.
CREATE INDEX IF NOT EXISTS timesheet_paid_in_payroll_idx
    ON "TimeSheet" (paid_in_payroll_id)
    WHERE paid_in_payroll_id IS NOT NULL;

COMMIT;


-- ══════════════════════ STEP 3 — back-fill history ══════════════════════
-- Stamp timesheets that a PAST payroll already paid, so the first run after this
-- migration does not pay them again.
--
-- Matched on employee and date falling inside the payroll's period, which is
-- exactly how the engine selected them. Where periods overlap, the EARLIEST run
-- wins — it is the one that actually paid first.
--
-- No-op on a database that has never run payroll. Safe to re-run: the WHERE
-- clause skips anything already stamped.

BEGIN;

WITH first_payer AS (
    SELECT DISTINCT ON (ts.timesheet_id)
           ts.timesheet_id,
           p.payroll_id
    FROM   "TimeSheet" ts
    JOIN   "Payroll"   p
      ON   p.business_id  = ts.business_id
     AND   ts.date       >= p.period_start
     AND   ts.date       <= p.period_end
    WHERE  ts.status              = 'approved'
      AND  ts.paid_in_payroll_id IS NULL
    ORDER BY ts.timesheet_id, p.period_start, p.created_at
)
UPDATE "TimeSheet" ts
SET    paid_in_payroll_id = fp.payroll_id
FROM   first_payer fp
WHERE  ts.timesheet_id = fp.timesheet_id;

COMMIT;


-- ══════════════════════ STEP 4 — verify ══════════════════════
-- EXPECTED: column_present 1, is_nullable YES, fk_on_delete n (SET NULL),
--           index_present 1
--           unpaid_approved should equal the number of approved timesheets NOT
--           covered by any existing payroll period.

SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name   = 'TimeSheet'
      AND column_name  = 'paid_in_payroll_id')                           AS column_present,
  (SELECT is_nullable FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name   = 'TimeSheet'
      AND column_name  = 'paid_in_payroll_id')                           AS is_nullable,
  (SELECT confdeltype FROM pg_constraint
    WHERE conrelid = '"TimeSheet"'::regclass
      AND contype  = 'f'
      AND conkey   = ARRAY[(SELECT attnum FROM pg_attribute
                             WHERE attrelid = '"TimeSheet"'::regclass
                               AND attname  = 'paid_in_payroll_id')])    AS fk_on_delete,
  (SELECT count(*) FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename  = 'TimeSheet'
      AND indexname  = 'timesheet_paid_in_payroll_idx')                  AS index_present,
  (SELECT count(*) FROM "TimeSheet"
    WHERE status = 'approved' AND paid_in_payroll_id IS NULL)            AS unpaid_approved,
  (SELECT count(*) FROM "TimeSheet"
    WHERE paid_in_payroll_id IS NOT NULL)                                AS stamped_rows;


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- DROP INDEX IF EXISTS timesheet_paid_in_payroll_idx;
-- ALTER TABLE "TimeSheet" DROP COLUMN IF EXISTS paid_in_payroll_id;
--
-- Dropping this column reopens the overlapping-period double-payment hole, and
-- discards the back-fill — re-running STEP 3 afterwards would rebuild it from
-- the payroll periods, but any manual correction to a stamp would be lost.
-- ============================================================================
