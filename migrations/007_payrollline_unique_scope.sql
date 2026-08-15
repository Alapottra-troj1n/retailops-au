-- ============================================================================
-- MIGRATION 007 — PayrollLine unique constraint scope
-- ============================================================================
-- WHY
--   `PayrollLine` carries:
--
--       payrollline_employee_id_key  UNIQUE (employee_id)
--
--   on employee_id ALONE. That permits an employee to appear in exactly one
--   payroll line for all time. The first pay run succeeds; the second one for
--   the same person fails with a unique violation.
--
--   Payroll is therefore a one-shot operation per employee, which is not a
--   defect anyone could find by reading the application code — the constraint
--   only exists in the database.
--
-- EVIDENCE (measured against production, 15 Aug 2026)
--   Payroll rows           1     period 10-23 June 2026, status 'paid'
--   PayrollLine rows       0     <- the run produced no lines at all
--
--   That orphan is the failure already having happened: a payroll marked paid,
--   containing nobody, sitting unnoticed for two months.
--
-- SAFETY
--   `PayrollLine` holds ZERO rows, so there is nothing to conflict and nothing
--   to back-fill. Corrective and additive; no data is touched.
--
--   The new index is what the application needs anyway: one line per employee
--   PER PAYROLL RUN.
--
-- ⚠️ Re-verify the row count before running. If PayrollLine is no longer empty,
--   STOP — duplicates would have to be resolved before the new index can be
--   created, and the old constraint means duplicates cannot exist yet, so a
--   non-zero count means something else changed.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: existing_rows 0, old_constraint 1

SELECT
  (SELECT count(*) FROM "PayrollLine")                                   AS existing_rows,
  (SELECT count(*) FROM pg_constraint
    WHERE conrelid = '"PayrollLine"'::regclass
      AND conname  = 'payrollline_employee_id_key')                      AS old_constraint;


-- ══════════════════════ STEP 2 — swap the constraint ══════════════════════

BEGIN;

-- Drop the over-tight rule. IF EXISTS so the migration is idempotent.
ALTER TABLE "PayrollLine"
    DROP CONSTRAINT IF EXISTS payrollline_employee_id_key;

-- One line per employee per payroll run — the intended rule.
CREATE UNIQUE INDEX IF NOT EXISTS payrollline_payroll_employee_unique
    ON "PayrollLine" (payroll_id, employee_id);

COMMENT ON INDEX payrollline_payroll_employee_unique IS
    'One line per employee per payroll run. Replaces UNIQUE(employee_id), which allowed an employee to be paid exactly once ever.';

COMMIT;


-- ══════════════════════ STEP 3 — verify ══════════════════════
-- EXPECTED:
--   old_constraint_gone   0   <- the standalone employee_id unique is gone
--   scoped_index_present  1   <- (payroll_id, employee_id) exists

SELECT
  (SELECT count(*) FROM pg_constraint
    WHERE conrelid = '"PayrollLine"'::regclass
      AND conname  = 'payrollline_employee_id_key')                      AS old_constraint_gone,
  (SELECT count(*) FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename  = 'PayrollLine'
      AND indexname  = 'payrollline_payroll_employee_unique')            AS scoped_index_present;


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- DROP INDEX IF EXISTS payrollline_payroll_employee_unique;
-- ALTER TABLE "PayrollLine" ADD CONSTRAINT payrollline_employee_id_key UNIQUE (employee_id);
--
-- Restoring the old constraint re-imposes the one-payroll-per-employee limit.
-- Only do so if something depends on it, which nothing in the application does.
-- ============================================================================
