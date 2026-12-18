-- ============================================================================
-- 069 — Timed tasks and monthly deadline tasks, done once per shop
-- ============================================================================
--
-- Task_Scheduling_Plan.md, phase 1. Agreed with the owner on 2026-12-17.
--
--   TIMED TASK    a template task with due times, e.g. a fridge check at the
--                 start of the day and at 12:00. One ShopTask per due time per
--                 day; every shift working at that time carries a copy that
--                 points at it.
--   MONTHLY TASK  a task on a Monthly template that has a window (from day X
--                 to day Y, due at a time). One ShopTask per month, carried
--                 over (overdue) until done.
--
-- Ticking any copy ticks the ShopTask and every copy, in one statement
-- (set_shop_task_status), so the ~25 routes and screens that read
-- ShiftChecklistItem keep showing the right status unchanged.
--
-- Times on ShopTask are `timestamp without time zone` in the BUSINESS's local
-- wall clock, exactly like Shift.start_time (lib/business-time.ts).
--
-- Additive and idempotent. Nothing changes for existing tasks: a template
-- item with no due_times and a Monthly template with no window behave as
-- before, and the application reads the new columns with select('*') so it
-- runs on a database that has not had this file yet.
--
-- Rollback:
--   DROP FUNCTION IF EXISTS public.set_shop_task_status(uuid, text, text, text, text, uuid, timestamptz);
--   DROP INDEX IF EXISTS shift_checklist_item_unique_template_item_occurrence;
--   CREATE UNIQUE INDEX IF NOT EXISTS shift_checklist_item_unique_template_item
--       ON "ShiftChecklistItem" (shift_id, source_item_id)
--       WHERE source_item_id IS NOT NULL AND order_category_id IS NULL;   -- fails if a shift holds two occurrences
--   ALTER TABLE "ShiftChecklistItem" DROP COLUMN IF EXISTS shop_task_id, DROP COLUMN IF EXISTS occurrence_key;
--   DROP TABLE IF EXISTS "ShopTask";
--   ALTER TABLE "ChecklistTemplateItem" DROP COLUMN IF EXISTS due_times, DROP COLUMN IF EXISTS remind_every_minutes;
--   ALTER TABLE "ChecklistTemplate" DROP COLUMN IF EXISTS window_start_day,
--     DROP COLUMN IF EXISTS window_due_day, DROP COLUMN IF EXISTS window_due_time;
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. What the owner sets in Task Management
-- ---------------------------------------------------------------------------

-- [{ "type": "shift_start" }, { "type": "clock", "time": "12:00" }]; NULL = no due time.
ALTER TABLE "ChecklistTemplateItem"
    ADD COLUMN IF NOT EXISTS due_times jsonb,
    ADD COLUMN IF NOT EXISTS remind_every_minutes integer NOT NULL DEFAULT 15;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'checklist_template_item_remind_every_range') THEN
        ALTER TABLE "ChecklistTemplateItem"
            ADD CONSTRAINT checklist_template_item_remind_every_range
            CHECK (remind_every_minutes BETWEEN 5 AND 240);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'checklist_template_item_due_times_array') THEN
        ALTER TABLE "ChecklistTemplateItem"
            ADD CONSTRAINT checklist_template_item_due_times_array
            CHECK (due_times IS NULL OR jsonb_typeof(due_times) = 'array');
    END IF;
END $$;

-- Monthly window: from day X to day Y (1–31; past the month's end = its last day), due at a time.
ALTER TABLE "ChecklistTemplate"
    ADD COLUMN IF NOT EXISTS window_start_day smallint,
    ADD COLUMN IF NOT EXISTS window_due_day smallint,
    ADD COLUMN IF NOT EXISTS window_due_time time;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'checklist_template_window_valid') THEN
        ALTER TABLE "ChecklistTemplate"
            ADD CONSTRAINT checklist_template_window_valid
            CHECK (
                (window_start_day IS NULL AND window_due_day IS NULL AND window_due_time IS NULL)
                OR (window_start_day BETWEEN 1 AND 31
                    AND window_due_day BETWEEN 1 AND 31
                    AND window_start_day <= window_due_day
                    AND window_due_time IS NOT NULL)
            );
    END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. The shared task: one per shop, per task, per due time
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "ShopTask" (
    shop_task_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id              uuid NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    -- No foreign key: the record of a done check outlives its template item.
    source_item_id           uuid NOT NULL,
    source_template_id       uuid,
    task_text                text NOT NULL,
    kind                     text NOT NULL CHECK (kind IN ('timed', 'monthly')),
    period_key               text NOT NULL,          -- 'YYYY-MM-DD' (timed) or 'YYYY-MM' (monthly)
    occurrence_key           text NOT NULL,          -- 'start', 'HH:MM' or 'month'
    opens_local              timestamp NOT NULL,     -- may be ticked from
    due_local                timestamp NOT NULL,
    overdue_local            timestamp NOT NULL,
    is_required              boolean NOT NULL DEFAULT false,
    remind_every_minutes     integer NOT NULL DEFAULT 15,
    status                   text NOT NULL DEFAULT 'pending'
                             CHECK (status IN ('pending', 'done', 'not_done', 'not_applicable')),
    reason                   text,
    late_reason              text,                   -- required when a timed task is ticked > 1 h late
    completed_by             uuid,
    completed_at             timestamptz,
    proof_image_url          text,
    compliance_submission_id uuid,
    last_reminded_at         timestamptz,
    overdue_alerted_at       timestamptz,
    final_alerted_at         timestamptz,
    created_at               timestamptz NOT NULL DEFAULT now(),
    updated_at               timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT shop_task_one_per_shop UNIQUE (business_id, source_item_id, period_key, occurrence_key)
);

CREATE INDEX IF NOT EXISTS shop_task_open_idx
    ON "ShopTask" (business_id, status, due_local);

ALTER TABLE "ShopTask" ENABLE ROW LEVEL SECURITY;

-- Everyone in the business may see a shared task (who did the fridge check,
-- and when). Writes go through the server's admin client only: there are no
-- insert / update / delete policies.
DROP POLICY IF EXISTS "ShopTask select" ON public."ShopTask";
CREATE POLICY "ShopTask select" ON public."ShopTask"
FOR SELECT TO authenticated
USING (business_id = (SELECT public.rls_business_id()));

-- ---------------------------------------------------------------------------
-- 3. Each shift's copy points at the shared task
-- ---------------------------------------------------------------------------

ALTER TABLE "ShiftChecklistItem"
    ADD COLUMN IF NOT EXISTS shop_task_id uuid REFERENCES "ShopTask"(shop_task_id) ON DELETE SET NULL,
    -- '<period_key> <occurrence_key>', e.g. '2026-12-17 12:00' or '2026-12 month'.
    -- Lets one shift hold the start-of-day and the 12:00 check of the same
    -- task, and last month's carried-over task next to this month's.
    ADD COLUMN IF NOT EXISTS occurrence_key text;

CREATE INDEX IF NOT EXISTS shift_checklist_item_shop_task_idx
    ON "ShiftChecklistItem" (shop_task_id) WHERE shop_task_id IS NOT NULL;

-- Migration 040's "one copy of each template task per shift" becomes "one
-- copy per task per occurrence". Rows without an occurrence key compare as
-- before, so existing data cannot violate it.
CREATE UNIQUE INDEX IF NOT EXISTS shift_checklist_item_unique_template_item_occurrence
    ON "ShiftChecklistItem" (shift_id, source_item_id, COALESCE(occurrence_key, ''))
    WHERE source_item_id IS NOT NULL AND order_category_id IS NULL;
DROP INDEX IF EXISTS shift_checklist_item_unique_template_item;

-- ---------------------------------------------------------------------------
-- 4. Tick once, ticked everywhere
-- ---------------------------------------------------------------------------
--
-- Sets the shared task and every shift copy in one statement. When
-- p_expected_status is given, the change only happens if the task is still in
-- that state: two people ticking at the same moment → the first wins and the
-- second gets no row back ("already done by …").
--
-- Server only (the API checks who may tick first): not callable by
-- signed-in users directly.

CREATE OR REPLACE FUNCTION public.set_shop_task_status(
    p_shop_task_id     uuid,
    p_expected_status  text,
    p_status           text,
    p_reason           text,
    p_late_reason      text,
    p_user_id          uuid,
    p_completed_at     timestamptz
)
RETURNS SETOF "ShopTask"
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_task "ShopTask";
BEGIN
    UPDATE "ShopTask"
       SET status       = p_status,
           reason       = CASE WHEN p_status = 'not_done' THEN p_reason ELSE NULL END,
           late_reason  = CASE WHEN p_status = 'pending' THEN NULL ELSE p_late_reason END,
           completed_by = CASE WHEN p_status = 'pending' THEN NULL ELSE p_user_id END,
           completed_at = CASE WHEN p_status = 'pending' THEN NULL ELSE COALESCE(p_completed_at, now()) END,
           updated_at   = now()
     WHERE shop_task_id = p_shop_task_id
       AND (p_expected_status IS NULL OR status = p_expected_status)
    RETURNING * INTO v_task;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    -- ShiftChecklistItem.status is the "ShiftChecklistItemStatus" enum; ShopTask.status is text.
    UPDATE "ShiftChecklistItem"
       SET status       = v_task.status::"ShiftChecklistItemStatus",
           reason       = v_task.reason,
           completed_by = v_task.completed_by,
           completed_at = v_task.completed_at,
           updated_at   = now()
     WHERE shop_task_id = p_shop_task_id;

    RETURN NEXT v_task;
END;
$$;

REVOKE ALL ON FUNCTION public.set_shop_task_status(uuid, text, text, text, text, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_shop_task_status(uuid, text, text, text, text, uuid, timestamptz) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_shop_task_status(uuid, text, text, text, text, uuid, timestamptz) TO service_role;

COMMIT;

-- Verify (expect 1, 2, 3, 1, 1):
--   SELECT count(*) FROM information_schema.tables WHERE table_name = 'ShopTask';
--   SELECT count(*) FROM information_schema.columns WHERE table_name = 'ShiftChecklistItem' AND column_name IN ('shop_task_id', 'occurrence_key');
--   SELECT count(*) FROM information_schema.columns WHERE table_name = 'ChecklistTemplate' AND column_name LIKE 'window_%';
--   SELECT count(*) FROM pg_indexes WHERE indexname = 'shift_checklist_item_unique_template_item_occurrence';
--   SELECT count(*) FROM pg_proc WHERE proname = 'set_shop_task_status';
