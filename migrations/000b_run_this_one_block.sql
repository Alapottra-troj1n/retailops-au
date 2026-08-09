-- ============================================================================
-- PREFLIGHT — five small read-only queries. Run them ONE AT A TIME.
-- ============================================================================
-- Highlight a single query (from its SELECT to its semicolon) and press
-- Ctrl/Cmd+Enter. Paste each result back.
--
-- These replace an earlier single large query that failed with
-- "syntax error at end of input" — one oversized statement is easy to
-- part-select by accident. Each query below stands alone, and a failure in one
-- tells us something useful instead of losing the whole run.
-- ============================================================================


-- ══════════════ Q1 — column types ══════════════
-- The migrations assume `uuid` throughout. This says whether that holds.
-- A1: if AuditLog.after_value is not 'jsonb', migration 001's backfill and the
--     runtime fast path both need rewriting.

SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
        (table_name = 'AuditLog'           AND column_name IN ('after_value', 'record_id'))
     OR (table_name = 'Business'           AND column_name = 'business_id')
     OR (table_name = 'OrderCategory'      AND column_name = 'category_id')
     OR (table_name = 'Shift'              AND column_name = 'shift_id')
     OR (table_name = 'User'               AND column_name = 'user_id')
     OR (table_name = 'OrderGuideItem'     AND column_name = 'item_id')
     OR (table_name = 'DailyOrderTask'     AND column_name = 'shift_id')
     OR (table_name = 'ShiftChecklistItem' AND column_name = 'checklist_item_id')
  )
ORDER BY table_name, column_name;


-- ══════════════ Q2 — DailyOrderTask uniqueness ══════════════
-- Migration 003 has to replace whatever this returns.

SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename = 'DailyOrderTask';


-- ══════════════ Q3 — basic counts ══════════════
-- G1: if items_with_marker is 0, the [category_id:…] backfill pass in
--     migration 002 is dead code everywhere and gets removed.
-- H1: if businesses > 1, the shared join-code stopgap cannot stay.

SELECT
  (SELECT count(*) FROM "ShiftChecklistItem")                                              AS all_shift_items,
  (SELECT count(*) FROM "ShiftChecklistItem" WHERE instructions LIKE '%[category_id:%')    AS items_with_marker,
  (SELECT count(*) FROM "ShiftChecklistItem" WHERE task_text LIKE 'Order %')               AS order_prefixed_items,
  (SELECT count(*) FROM "ChecklistTemplateItem")                                           AS template_items,
  (SELECT count(*) FROM "Business")                                                        AS businesses;


-- ══════════════ Q4 — is backfill pass 1 viable? ══════════════
-- Separate because it touches ChecklistTemplateItem.order_category_id.
-- If this errors with "column does not exist", that IS the answer: pass 1
-- cannot work and migration 002 needs reworking. Say so and move on.

SELECT count(*)                   AS template_items,
       count(order_category_id)   AS with_order_category
FROM "ChecklistTemplateItem";


-- ══════════════ Q5 — ⭐ the deciding query ══════════════
-- Of the 21 ordering tasks with no matching category:
--   live_exposure = 0  -> no manual data fixing. Run 002 and the code change.
--   live_exposure > 0  -> those tasks need a category assigned by hand first.
--
-- Also returns:
--   truly_enforced  — compare against 75. Lower means tasks pointing at
--                     archived categories are unguarded too.
--   custom_named    — tasks not starting with 'Order ', invisible to every
--                     earlier count and completely unguarded.
--   duplicate_names — duplicate active category names, a separate bypass.

SELECT
  (SELECT count(*)
     FROM "ShiftChecklistItem" sci
     JOIN "Shift" s ON s.shift_id = sci.shift_id
    WHERE sci.task_text LIKE 'Order %'
      AND s.shift_date::date < CURRENT_DATE
      AND NOT EXISTS (SELECT 1 FROM "OrderCategory" oc
                       WHERE oc.business_id = sci.business_id
                         AND sci.task_text = 'Order ' || oc.category_name)
  ) AS unmatched_past_inert,

  (SELECT count(*)
     FROM "ShiftChecklistItem" sci
     JOIN "Shift" s ON s.shift_id = sci.shift_id
    WHERE sci.task_text LIKE 'Order %'
      AND s.shift_date::date >= CURRENT_DATE
      AND NOT EXISTS (SELECT 1 FROM "OrderCategory" oc
                       WHERE oc.business_id = sci.business_id
                         AND sci.task_text = 'Order ' || oc.category_name)
  ) AS live_exposure,

  (SELECT count(oc.category_id)
     FROM "ShiftChecklistItem" sci
     LEFT JOIN "OrderCategory" oc
            ON oc.business_id = sci.business_id
           AND sci.task_text = 'Order ' || oc.category_name
           AND oc.is_active = true
           AND oc.is_archived = false
    WHERE sci.task_text LIKE 'Order %'
  ) AS truly_enforced,

  (SELECT count(*)
     FROM "ShiftChecklistItem"
    WHERE instructions LIKE '%[category_id:%'
      AND task_text NOT LIKE 'Order %'
  ) AS custom_named_unguarded,

  (SELECT count(*) FROM (
      SELECT business_id, category_name
        FROM "OrderCategory"
       WHERE is_active = true AND is_archived = false
       GROUP BY business_id, category_name
      HAVING count(*) > 1
   ) dupes
  ) AS duplicate_category_names;


-- ══════════════ Q6 — ONLY if Q1 shows after_value = 'jsonb' ══════════════

SELECT count(*)                                                    AS total_order_reports,
       count(*) FILTER (WHERE after_value->>'shiftId' IS NOT NULL) AS reports_with_shift,
       min((after_value->>'date')::date)                           AS earliest_report,
       max((after_value->>'date')::date)                           AS latest_report
FROM "AuditLog"
WHERE table_name = 'OrderReport';
