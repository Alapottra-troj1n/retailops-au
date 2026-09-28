-- ============================================================================
-- 043 — Order history survives shift and category deletes
-- ============================================================================
--
-- ROSTER_AUDIT.md 5.11 / 9.14.
--
-- 1. DailyOrderTask.shift_id was ON DELETE CASCADE: deleting a shift deleted
--    the order records placed from it (order_status, order_reference, who
--    ordered). OrderReport and ComplianceSubmission already use SET NULL;
--    DailyOrderTask now does too. The row stays, unlinked from the shift.
--
-- 2. Deleting an order category that has history is now a SOFT delete
--    (is_archived = true, is_active = false) — see
--    app/api/order-categories/[id]/route.ts. The unique name index covered
--    archived rows as well, so a deleted (archived) "Veg" blocked creating a
--    new "Veg". Uniqueness now applies to non-archived categories only.
--
-- Safe for the code already deployed (it hard-deletes categories and never
-- relies on either rule): both changes only relax constraints. Idempotent.
--
-- Rollback:
--   ALTER TABLE "DailyOrderTask" DROP CONSTRAINT "DailyOrderTask_shift_id_fkey";
--   ALTER TABLE "DailyOrderTask" ADD CONSTRAINT "DailyOrderTask_shift_id_fkey"
--       FOREIGN KEY (shift_id) REFERENCES "Shift"(shift_id) ON UPDATE CASCADE ON DELETE CASCADE;
--   DROP INDEX IF EXISTS uq_order_category_name_business_active;
--   CREATE UNIQUE INDEX uq_order_category_name_business ON "OrderCategory" (business_id, category_name);
--     (fails if two categories now share a name — rename the archived one first)
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. DailyOrderTask.shift_id: CASCADE -> SET NULL
-- ---------------------------------------------------------------------------
ALTER TABLE "DailyOrderTask" DROP CONSTRAINT IF EXISTS "DailyOrderTask_shift_id_fkey";
ALTER TABLE "DailyOrderTask"
    ADD CONSTRAINT "DailyOrderTask_shift_id_fkey"
    FOREIGN KEY (shift_id) REFERENCES "Shift"(shift_id)
    ON UPDATE CASCADE ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- 2. Category names unique among non-archived categories only
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_order_category_name_business_active
    ON "OrderCategory" (business_id, category_name)
    WHERE is_archived = false;

-- It is a table CONSTRAINT (not a bare index), so it is dropped as one.
ALTER TABLE "OrderCategory" DROP CONSTRAINT IF EXISTS uq_order_category_name_business;
DROP INDEX IF EXISTS uq_order_category_name_business;

COMMIT;

-- ---------------------------------------------------------------------------
-- NOT applied here, on purpose — apply only AFTER the new code is live:
--
-- OrderReport.category_id is ON DELETE CASCADE, so a hard category delete
-- erases its order history. The new code never hard-deletes a category that
-- has reports. Making the FK RESTRICT would enforce that in the database, but
-- the OLD code deletes the category's products and tasks first and the
-- category last, so under RESTRICT it would fail half-way and leave a
-- category with no products. Once the old code is gone:
--
--   ALTER TABLE "OrderReport" DROP CONSTRAINT "OrderReport_category_id_fkey";
--   ALTER TABLE "OrderReport" ADD CONSTRAINT "OrderReport_category_id_fkey"
--       FOREIGN KEY (category_id) REFERENCES "OrderCategory"(category_id) ON DELETE RESTRICT;
-- ---------------------------------------------------------------------------

-- Check (run after):
-- SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'DailyOrderTask_shift_id_fkey';
--   -> ... ON UPDATE CASCADE ON DELETE SET NULL
-- SELECT indexdef FROM pg_indexes WHERE tablename = 'OrderCategory';
