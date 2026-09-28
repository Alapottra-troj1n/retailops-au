-- ============================================================================
-- 042 — Roster modules: keep shift history when an employee row is deleted,
--       and (commented) the missing compliance-overdue schedule
-- ============================================================================
--
-- NOT APPLIED. Review, then run by hand in the SQL editor.
--
-- 1. Shift.employee_id: ON DELETE CASCADE  ->  ON DELETE SET NULL
--    (ROSTER_AUDIT.md 5.13)
--
--    Checked on 2026-09-28 (SELECT on pg_constraint):
--      shift_employee_id_fkey  FOREIGN KEY (employee_id) REFERENCES "Employee"(employee_id)
--                              ON UPDATE CASCADE ON DELETE CASCADE
--
--    With CASCADE, deleting an Employee row deletes every shift they ever
--    worked — the roster history that attendance, timesheets and task
--    completion are read against. The app's hard-delete route happens to null
--    the column first, but any other path (a future route, a manual delete in
--    the dashboard) would wipe it. SET NULL keeps the shift as an unassigned
--    record. ON UPDATE CASCADE is kept as it was.
--
--    The app now also REFUSES to hard-delete anyone with work history (a
--    started shift, a timesheet, an attendance event or a payroll line) and
--    asks for deactivation instead (app/api/employees/[id]/route.ts).
--
--    Safe for the code currently live: the old hard-delete route unassigns
--    shifts itself before deleting the Employee row, so it never relies on the
--    cascade; nothing else deletes Employee rows. Shift.employee_id is already
--    nullable (unassigned shifts exist today).
--
--    Not changed here, for the record: "TimeSheet".employee_id and
--    "AttendanceLog".employee_id are also ON DELETE CASCADE. The hard-delete
--    refusal above protects them in the app; switching them to RESTRICT is a
--    separate decision (the old live code deletes TimeSheet rows explicitly
--    before the Employee row, so RESTRICT would not break it).
--
-- Idempotent: re-running replaces the constraint with the same definition.
-- ----------------------------------------------------------------------------

BEGIN;

ALTER TABLE "Shift" DROP CONSTRAINT IF EXISTS shift_employee_id_fkey;

ALTER TABLE "Shift"
    ADD CONSTRAINT shift_employee_id_fkey
    FOREIGN KEY (employee_id) REFERENCES "Employee"(employee_id)
    ON UPDATE CASCADE
    ON DELETE SET NULL
    NOT VALID;

-- Every existing row already satisfies the FK; validating separately avoids
-- holding a long lock while the whole table is checked.
ALTER TABLE "Shift" VALIDATE CONSTRAINT shift_employee_id_fkey;

COMMIT;

-- Verify:
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint
--    WHERE conname = 'shift_employee_id_fkey';
--   -- FOREIGN KEY (employee_id) REFERENCES "Employee"(employee_id) ON UPDATE CASCADE ON DELETE SET NULL


-- ============================================================================
-- 2. Compliance-overdue cron (ROSTER_AUDIT.md 9.26) — COMMENTED OUT
-- ============================================================================
--
-- /api/cron/compliance-overdue exists but was never scheduled in pg_cron
-- (cron.job on 2026-09-28 holds: sync-holidays, order-cutoff-reminder,
-- shift-reminders, daily-image-cleanup, generate-timesheets). The route
-- exports POST only and suggests an hourly cadence (it looks back 2 hours).
--
-- The statement below mirrors the shape of the existing jobs (net.http_post
-- with a Bearer header). Before running it:
--   * replace <CRON_SECRET> with the real secret — do NOT commit the real
--     value to this file. Note the existing jobs also embed the secret in
--     cron.job.command in plain text (ROSTER_AUDIT.md "Out of scope"); a
--     Vault-backed lookup (vault.decrypted_secrets) would avoid that;
--   * confirm the URL is the production deployment;
--   * run it once only (cron.schedule with an existing name replaces it).
--
-- SELECT cron.schedule(
--     'compliance-overdue-cron',
--     '5 * * * *',                -- hourly, at :05
--     $$
--     SELECT net.http_post(
--         url := 'https://au-payroll-system-prod.vercel.app/api/cron/compliance-overdue',
--         body := '{}'::jsonb,
--         headers := '{"Content-Type": "application/json", "Authorization": "Bearer <CRON_SECRET>"}'::jsonb
--     );
--     $$
-- );
--
-- Verify:
--   SELECT jobname, schedule FROM cron.job WHERE jobname = 'compliance-overdue-cron';
