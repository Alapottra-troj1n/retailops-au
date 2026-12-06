-- ============================================================================
-- 067 — Manual orders and task orders are separate records (2026-12-06)
-- STEP A — safe to run now, before the new code is deployed
-- ============================================================================
--
-- One order per category per shift per day (order_report_unique_scoped, 001_RUN
-- step 5) meant: an employee places a MANUAL Fruit and Veg order, an admin then
-- adds a Fruit and Veg order TASK to the shift, the employee places that order,
-- and the task order silently REPLACES the manual one — items and manual flag
-- gone. Seen on the test store 2026-12-06.
--
-- The owner's decision: keep them separate. One manual order and one task order
-- per category per shift per day.
--
--   "OrderReport".is_manual   GENERATED from payload.manual (written by the
--                             confirmation since manual orders were built).
--                             No writer has to set it — old code included.
--   order_report_unique_kind  (business_id, category_id, order_date, shift_id,
--                             is_manual) NULLS NOT DISTINCT — the new code's
--                             upsert target.
--
-- STEP A keeps the old 4-column index, so nothing changes yet: the code that is
-- live now (which upserts on the 4 columns) keeps working, and the new code
-- falls back to the old behaviour while the old index is still there.
--
-- STEP B (067b_order_report_drop_old_unique.sql) drops the old index. Run it
-- only AFTER the new code is deployed: the old code's upsert needs that index
-- and would fail every order confirmation without it.
--
-- Requires PostgreSQL 15+ (NULLS NOT DISTINCT), as 001_RUN step 5 already did.
--
-- Rollback:
--   DROP INDEX IF EXISTS order_report_unique_kind;
--   ALTER TABLE "OrderReport" DROP COLUMN IF EXISTS is_manual;
-- ============================================================================

BEGIN;

ALTER TABLE "OrderReport"
    ADD COLUMN IF NOT EXISTS is_manual boolean
    GENERATED ALWAYS AS (coalesce(payload->>'manual' = 'true', false)) STORED;

CREATE UNIQUE INDEX IF NOT EXISTS order_report_unique_kind
    ON "OrderReport" (business_id, category_id, order_date, shift_id, is_manual) NULLS NOT DISTINCT;

COMMIT;

-- Verify (expect: is_manual column, and both indexes listed):
--   SELECT column_name, generation_expression FROM information_schema.columns
--    WHERE table_name = 'OrderReport' AND column_name = 'is_manual';
--   SELECT indexname FROM pg_indexes
--    WHERE tablename = 'OrderReport' AND indexname IN ('order_report_unique_scoped', 'order_report_unique_kind');
