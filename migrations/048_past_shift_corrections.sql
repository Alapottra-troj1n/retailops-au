-- ============================================================================
-- 048 — Past shift corrections: per-manager permission
-- ============================================================================
--
-- Shifts that have already happened can now be corrected after the fact — a
-- swap agreed on the day, someone who covered a shift nobody rostered, times
-- that were wrong. Every correction needs a reason and is written to the audit
-- log. See lib/past-shift-correction.ts for the rules.
--
-- The owner can always correct a past shift. A manager can only when the owner
-- has switched this on for them, on the employee's Access level panel — the
-- same place as "Can place liquor orders". It defaults to off, so nothing
-- changes for anyone until the owner decides.
--
-- Read fresh from this row on every correction (not from cached auth claims),
-- so revoking it takes effect on the manager's very next attempt.
--
-- Additive and idempotent. The application treats a missing column as false,
-- so owners can still correct past shifts on a database that has not run this.
-- Rollback:
--   ALTER TABLE "User" DROP COLUMN IF EXISTS can_edit_past_shifts;
-- ============================================================================

ALTER TABLE "User"
    ADD COLUMN IF NOT EXISTS can_edit_past_shifts boolean NOT NULL DEFAULT false;
