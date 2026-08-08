-- ============================================================================
-- 002 — Add order_category_id to ShiftChecklistItem  (plan 3.3)
-- ============================================================================
-- WHY
--   The link between an ordering checklist task and its order category is
--   currently a STRING:
--       lib/checklist-engine.ts:1097  categoryName = task_text.substring(6)
--                                     -- "Order Fruit & Veg" -> "Fruit & Veg"
--       lib/checklist-engine.ts:1184  targetTaskText = 'Order ' || category_name
--
--   Consequences today:
--     * Renaming a category silently severs the link.
--     * Any task not starting with "Order " hits `if (!categoryName) return
--       { allowed: true }` and bypasses the clock-out gate entirely.
--
--   ChecklistTemplateItem ALREADY has order_category_id (types/database.ts:399).
--   It is simply never copied onto the shift item. This migration adds the
--   column and backfills it.
--
-- ── MEASURED AGAINST THE LIVE DATABASE ──────────────────────────────────────
--   Every assumption below has now been verified. Results:
--
--     Ordering tasks ("Order …")               97
--     … gate firing correctly                  76
--     … gate NOT firing                        21   <- what this migration fixes
--     Custom-named ordering tasks              0    <- no hidden blind spot
--     Duplicate active category names          0
--     LIVE exposure (today/future shifts)      0    <- ALL 21 ARE HISTORICAL
--
--   ⭐ Because live exposure is zero, NO MANUAL DATA FIXING IS NEEDED. The 21
--     unlinked tasks sit on shifts that have already ended; nobody clocks out of
--     them again. Run this migration and the code change; leave them as they are.
--
--   Backfill reach:
--     Items carrying the [category_id:] marker   54  (all of them ordering tasks)
--     Ordering tasks with NO marker              43
--     ChecklistTemplateItem.order_category_id     0 of 63 populated
--
--   ⚠️ PASS 1 RECOVERS NOTHING. The column exists but has never been populated,
--      so the "authoritative" backfill is a no-op today. It is kept because new
--      template items may populate it, but pass 2 is doing the real work.
--
--   The 21 unmatched are renamed or deleted categories. Their task names:
--     11 x  Order Bega - Dairy Products
--      3 x  Order Michelleno bread
--      3 x  Order auspork before 2pm
--      3 x  Order bega
--      1 x  Order Dairy - A2 Milk (Order with Metcash Frozen)
--   Supplier names, casing variants and instructions baked into the task text —
--   exactly the fragility a real foreign key removes.
--
-- CONFIRMED TYPES: business_id / category_id / shift_id / checklist_item_id are
--   all uuid, so the DDL below needs no adjustment.
-- ────────────────────────────────────────────────────────────────────────────
--
-- ASSUMPTIONS (now verified)
--   * ChecklistTemplateItem.order_category_id exists — CONFIRMED (but empty)
--   * ShiftChecklistItem.source_item_id references ChecklistTemplateItem.item_id
--
-- SAFETY
--   Additive. Adds one nullable column and populates it. No existing behaviour
--   changes until the application code is updated to join on it.
--
-- ROLLBACK
--   ALTER TABLE "ShiftChecklistItem" DROP COLUMN IF EXISTS order_category_id;
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. Guard: confirm the source column exists before relying on it
-- ---------------------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'ChecklistTemplateItem' AND column_name = 'order_category_id'
    ) THEN
        RAISE EXCEPTION
            'ChecklistTemplateItem.order_category_id does not exist. types/database.ts:399 says it should. Investigate before continuing.';
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Column
-- ---------------------------------------------------------------------------
ALTER TABLE "ShiftChecklistItem"
    ADD COLUMN IF NOT EXISTS order_category_id uuid NULL
    REFERENCES "OrderCategory"(category_id) ON DELETE SET NULL;

COMMENT ON COLUMN "ShiftChecklistItem".order_category_id IS
    'Order category this task belongs to. Replaces parsing the category name out of task_text.';

CREATE INDEX IF NOT EXISTS shift_checklist_item_order_category_idx
    ON "ShiftChecklistItem" (order_category_id) WHERE order_category_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Backfill — pass 1: via the template item
-- ---------------------------------------------------------------------------
-- MEASURED: recovers 0 rows today — ChecklistTemplateItem.order_category_id is
-- populated on 0 of 63 template items. Kept because it is the correct source of
-- truth if template items ever start carrying it, and because it costs nothing.
-- Pass 2 below is what actually does the work.
UPDATE "ShiftChecklistItem" sci
SET order_category_id = cti.order_category_id
FROM "ChecklistTemplateItem" cti
WHERE sci.source_item_id = cti.item_id
  AND cti.order_category_id IS NOT NULL
  AND sci.order_category_id IS NULL;

-- ---------------------------------------------------------------------------
-- 3. Backfill — pass 2: the [category_id:…] marker in instructions
--    ⭐ MEASURED: this is the pass that works — 54 items carry the marker,
--       every one of them an ordering task.
-- ---------------------------------------------------------------------------
-- copyTemplateTasksToShift embeds the category id in the instructions text
-- (checklist-engine.ts:243), and custom template items only match at :230 if
-- they carry the same marker — so it is present for BOTH default and
-- custom-named tasks.
--
-- This is the important pass. It is the only one that recovers CUSTOM-NAMED
-- ordering tasks, which are exactly the ones the runtime's
-- `task_text.startsWith('Order ')` check fails to recognise — so they are
-- currently unguarded at clock-out.
UPDATE "ShiftChecklistItem" sci
SET order_category_id = oc.category_id
FROM "OrderCategory" oc
WHERE sci.order_category_id IS NULL
  AND sci.business_id = oc.business_id
  AND sci.instructions LIKE '%[category_id:' || oc.category_id::text || ']%';

-- ---------------------------------------------------------------------------
-- 4. Backfill — pass 3: last resort, by task-text convention
-- ---------------------------------------------------------------------------
-- For anything the two passes above missed. This is the same fragile string
-- match we are replacing — used ONCE, here, to migrate, and scoped to the same
-- business so it cannot link across tenants.
UPDATE "ShiftChecklistItem" sci
SET order_category_id = oc.category_id
FROM "OrderCategory" oc
WHERE sci.order_category_id IS NULL
  AND sci.business_id = oc.business_id
  AND sci.task_text = 'Order ' || oc.category_name;

-- ---------------------------------------------------------------------------
-- 5. Report what could NOT be linked
-- ---------------------------------------------------------------------------
-- EXPECTED RESULT: 21 rows across 5 distinct task names, all on shifts that have
-- already ended. That is the known, accepted residue — no action needed. If this
-- returns anything with a recent shift date, stop and investigate.
SELECT sci.business_id,
       sci.task_text,
       count(*) AS affected_items
FROM "ShiftChecklistItem" sci
WHERE sci.order_category_id IS NULL
  AND (sci.task_text LIKE 'Order %' OR sci.instructions LIKE '%[category_id:%')
GROUP BY sci.business_id, sci.task_text
ORDER BY affected_items DESC;

-- ---------------------------------------------------------------------------
-- 6. Custom-named ordering tasks
-- ---------------------------------------------------------------------------
-- Tasks carrying a category marker but NOT starting with "Order " are invisible
-- to the runtime check, which returns `allowed: true` and lets staff tick them
-- complete without ordering.
--
-- MEASURED: 0 rows today. Good news — no hidden blind spot in current data.
-- Kept as a standing check, because task text is free-form and nothing stops a
-- manager creating one tomorrow. That is precisely what the foreign key prevents.
SELECT sci.business_id,
       sci.task_text,
       count(*) AS affected_items
FROM "ShiftChecklistItem" sci
WHERE sci.order_category_id IS NOT NULL
  AND sci.task_text NOT LIKE 'Order %'
GROUP BY sci.business_id, sci.task_text
ORDER BY affected_items DESC;

COMMIT;


-- ============================================================================
-- FOLLOW-UP APPLICATION CHANGES (not in this file)
-- ============================================================================
-- 1. copyTemplateTasksToShift  — copy order_category_id onto new shift items.
-- 2. duplicateChecklistsBulk   — carry it through roster copies.
-- 3. verifyOrderingTaskCompleteness / autoUpdateChecklistStatus — join on
--    order_category_id instead of parsing/reconstructing task_text.
-- 4. ONLY THEN tighten the fail-open early returns at checklist-engine.ts
--    :1093, :1101, :1113. Doing that before the column is populated would block
--    legitimate tasks whose text does not start with "Order ".
-- 5. types/database.ts — add order_category_id to the ShiftChecklistItem
--    interface and its Insert type.
