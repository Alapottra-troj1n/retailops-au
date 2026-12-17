-- ============================================================================
-- 069b — set_shop_task_status: cast to the task status enum
-- ============================================================================
--
-- Found when testing in the browser (2026-12-17): ShiftChecklistItem.status is
-- the "ShiftChecklistItemStatus" enum, and 069's function wrote the ShopTask's
-- text status into it without a cast, so every tick of a shared check failed
-- ("column status is of type ShiftChecklistItemStatus but expression is of
-- type text"). 069 itself is corrected for fresh runs; this replaces the
-- function on databases that already ran it. Idempotent.
-- ============================================================================

BEGIN;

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
