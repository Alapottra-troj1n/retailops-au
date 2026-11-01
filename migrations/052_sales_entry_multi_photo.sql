-- ============================================================================
-- 052 — Sales Entry: more than one receipt photo
-- ============================================================================
--
-- The end-of-shift report and the safe-drop slip are often photographed
-- separately, and a long report may need two shots. A Sales Entry now takes
-- up to 4 photos, read together in one AI call.
--
--   ShiftSale.image_paths   every photo's path in the private "sales-dockets"
--                           bucket, in the order taken. image_path keeps the
--                           first, so everything that reads one photo (the
--                           owner's Sales page, the 051 CHECK) is unchanged.
--
-- The cleanup-proofs cron purges every path after 30 days, as for one photo.
-- The app degrades to one photo on a database without this column.
--
-- Additive and idempotent. Rollback:
--   ALTER TABLE "ShiftSale" DROP COLUMN IF EXISTS image_paths;
-- ============================================================================

ALTER TABLE "ShiftSale"
    ADD COLUMN IF NOT EXISTS image_paths text[];

-- Existing single-photo rows: carry the one path across.
UPDATE "ShiftSale"
   SET image_paths = ARRAY[image_path]
 WHERE image_paths IS NULL
   AND image_path IS NOT NULL;

COMMENT ON COLUMN "ShiftSale".image_paths IS
    'All receipt photos for this entry (sales-dockets bucket), in order. image_path is the first.';

-- ── Verify ──────────────────────────────────────────────────────────────────
-- EXPECTED: 1, 0
SELECT
    (SELECT count(*) FROM information_schema.columns
      WHERE table_name = 'ShiftSale' AND column_name = 'image_paths')         AS image_paths_column,
    (SELECT count(*) FROM "ShiftSale"
      WHERE image_path IS NOT NULL AND image_paths IS NULL)                   AS rows_missing_paths;
