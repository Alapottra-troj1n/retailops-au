-- ============================================================================
-- MIGRATION 016 — let an employee be the confirmer of an order report
-- ============================================================================
-- WHY
--   `OrderReport.confirmed_by` was created by migration 001 as
--
--       confirmed_by uuid NULL REFERENCES "User"(user_id) ON DELETE SET NULL
--
--   and app/api/order-reports/route.ts writes `authUser.user_id` into it.
--
--   But `authUser.user_id` is the SUPABASE AUTH uid, not a "User" primary key,
--   and a plain employee has no "User" row at all — lib/auth.ts:174-186 resolves
--   employees from "Employee" and returns the auth uid as `user_id`. Only owners
--   and managers are carried in "User".
--
--   So every order an EMPLOYEE confirmed was rejected:
--
--       23503  insert or update on table "OrderReport" violates foreign key
--              constraint "OrderReport_confirmed_by_fkey"
--
--   PostgREST surfaced that as 409, and because the report write is fatal by
--   design (route.ts:234-240 — see 001's note on why) the request returned
--   "Could not save the order confirmation. Nothing has been recorded."
--
--   This is the same defect, for the same reason, as `VisitorLog.recorded_by`
--   — see migrations/README.md, "If you ran 004 before this correction".
--   Migration 001 was written before the code that writes employee
--   confirmations existed, and inherited the wrong assumption about identity.
--
-- WHAT IT COST
--   In this database, 10 of the 14 auth-linked employees have no "User" row,
--   and every one of the 19 non-null `confirmed_by` values belongs to a manager
--   or the owner. No employee confirmation has ever been recorded.
--
--   The damage does not stop at the error toast. The report write runs first
--   and is fatal, so nothing downstream ran either: `DailyOrderTask` drafts were
--   never cleaned up, `ShiftChecklistItem` was never marked done, and the owner
--   was never notified. And because verifyOrderingTaskCompleteness requires an
--   `OrderReport` row (lib/checklist-engine.ts:1111), the employee was then held
--   at clock-out for an order they had in fact placed.
--
-- WHY DROP RATHER THAN RE-POINT
--   `confirmed_by` holds an auth uid drawn from two different tables, so no
--   single foreign key in the public schema can describe it. Re-pointing it at
--   `auth.users(id)` would type-check but couples a tenant table to the auth
--   schema and inherits its delete semantics. The rest of the codebase already
--   resolves this column by looking in "User" and then falling back to
--   "Employee" (app/api/daily-orders/route.ts:335-368); this migration makes the
--   schema agree with that, and the matching read-side fallback is added to
--   app/api/order-reports/route.ts in the same change.
--
-- SAFETY
--   Additive in effect: dropping a constraint only ADMITS rows that were
--   previously rejected. Every existing row still satisfies the old rule, no
--   data is read or rewritten, and no index is touched. Idempotent.
--
-- ROLLBACK
--   Only safe once any employee-confirmed rows are removed, since they are
--   exactly the rows the constraint forbids:
--
--     DELETE FROM "OrderReport" r WHERE r.confirmed_by IS NOT NULL
--       AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u.user_id = r.confirmed_by);
--     ALTER TABLE "OrderReport" ADD CONSTRAINT "OrderReport_confirmed_by_fkey"
--       FOREIGN KEY (confirmed_by) REFERENCES "User"(user_id) ON DELETE SET NULL;
-- ============================================================================

BEGIN;

ALTER TABLE "OrderReport"
    DROP CONSTRAINT IF EXISTS "OrderReport_confirmed_by_fkey";

COMMENT ON COLUMN "OrderReport".confirmed_by IS
    'Supabase auth uid of whoever confirmed the order. Deliberately NOT a foreign key: '
    'owners and managers resolve against "User", plain employees against "Employee" '
    '(they have no "User" row). Resolve names by checking both, in that order.';

-- ---------------------------------------------------------------------------
-- Verify before committing
-- ---------------------------------------------------------------------------
-- Expect remaining_fk = 0. The other two counts are context, not a pass/fail:
-- they are 0 today and are what should start growing once the fix is deployed.
SELECT
    (SELECT count(*) FROM pg_constraint
      WHERE conrelid = '"OrderReport"'::regclass
        AND conname  = 'OrderReport_confirmed_by_fkey')            AS remaining_fk,
    (SELECT count(*) FROM "OrderReport" r
      WHERE r.confirmed_by IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "User" u
                         WHERE u.user_id = r.confirmed_by))        AS employee_confirmed_rows,
    (SELECT count(*) FROM "OrderReport"
      WHERE order_reference IS NOT NULL)                           AS rows_with_po_number;

COMMIT;
