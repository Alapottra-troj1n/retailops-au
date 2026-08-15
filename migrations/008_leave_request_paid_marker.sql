-- ============================================================================
-- MIGRATION 008 — LeaveRequest paid marker
-- ============================================================================
-- WHY
--   Leave payment is not idempotent. `generatePayroll` pays approved leave and
--   increments `LeaveBalance.taken_hours`, but nothing records that a given
--   LeaveRequest has already been paid.
--
--   Delete a payroll and regenerate it and the same leave is paid a SECOND time,
--   because the deduction from the deleted run was never reversed and the
--   request still looks unpaid.
--
--   This is the same hole that migration-free work already closed for accrual
--   (`LeaveBalance.last_accrual_at`, batch 15 / 8B.7). Accrual is now safe to
--   re-run; leave payment is not.
--
-- WHY `ON DELETE SET NULL` IS THE POINT
--   Deleting a payroll should RELEASE its leave for repayment — that is the
--   correct semantics, and it makes delete-then-regenerate do the right thing in
--   both directions rather than double-paying.
--
-- SAFETY
--   Additive. `LeaveRequest` holds ZERO rows (leave has never been used in
--   production), so there is nothing to back-fill and nothing can break.
--
--   Nullable by design: existing and future leave is unpaid until a payroll
--   stamps it.
--
-- 📌 COLUMN TYPE — measured, not assumed.
--   `Payroll.payroll_id` is `character varying`, NOT uuid, despite
--   `types/database.ts` declaring it `string` and `generatePayroll` filling it
--   with `crypto.randomUUID()`. The first draft of this file used uuid and was
--   rejected outright:
--
--     42804: foreign key constraint cannot be implemented
--     DETAIL: Key columns "paid_in_payroll_id" and "payroll_id" are of
--             incompatible types: uuid and character varying.
--
--   Corrected in place because that attempt FAILED ATOMICALLY — no column, no
--   index, nothing to disagree with. The "never edit a migration once it may
--   have been run" rule from 004 applies to migrations that ran; this one did
--   not.
--
--   Several id columns in this schema are varchar rather than uuid
--   (`employee_id` throughout, `payroll_id`). Check the live type before
--   writing a foreign key against any of them.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: leave_rows 0, column_exists 0

SELECT
  (SELECT count(*) FROM "LeaveRequest")                                  AS leave_rows,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name   = 'LeaveRequest'
      AND column_name  = 'paid_in_payroll_id')                           AS column_exists;


-- ══════════════════════ STEP 2 — add the marker ══════════════════════

BEGIN;

-- character varying to match Payroll.payroll_id — see the note above.
ALTER TABLE "LeaveRequest"
    ADD COLUMN IF NOT EXISTS paid_in_payroll_id character varying NULL
        REFERENCES "Payroll"(payroll_id) ON DELETE SET NULL;

COMMENT ON COLUMN "LeaveRequest".paid_in_payroll_id IS
    'The payroll run that paid this leave. NULL means unpaid. ON DELETE SET NULL so deleting a payroll releases its leave for repayment rather than double-paying it.';

-- Supports the "has this been paid?" filter on every payroll generation.
CREATE INDEX IF NOT EXISTS leaverequest_paid_in_payroll_idx
    ON "LeaveRequest" (paid_in_payroll_id)
    WHERE paid_in_payroll_id IS NOT NULL;

COMMIT;


-- ══════════════════════ STEP 3 — verify ══════════════════════
-- EXPECTED: column_present 1, is_nullable YES, fk_on_delete n (SET NULL), index_present 1

SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name   = 'LeaveRequest'
      AND column_name  = 'paid_in_payroll_id')                           AS column_present,
  (SELECT is_nullable FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name   = 'LeaveRequest'
      AND column_name  = 'paid_in_payroll_id')                           AS is_nullable,
  (SELECT confdeltype FROM pg_constraint
    WHERE conrelid = '"LeaveRequest"'::regclass
      AND contype  = 'f'
      AND conkey   = ARRAY[(SELECT attnum FROM pg_attribute
                             WHERE attrelid = '"LeaveRequest"'::regclass
                               AND attname  = 'paid_in_payroll_id')])    AS fk_on_delete,
  (SELECT count(*) FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename  = 'LeaveRequest'
      AND indexname  = 'leaverequest_paid_in_payroll_idx')               AS index_present;


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- DROP INDEX IF EXISTS leaverequest_paid_in_payroll_idx;
-- ALTER TABLE "LeaveRequest" DROP COLUMN IF EXISTS paid_in_payroll_id;
--
-- Safe while no payroll has stamped anything. Once leave has been paid, dropping
-- this column reopens the double-payment hole.
-- ============================================================================
