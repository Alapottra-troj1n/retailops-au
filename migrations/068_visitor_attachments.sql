-- ============================================================================
-- 068 — Photos on visitor records (2026-12-08)
-- ============================================================================
--
-- Staff can attach up to 4 photos when they record a visitor: a delivery
-- docket or invoice, a business card or work order, an ID card, or a page of a
-- paper visitor book. The AI reads them and fills in the Record a visitor form
-- (lib/visitor-extract.ts), like the sales receipt reader. The photos stay on
-- the record for 30 days and are then removed by the nightly photo clean-up
-- (/api/cron/cleanup-proofs); the typed details are kept.
--
--   "VisitorLog".attachment_paths      storage paths in the visitor-attachments
--                                      bucket, in the order they were added.
--                                      Empty = no photos.
--   "VisitorLog".attachments_purged_at set when the 30-day clean-up removed them.
--   bucket visitor-attachments         PRIVATE: an ID card or an invoice is
--                                      personal / commercial data. The API signs
--                                      a short-lived URL per view.
--
-- Additive and idempotent. Until it is run, recording visitors works as before;
-- saving one WITH photos fails with a message that this migration is needed.
--
-- Rollback:
--   ALTER TABLE "VisitorLog" DROP COLUMN IF EXISTS attachment_paths,
--                            DROP COLUMN IF EXISTS attachments_purged_at;
--   DELETE FROM storage.buckets WHERE id = 'visitor-attachments';  -- once empty
-- ============================================================================

BEGIN;

ALTER TABLE "VisitorLog"
    ADD COLUMN IF NOT EXISTS attachment_paths text[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS attachments_purged_at timestamptz NULL;

ALTER TABLE "VisitorLog" DROP CONSTRAINT IF EXISTS visitor_log_attachment_paths_max;
ALTER TABLE "VisitorLog"
    ADD CONSTRAINT visitor_log_attachment_paths_max CHECK (coalesce(array_length(attachment_paths, 1), 0) <= 4);

-- The clean-up looks for records that still have photos.
CREATE INDEX IF NOT EXISTS visitor_log_attachments_idx
    ON "VisitorLog" (created_at)
    WHERE attachment_paths <> '{}';

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('visitor-attachments', 'visitor-attachments', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
    SET public = false,
        file_size_limit = EXCLUDED.file_size_limit,
        allowed_mime_types = EXCLUDED.allowed_mime_types;

COMMIT;

-- Verify (expect: 2 rows, then false):
--   SELECT column_name FROM information_schema.columns
--    WHERE table_name = 'VisitorLog' AND column_name IN ('attachment_paths', 'attachments_purged_at');
--   SELECT public FROM storage.buckets WHERE id = 'visitor-attachments';
