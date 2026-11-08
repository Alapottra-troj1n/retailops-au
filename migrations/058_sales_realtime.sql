-- ============================================================================
-- 058 — Live updates for staff Sales Entries on the owner's Sales page
-- ============================================================================
--
-- The owner's Sales page listens for ShiftSale changes (components/sales/
-- use-sales-live.ts), so a staff entry appears, waiting for approval, without
-- a reload. Supabase Realtime only sends changes for tables in the
-- supabase_realtime publication, and ShiftSale was never added.
--
-- Row Level Security still applies to what each subscriber receives.
-- Idempotent. Rollback:
--   ALTER PUBLICATION supabase_realtime DROP TABLE public."ShiftSale";
-- ============================================================================

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'ShiftSale'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public."ShiftSale";
    END IF;
END $$;

-- Verify:
--   SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' ORDER BY 1;
