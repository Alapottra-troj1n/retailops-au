-- ============================================================================
-- 065 — Training guides and notes: no practical length limit, rich text
-- ============================================================================
--
-- TrainingItem.steps held plain text up to 5,000 characters (migration 050).
-- Guides and notes are now written in a rich-text editor and stored as HTML
-- (cleaned on the server, lib/training-html.ts), and the owner asked for
-- "unlimited text". 2,000,000 characters (about 300 pages) is kept only as a
-- safety stop; images are links, not embedded data, so they cost almost none.
--
-- Checklists still store one plain line per tick box in the same column.
--
-- Idempotent. Rollback (only if no row is longer than 5,000):
--   ALTER TABLE "TrainingItem" DROP CONSTRAINT IF EXISTS "TrainingItem_steps_check";
--   ALTER TABLE "TrainingItem" ADD CONSTRAINT "TrainingItem_steps_check"
--       CHECK (steps IS NULL OR length(steps) <= 5000);
-- ============================================================================

BEGIN;

ALTER TABLE "TrainingItem" DROP CONSTRAINT IF EXISTS "TrainingItem_steps_check";
ALTER TABLE "TrainingItem" ADD CONSTRAINT "TrainingItem_steps_check"
    CHECK (steps IS NULL OR length(steps) <= 2000000);

COMMIT;
