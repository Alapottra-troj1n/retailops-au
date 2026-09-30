-- ============================================================================
-- 046 — Announcements: edit, remind, and remove from the sender's list
-- ============================================================================
--
-- Adds to "StaffMessage" (migration 045):
--   edited_at        set when a SENT announcement's wording is changed; staff see
--                    an "Edited" label, and a required acknowledgement is reset.
--   hidden_at        set when the sender deletes it from their list. Staff keep
--                    what they already received (the user's choice), so the row
--                    and its receipts stay; a scheduled one is also cancelled.
--   last_reminded_at set when "Remind" nudges people who have not read or
--                    acknowledged it; used to stop repeated nudges in a burst.
--
-- Additive and idempotent. Rollback:
--   ALTER TABLE "StaffMessage" DROP COLUMN IF EXISTS edited_at,
--     DROP COLUMN IF EXISTS hidden_at, DROP COLUMN IF EXISTS last_reminded_at;
-- ============================================================================

ALTER TABLE "StaffMessage"
    ADD COLUMN IF NOT EXISTS edited_at        timestamptz NULL,
    ADD COLUMN IF NOT EXISTS hidden_at        timestamptz NULL,
    ADD COLUMN IF NOT EXISTS last_reminded_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS staff_message_visible_idx
    ON "StaffMessage" (business_id, created_at DESC) WHERE hidden_at IS NULL;
