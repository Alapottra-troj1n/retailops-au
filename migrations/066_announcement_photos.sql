-- ============================================================================
-- 066 — Photos on announcements (2026-11-20)
-- ============================================================================
--
-- An owner or manager can attach up to 4 photos to an announcement. Staff see
-- them when they open it; the sender sees them in the announcement details.
--
--   "StaffMessage".photo_paths   storage paths in the announcement-photos bucket,
--                                in the order they were added. Empty = no photos.
--   bucket announcement-photos   PRIVATE. The API signs a short-lived URL for
--                                each photo when someone allowed opens it.
--
-- Additive and idempotent. Until it is run, announcements work as before and
-- adding a photo says this migration is needed.
--
-- Rollback:
--   ALTER TABLE "StaffMessage" DROP COLUMN IF EXISTS photo_paths;
--   DELETE FROM storage.buckets WHERE id = 'announcement-photos';  -- once empty
-- ============================================================================

BEGIN;

ALTER TABLE "StaffMessage"
    ADD COLUMN IF NOT EXISTS photo_paths text[] NOT NULL DEFAULT '{}';

ALTER TABLE "StaffMessage" DROP CONSTRAINT IF EXISTS staff_message_photo_paths_max;
ALTER TABLE "StaffMessage"
    ADD CONSTRAINT staff_message_photo_paths_max CHECK (coalesce(array_length(photo_paths, 1), 0) <= 4);

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('announcement-photos', 'announcement-photos', false, 10485760, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
    SET public = false,
        file_size_limit = EXCLUDED.file_size_limit,
        allowed_mime_types = EXCLUDED.allowed_mime_types;

COMMIT;

-- Verify (expect: 1 row, then false):
--   SELECT column_name FROM information_schema.columns WHERE table_name = 'StaffMessage' AND column_name = 'photo_paths';
--   SELECT public FROM storage.buckets WHERE id = 'announcement-photos';
