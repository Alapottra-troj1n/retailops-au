-- ============================================================================
-- 049 — Repeat reminders for unfinished shift tasks
-- ============================================================================
--
-- While a shift is under way and the person working it still has tasks left,
-- they are reminded every `task_reminder_interval_minutes` until the tasks are
-- done or the shift ends. The owner sets the interval in Settings; the default
-- is one hour. See lib/task-reminders.ts.
--
-- Sent by the existing shift-reminders cron (every 5 minutes), so no new
-- pg_cron job is needed.
--
-- Additive and idempotent. The application falls back to the same defaults
-- (on, 60 minutes) on a database that has not run this file.
-- Rollback:
--   ALTER TABLE "Business" DROP COLUMN IF EXISTS task_reminders_enabled,
--     DROP COLUMN IF EXISTS task_reminder_interval_minutes;
-- ============================================================================

ALTER TABLE "Business"
    ADD COLUMN IF NOT EXISTS task_reminders_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS task_reminder_interval_minutes integer NOT NULL DEFAULT 60;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'business_task_reminder_interval_range'
    ) THEN
        ALTER TABLE "Business"
            ADD CONSTRAINT business_task_reminder_interval_range
            CHECK (task_reminder_interval_minutes BETWEEN 15 AND 480);
    END IF;
END $$;
