-- ============================================================================
-- 040 — Shift tasks remember where they came from (task re-sync)
-- ============================================================================
--
-- Shift tasks are a snapshot taken when the shift is created. Changing the
-- shift afterwards (new person, new day, new type, copy, swap) or changing
-- which templates a shift type gets never updated that snapshot — see
-- ROSTER_AUDIT.md §8.
--
-- The fix re-works out a shift's template tasks whenever those inputs change
-- (lib/checklist-engine.ts resyncShiftTasks). To do that safely it must know
-- which tasks it owns:
--
--   type_default  added because the template is a default for the shift type.
--                 Re-sync adds/removes these (pending only) as the shift changes.
--   manual        a manager attached this template to this one shift. Re-sync
--                 keeps the template, but still re-applies role rules.
--   adhoc         a task typed in by hand. Re-sync never touches it.
--
-- NULL is allowed and read as: no source_template_id -> adhoc, else type_default.
--
-- ShiftTaskOverride records what a manager decided for ONE shift, so re-sync
-- respects it even when no task row is left to show it:
--   removed_task       a template task the manager deleted from this shift
--                      (ref = task key, e.g. 'item:<uuid>' or 'cat:<uuid>')
--                      — re-sync must not put it back.
--   attached_template  a template the manager attached to this shift
--                      (ref = template_id) — kept even if role rules
--                      currently leave it with no tasks.
--
-- Unique indexes stop the same template task landing on a shift twice when two
-- re-syncs run at once (live data had 0 duplicates when this was written).
--
-- Also repairs order tasks that lost their category link (ROSTER_AUDIT.md 8.5):
-- the manual "assign template" route never set order_category_id, so 176 recent
-- order tasks only work while the category keeps its current name.
--
-- Additive and idempotent. Safe for the code already deployed: it never writes
-- attach_source, and the new table and indexes don't affect it.
--
-- Rollback:
--   DROP TABLE IF EXISTS "ShiftTaskOverride";
--   DROP INDEX IF EXISTS shift_checklist_item_unique_template_item;
--   DROP INDEX IF EXISTS shift_checklist_item_unique_order_category;
--   ALTER TABLE "ShiftChecklistItem" DROP COLUMN IF EXISTS attach_source;
--   (the order_category_id backfill is correct data and need not be undone)
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. attach_source
-- ---------------------------------------------------------------------------
ALTER TABLE "ShiftChecklistItem"
    ADD COLUMN IF NOT EXISTS attach_source text NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shift_checklist_item_attach_source_check') THEN
        ALTER TABLE "ShiftChecklistItem" ADD CONSTRAINT shift_checklist_item_attach_source_check
            CHECK (attach_source IS NULL OR attach_source IN ('type_default', 'manual', 'adhoc'));
    END IF;
END $$;

COMMENT ON COLUMN "ShiftChecklistItem".attach_source IS
    'Why this task is on the shift: type_default (shift-type template), manual (template attached to this shift), adhoc (typed by hand). NULL = legacy, inferred from source_template_id.';

-- Backfill.
-- a) Hand-typed tasks.
UPDATE "ShiftChecklistItem"
SET attach_source = 'adhoc'
WHERE attach_source IS NULL AND source_template_id IS NULL;

-- b) The template is currently a default for the shift's type.
UPDATE "ShiftChecklistItem" sci
SET attach_source = 'type_default'
FROM "Shift" s, "ShiftTypeTemplateDefault" d
WHERE sci.attach_source IS NULL
  AND s.shift_id = sci.shift_id
  AND d.business_id = s.business_id
  AND d.shift_type = lower(s.shift_type)
  AND d.template_id = sci.source_template_id;

-- c) Everything else carrying a template: treat as attached by hand, so re-sync
--    KEEPS it. Some of these are really stale defaults (a mapping removed since)
--    or clones made by the old roster copy; erring towards keeping them means
--    nothing a manager chose is ever deleted. Stale ones can be removed by hand.
UPDATE "ShiftChecklistItem"
SET attach_source = 'manual'
WHERE attach_source IS NULL AND source_template_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Repair order tasks missing their category link (same as 002 pass 2)
-- ---------------------------------------------------------------------------
UPDATE "ShiftChecklistItem" sci
SET order_category_id = oc.category_id
FROM "OrderCategory" oc
WHERE sci.order_category_id IS NULL
  AND sci.business_id = oc.business_id
  AND sci.instructions LIKE '%[category_id:' || oc.category_id::text || ']%';

-- ---------------------------------------------------------------------------
-- 3. One copy of each template task per shift
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS shift_checklist_item_unique_template_item
    ON "ShiftChecklistItem" (shift_id, source_item_id)
    WHERE source_item_id IS NOT NULL AND order_category_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS shift_checklist_item_unique_order_category
    ON "ShiftChecklistItem" (shift_id, order_category_id)
    WHERE order_category_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. Per-shift decisions re-sync must respect
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "ShiftTaskOverride" (
    shift_id    uuid        NOT NULL REFERENCES "Shift"(shift_id) ON DELETE CASCADE,
    business_id uuid        NOT NULL,
    kind        text        NOT NULL CHECK (kind IN ('removed_task', 'attached_template')),
    ref         text        NOT NULL,
    created_by  uuid        NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (shift_id, kind, ref)
);

CREATE INDEX IF NOT EXISTS shift_task_override_business_idx ON "ShiftTaskOverride" (business_id);

ALTER TABLE "ShiftTaskOverride" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'ShiftTaskOverride' AND policyname = 'Business Isolation for ShiftTaskOverride') THEN
        CREATE POLICY "Business Isolation for ShiftTaskOverride" ON "ShiftTaskOverride"
            FOR ALL TO authenticated
            USING (business_id = get_user_business_id())
            WITH CHECK (business_id = get_user_business_id());
    END IF;
END $$;

-- Seed: every template currently attached by hand (from step 1c) is recorded,
-- so it survives even if role rules later leave it with no tasks.
INSERT INTO "ShiftTaskOverride" (shift_id, business_id, kind, ref)
SELECT DISTINCT sci.shift_id, sci.business_id, 'attached_template', sci.source_template_id::text
FROM "ShiftChecklistItem" sci
WHERE sci.attach_source = 'manual' AND sci.source_template_id IS NOT NULL
ON CONFLICT DO NOTHING;

COMMIT;

-- ---------------------------------------------------------------------------
-- Check (run after): expect 0 NULL attach_source, and few or no ordering
-- tasks without a category on upcoming shifts.
-- ---------------------------------------------------------------------------
-- SELECT attach_source, count(*) FROM "ShiftChecklistItem" GROUP BY 1;
-- SELECT count(*) FROM "ShiftChecklistItem" c
--   JOIN "ChecklistTemplate" t ON t.template_id = c.source_template_id
--   JOIN "Shift" s ON s.shift_id = c.shift_id
--  WHERE t.category = 'ordering' AND c.order_category_id IS NULL
--    AND s.shift_date::date >= current_date;
