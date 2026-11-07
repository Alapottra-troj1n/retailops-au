-- ============================================================================
-- 057 — How many clerk rows the Sales Entry form starts with
-- ============================================================================
--
-- A supermarket usually runs two registers, so the staff Sales Entry form
-- opens with two clerk rows; some venues run more. The owner sets the number
-- in Settings → Sales Entry (1 to 10). Blank rows are never submitted, so an
-- unused row costs nothing.
--
-- The app reads 2 when this column is missing, so it runs before and after.
-- Idempotent. Rollback:
--   ALTER TABLE "Business" DROP COLUMN IF EXISTS sales_entry_default_clerks;
-- ============================================================================

ALTER TABLE "Business"
    ADD COLUMN IF NOT EXISTS sales_entry_default_clerks integer NOT NULL DEFAULT 2;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'business_sales_entry_default_clerks_range'
    ) THEN
        ALTER TABLE "Business"
            ADD CONSTRAINT business_sales_entry_default_clerks_range
            CHECK (sales_entry_default_clerks BETWEEN 1 AND 10);
    END IF;
END $$;

COMMENT ON COLUMN "Business".sales_entry_default_clerks IS
    'How many clerk rows the staff Sales Entry form opens with (1-10, default 2).';

-- Verify:
--   SELECT business_name, sales_entry_default_clerks FROM "Business";
