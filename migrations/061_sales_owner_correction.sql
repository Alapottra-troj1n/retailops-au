-- ============================================================================
-- 061 — Sales Entry: record when the owner corrected a staff member's figures
-- ============================================================================
--
-- Since 2026-11-13 the owner can correct a SENT-BACK staff sales entry and
-- approve it in one step ("Fix & approve"). Without a record of that, the
-- sale looked as if the employee had entered the corrected figures.
--
--   ShiftSale.corrected_by    who corrected it (auth.users, like migration 056)
--   ShiftSale.corrected_at    when
--   ShiftSale.corrected_from  the figures as the employee submitted them,
--                             {"cash_sales": 23.55, "eftpos_sales": 316.65}
--
-- Shown as "Corrected by owner" with the original figures on the Sales page,
-- the day details and the entry itself. The app works without this
-- migration (it then saves the correction without the note).
--
-- Additive and idempotent. Rollback:
--   ALTER TABLE "ShiftSale"
--     DROP COLUMN IF EXISTS corrected_by,
--     DROP COLUMN IF EXISTS corrected_at,
--     DROP COLUMN IF EXISTS corrected_from;
-- ============================================================================

ALTER TABLE "ShiftSale"
    ADD COLUMN IF NOT EXISTS corrected_by   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS corrected_at   timestamptz,
    ADD COLUMN IF NOT EXISTS corrected_from jsonb;

COMMENT ON COLUMN "ShiftSale".corrected_from IS
    'The figures as the employee submitted them, before the owner corrected and approved (migration 061).';

-- Verify (expect 3):
--   SELECT count(*) FROM information_schema.columns
--    WHERE table_name = 'ShiftSale' AND column_name IN ('corrected_by','corrected_at','corrected_from');
