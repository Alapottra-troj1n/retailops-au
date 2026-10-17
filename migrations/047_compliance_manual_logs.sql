-- ============================================================================
-- 047 — Compliance: manually entered logs
-- ============================================================================
--
-- An owner, a manager, or anyone holding "Compliance: Full access" can now add a
-- compliance log by hand from the History tab — a paper sheet typed up after the
-- fact, a reading taken while the app was down, a log someone forgot to submit.
--
-- For a manual log, submitted_at is WHEN THE READING WAS TAKEN (it may be in the
-- past), so the log lands on the right day in History, the date filters, the
-- CSV export and the overdue cron without any of them changing. The truth about
-- the entry itself is kept beside it:
--
--   is_manual      true for a log added by hand; false for every form submitted
--                  from a shift or the app, which is every row before this one.
--   entered_by     who typed it in. user_id stays the person whose reading it
--                  is, which may be someone else.
--   entered_at     when it was typed in (the real insert time).
--   manual_reason  why it was entered by hand — required by the API, shown in
--                  the log's detail view.
--
-- Additive and idempotent. Rollback:
--   ALTER TABLE "ComplianceSubmission" DROP COLUMN IF EXISTS is_manual,
--     DROP COLUMN IF EXISTS entered_by, DROP COLUMN IF EXISTS entered_at,
--     DROP COLUMN IF EXISTS manual_reason;
-- ============================================================================

ALTER TABLE "ComplianceSubmission"
    ADD COLUMN IF NOT EXISTS is_manual     boolean     NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS entered_by    uuid        NULL REFERENCES "User"(user_id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS entered_at    timestamptz NULL,
    ADD COLUMN IF NOT EXISTS manual_reason text        NULL;

CREATE INDEX IF NOT EXISTS compliance_submission_manual_idx
    ON "ComplianceSubmission" (business_id, submitted_at DESC) WHERE is_manual;
