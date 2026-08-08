-- ============================================================================
-- 003 — Shift-scope DailyOrderTask  (plan 3.4)
-- ============================================================================
-- WHY
--   The clock-out gate matches tasks with `.eq('shift_id', shiftId)`
--   (order-guide-engine.ts:242), but generateDailyOrderTasks always inserts
--   `shift_id: null` (:157). Only tasks created through the draft route ever
--   carry a shift, so whether an employee is blocked depends on whether they
--   happened to save a draft first.
--
--   DECISION (yours): tasks are SHIFT-SCOPED.
--
--   Once shift_id is populated, the existing unique constraint over
--   (business_id, item_id, order_date) becomes wrong: two shifts covering the
--   same item on the same day would collide. This migration widens it.
--
-- ASSUMPTIONS
--   * A unique constraint or index over (business_id, item_id, order_date)
--     exists. Confirm its name via 000_preflight_checks.sql section C — this
--     migration discovers it dynamically but you should know what it is dropping.
--   * PostgreSQL 15+ for NULLS NOT DISTINCT (Supabase is 15+). A pre-15
--     fallback is provided below.
--
-- ⚠️ ORDERING — this one is NOT safe to run early
--   Run this AFTER deploying the application change that stamps shift_id.
--   Between this migration and that deploy, the widened constraint permits
--   duplicate shift-less tasks that the old constraint prevented.
--
-- ROLLBACK
--   DROP INDEX IF EXISTS daily_order_task_unique_scoped;
--   CREATE UNIQUE INDEX daily_order_task_unique_legacy
--       ON "DailyOrderTask" (business_id, item_id, order_date);
--   -- NOTE: this fails if shift-scoped duplicates already exist. Deduplicate first.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Drop the old (business_id, item_id, order_date) uniqueness
-- ---------------------------------------------------------------------------
DO $$
DECLARE
    con_name text;
    idx_name text;
BEGIN
    -- As a table constraint
    SELECT con.conname INTO con_name
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'DailyOrderTask'
      AND con.contype = 'u'
      AND pg_get_constraintdef(con.oid) ILIKE '%business_id%item_id%order_date%';

    IF con_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE "DailyOrderTask" DROP CONSTRAINT %I', con_name);
        RAISE NOTICE 'Dropped constraint %', con_name;
    ELSE
        -- Or as a standalone unique index
        SELECT indexname INTO idx_name
        FROM pg_indexes
        WHERE tablename = 'DailyOrderTask'
          AND indexdef ILIKE '%UNIQUE%'
          AND indexdef ILIKE '%business_id%'
          AND indexdef ILIKE '%item_id%'
          AND indexdef ILIKE '%order_date%'
          AND indexdef NOT ILIKE '%shift_id%';

        IF idx_name IS NOT NULL THEN
            EXECUTE format('DROP INDEX %I', idx_name);
            RAISE NOTICE 'Dropped index %', idx_name;
        ELSE
            RAISE NOTICE 'No legacy uniqueness found over (business_id, item_id, order_date) — nothing to drop.';
        END IF;
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Add shift-aware uniqueness
-- ---------------------------------------------------------------------------
-- NULLS NOT DISTINCT keeps legacy shift-less rows unique among themselves,
-- preserving the old guarantee for pre-cutover data.
CREATE UNIQUE INDEX IF NOT EXISTS daily_order_task_unique_scoped
    ON "DailyOrderTask" (business_id, item_id, order_date, shift_id) NULLS NOT DISTINCT;

-- PostgreSQL 14 or older — use these two partial indexes instead of the above:
-- CREATE UNIQUE INDEX daily_order_task_unique_with_shift
--     ON "DailyOrderTask" (business_id, item_id, order_date, shift_id)
--     WHERE shift_id IS NOT NULL;
-- CREATE UNIQUE INDEX daily_order_task_unique_without_shift
--     ON "DailyOrderTask" (business_id, item_id, order_date)
--     WHERE shift_id IS NULL;

CREATE INDEX IF NOT EXISTS daily_order_task_shift_lookup_idx
    ON "DailyOrderTask" (business_id, order_date, shift_id);

COMMIT;


-- ============================================================================
-- NO BACKFILL — deliberate
-- ============================================================================
-- Historical DailyOrderTask rows keep shift_id = NULL. Reasons:
--
--   1. It is not reliably recoverable. A day may have had several shifts, and
--      nothing records which one did the ordering. Any backfill would be a
--      guess written into what doubles as a compliance record.
--   2. It does not matter. The gate only ever evaluates TODAY. Past rows are
--      never re-checked.
--   3. The exposure is one day wide: tasks generated before the cutover deploy
--      have no shift_id and so will not block that day's clock-out. Deploy at a
--      quiet time and the window is effectively nil.
--
-- If you would rather close even that window, run this AFTER deploying the
-- application change, to clear today's untouched shift-less tasks so they
-- regenerate with a shift:
--
--   DELETE FROM "DailyOrderTask"
--   WHERE shift_id IS NULL
--     AND order_date = CURRENT_DATE
--     AND order_status = 'pending'
--     AND current_stock_qty IS NULL;   -- only rows nobody has touched
--
-- Review the SELECT form first:
--   SELECT count(*) FROM "DailyOrderTask"
--   WHERE shift_id IS NULL AND order_date = CURRENT_DATE
--     AND order_status = 'pending' AND current_stock_qty IS NULL;


-- ============================================================================
-- REQUIRED APPLICATION CHANGES — this migration is INERT without them
-- ============================================================================
-- lib/order-guide-engine.ts :: generateDailyOrderTasks
--   1. Line ~157: `shift_id: null` -> `shift_id: shiftId ?? null`
--                 (the parameter is already accepted and currently ignored)
--   2. Lines ~167-172: the idempotency check filters `.is('shift_id', null)`.
--      It must match the shift being generated for, or every generation run
--      will re-create tasks for a shift that already has them.
-- ============================================================================
