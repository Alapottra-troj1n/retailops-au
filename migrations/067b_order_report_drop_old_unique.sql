-- ============================================================================
-- 067b — Manual orders and task orders are separate records
-- STEP B — run ONLY AFTER the code that came with 067 is deployed
-- ============================================================================
--
-- Drops the old one-order-per-category index. From then on a manual order and a
-- task order of the same category can both exist on one shift and day
-- (order_report_unique_kind from 067 still allows only one of each kind).
--
-- ⚠️ Do not run this while the previous code is live. That code confirms orders
-- with an upsert on (business_id, category_id, order_date, shift_id); without
-- this index Postgres refuses it ("no unique or exclusion constraint matching
-- the ON CONFLICT specification") and EVERY order confirmation fails.
--
-- Requires 067 (step A) first.
--
-- Rollback (only possible while no category has both kinds on one shift/day):
--   CREATE UNIQUE INDEX order_report_unique_scoped
--       ON "OrderReport" (business_id, category_id, order_date, shift_id) NULLS NOT DISTINCT;
-- ============================================================================

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'OrderReport' AND indexname = 'order_report_unique_kind') THEN
        RAISE EXCEPTION '067 (step A) has not been run: order_report_unique_kind is missing';
    END IF;
END $$;

DROP INDEX IF EXISTS order_report_unique_scoped;

-- Verify (expect: only order_report_unique_kind):
--   SELECT indexname FROM pg_indexes
--    WHERE tablename = 'OrderReport' AND indexname LIKE 'order_report_unique%';
