-- ============================================================================
-- MIGRATION 035 — Add manager notification preference columns to Business table
-- ============================================================================
-- WHY
--   The "Manager Notification Settings" card on /owner/settings exposes 5
--   toggles for controlling whether managers receive notifications for:
--     1. Attendance clock events     (notify_managers_attendance — already exists)
--     2. Shift swap/transfer requests
--     3. Timesheet submissions
--     4. Leave requests
--     5. New team members joining
--
--   Toggles 2–5 were previously fan-out to UserNotificationPreference rows for
--   each currently-active manager. That approach has two fatal defects:
--
--     a. If no managers exist yet when the owner toggles, managerIds is []
--        so the upsert is skipped entirely, but a 200 OK is still returned.
--        On the next GET the missing rows default to true, so the switch
--        immediately snaps back in the UI despite the success toast.
--
--     b. Future managers never inherit the owner's policy; individual manager
--        changes corrupt the owner's global view.
--
--   Adding first-class columns on Business (matching notify_managers_attendance)
--   makes the setting atomic, business-scoped, manager-count-independent, and
--   trivially inherited by anyone who joins in the future.
--
-- SAFETY
--   ADD COLUMN IF NOT EXISTS — idempotent, additive. Safe to run against any
--   state of the database. Default true matches the legacy behaviour (all
--   manager notification types were enabled by default).
-- ============================================================================


-- ══════════════════════ STEP 1 — add columns ══════════════════════

ALTER TABLE "Business"
    ADD COLUMN IF NOT EXISTS notify_managers_shifts        BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS notify_managers_timesheets    BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS notify_managers_leave         BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS notify_managers_new_members   BOOLEAN NOT NULL DEFAULT true;

COMMENT ON COLUMN "Business".notify_managers_shifts IS
    'Owner toggle: allow managers to receive SHIFT_SWAP_REQUESTED notifications.';
COMMENT ON COLUMN "Business".notify_managers_timesheets IS
    'Owner toggle: allow managers to receive TIMESHEET_SUBMITTED notifications.';
COMMENT ON COLUMN "Business".notify_managers_leave IS
    'Owner toggle: allow managers to receive LEAVE_REQUESTED notifications.';
COMMENT ON COLUMN "Business".notify_managers_new_members IS
    'Owner toggle: allow managers to receive EMPLOYEE_JOINED notifications.';


-- ══════════════════════ STEP 2 — verification ══════════════════════
-- EXPECTED: all 4 rows should appear in the output below.

SELECT column_name, data_type, column_default, is_nullable
FROM information_schema.columns
WHERE table_name = 'Business'
  AND column_name IN (
      'notify_managers_attendance',
      'notify_managers_shifts',
      'notify_managers_timesheets',
      'notify_managers_leave',
      'notify_managers_new_members'
  )
ORDER BY column_name;


-- ══════════════════════ ROLLBACK ══════════════════════
-- ALTER TABLE "Business"
--     DROP COLUMN IF EXISTS notify_managers_shifts,
--     DROP COLUMN IF EXISTS notify_managers_timesheets,
--     DROP COLUMN IF EXISTS notify_managers_leave,
--     DROP COLUMN IF EXISTS notify_managers_new_members;
