-- ============================================================================
-- MIGRATION 002 — paste-and-run version for the Supabase SQL Editor
-- ============================================================================
-- Full reasoning lives in 002_shift_checklist_order_category.sql. This is the
-- same work, restructured for how the Supabase editor actually behaves:
--   * no BEGIN/COMMIT — the editor commits the batch anyway, so the
--     inspect-before-commit pattern does not survive; verification runs after
--   * every statement is idempotent, so re-running is harmless
--
-- Adds ONE nullable column and backfills it. Changes NO behaviour until the
-- application change lands. Nothing is dropped or overwritten.
--
-- Run STEP 1, then STEP 2, then STEP 3. Select each block and Ctrl/Cmd+Enter.
-- ============================================================================


-- ══════════════════════ STEP 1 — add the column ══════════════════════
-- Safe to re-run.

ALTER TABLE "ShiftChecklistItem"
    ADD COLUMN IF NOT EXISTS order_category_id uuid NULL
    REFERENCES "OrderCategory"(category_id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS shift_checklist_item_order_category_idx
    ON "ShiftChecklistItem" (order_category_id)
    WHERE order_category_id IS NOT NULL;

COMMENT ON COLUMN "ShiftChecklistItem".order_category_id IS
    'Order category this task belongs to. Replaces parsing the category name out of task_text.';


-- ══════════════════════ STEP 2 — backfill ══════════════════════
-- Three passes, most reliable first. Each only touches rows still unset, so
-- running the block twice changes nothing the second time.

-- Pass 1 — via the template item.
-- MEASURED: recovers 0 rows today (ChecklistTemplateItem.order_category_id is
-- populated on 0 of 63). Kept because it is the correct source if that ever
-- changes. Expect "UPDATE 0".
UPDATE "ShiftChecklistItem" sci
SET order_category_id = cti.order_category_id
FROM "ChecklistTemplateItem" cti
WHERE sci.source_item_id = cti.item_id
  AND cti.order_category_id IS NOT NULL
  AND sci.order_category_id IS NULL;

-- Pass 2 — via the [category_id:…] marker embedded in instructions.
-- MEASURED: this is the one that works. Expect roughly "UPDATE 54".
-- Survives category renames, which is the whole point.
UPDATE "ShiftChecklistItem" sci
SET order_category_id = oc.category_id
FROM "OrderCategory" oc
WHERE sci.order_category_id IS NULL
  AND sci.business_id = oc.business_id
  AND sci.instructions LIKE '%[category_id:' || oc.category_id::text || ']%';

-- Pass 3 — last resort, by task-name convention.
-- The same fragile match being replaced, used ONCE here to migrate, scoped to
-- the same business so it cannot link across tenants.
UPDATE "ShiftChecklistItem" sci
SET order_category_id = oc.category_id
FROM "OrderCategory" oc
WHERE sci.order_category_id IS NULL
  AND sci.business_id = oc.business_id
  AND sci.task_text = 'Order ' || oc.category_name;


-- ══════════════════════ STEP 3 — verify ══════════════════════
-- Run this and paste the result back.
--
-- EXPECTED, from the preflight measurements:
--   ordering_tasks          97
--   now_linked              76      <- was 76 enforced by fragile name matching
--   still_unlinked          21      <- known historical residue, all on ended shifts
--   unlinked_on_live_shifts  0      <- ⚠️ MUST BE 0. Anything else, stop and report.

SELECT
  (SELECT count(*) FROM "ShiftChecklistItem" WHERE task_text LIKE 'Order %')          AS ordering_tasks,
  (SELECT count(*) FROM "ShiftChecklistItem" WHERE order_category_id IS NOT NULL)     AS now_linked,
  (SELECT count(*) FROM "ShiftChecklistItem"
     WHERE task_text LIKE 'Order %' AND order_category_id IS NULL)                    AS still_unlinked,
  (SELECT count(*) FROM "ShiftChecklistItem" sci
     JOIN "Shift" s ON s.shift_id = sci.shift_id
    WHERE sci.task_text LIKE 'Order %'
      AND sci.order_category_id IS NULL
      AND s.shift_date::date >= CURRENT_DATE)                                         AS unlinked_on_live_shifts;


-- Optional — the individual leftovers, to confirm they match the known five.
-- EXPECTED: Order Bega - Dairy Products (11), Order Michelleno bread (3),
--           Order auspork before 2pm (3), Order bega (3),
--           Order Dairy - A2 Milk (Order with Metcash Frozen) (1)

SELECT sci.task_text, count(*) AS items, max(s.shift_date::date) AS latest_shift
FROM "ShiftChecklistItem" sci
LEFT JOIN "Shift" s ON s.shift_id = sci.shift_id
WHERE sci.task_text LIKE 'Order %'
  AND sci.order_category_id IS NULL
GROUP BY sci.task_text
ORDER BY items DESC;


-- ============================================================================
-- ROLLBACK, if needed
-- ============================================================================
-- DROP INDEX IF EXISTS shift_checklist_item_order_category_idx;
-- ALTER TABLE "ShiftChecklistItem" DROP COLUMN IF EXISTS order_category_id;
-- ============================================================================
