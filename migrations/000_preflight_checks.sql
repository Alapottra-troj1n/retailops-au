-- ============================================================================
-- 000 — PREFLIGHT CHECKS  (read-only, run this FIRST)
-- ============================================================================
-- Nothing here modifies data. Run each block and keep the output — migrations
-- 001–003 make assumptions that these queries confirm or refute.
--
-- I could not inspect your live schema when writing these migrations. Every
-- assumption below is derived from types/database.ts and the application code,
-- which may have drifted from the database.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- A. BLOCKING: is AuditLog.after_value actually jsonb?
-- ---------------------------------------------------------------------------
-- Batch 5 already shipped `.eq('after_value->>date', …)` in three code paths,
-- behind a FAIL-CLOSED clock-out gate. If this column is text rather than jsonb,
-- those queries error, the gate blocks, and NO EMPLOYEE CAN CLOCK OUT.
-- Run this before deploying that batch, never mind these migrations.

SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name = 'AuditLog' AND column_name IN ('after_value', 'before_value', 'record_id');
-- EXPECT: after_value = 'jsonb'.  If it is 'text' or 'json', STOP and tell me.

-- Functional smoke test of the same accessor:
SELECT record_id, after_value->>'date' AS report_date, after_value->>'shiftId' AS shift_id
FROM "AuditLog"
WHERE table_name = 'OrderReport'
LIMIT 5;
-- EXPECT: rows, with report_date populated. An error here = same STOP condition.


-- ---------------------------------------------------------------------------
-- B. Key column types — 001/002/003 assume `uuid` throughout
-- ---------------------------------------------------------------------------
SELECT c.table_name, c.column_name, c.data_type
FROM information_schema.columns c
WHERE (c.table_name, c.column_name) IN (
    ('Business',           'business_id'),
    ('OrderCategory',      'category_id'),
    ('OrderGuideItem',     'item_id'),
    ('Shift',              'shift_id'),
    ('User',               'user_id'),
    ('DailyOrderTask',     'shift_id'),
    ('ShiftChecklistItem', 'checklist_item_id'),
    ('AuditLog',           'record_id')
)
ORDER BY c.table_name, c.column_name;
-- If any of these is `text` instead of `uuid`, change the matching column type
-- in 001–003 before running them. AuditLog.record_id is especially likely to be
-- text, since it stores ids from many different tables — 001 casts it.


-- ---------------------------------------------------------------------------
-- C. Find the existing DailyOrderTask unique constraint (needed by 003)
-- ---------------------------------------------------------------------------
SELECT con.conname AS constraint_name,
       pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
JOIN pg_class rel ON rel.oid = con.conrelid
WHERE rel.relname = 'DailyOrderTask' AND con.contype IN ('u', 'p');

SELECT indexname, indexdef
FROM pg_indexes
WHERE tablename = 'DailyOrderTask';
-- EXPECT: something unique over (business_id, item_id, order_date).
-- 003 discovers it dynamically, but confirm it matches what you see here.


-- ---------------------------------------------------------------------------
-- D. How much data are we migrating?
-- ---------------------------------------------------------------------------
SELECT count(*) AS total_order_reports,
       count(*) FILTER (WHERE after_value->>'shiftId' IS NOT NULL) AS with_shift,
       min((after_value->>'date')::date) AS earliest,
       max((after_value->>'date')::date) AS latest
FROM "AuditLog"
WHERE table_name = 'OrderReport';

-- Reports whose category no longer exists — 001 SKIPS these (FK would fail).
SELECT count(*) AS orphaned_reports
FROM "AuditLog" a
WHERE a.table_name = 'OrderReport'
  AND NOT EXISTS (SELECT 1 FROM "OrderCategory" c WHERE c.category_id::text = a.record_id::text);

-- Existing shift-less order tasks (context for 003).
SELECT count(*) AS tasks_without_shift,
       count(*) FILTER (WHERE order_date >= CURRENT_DATE) AS current_or_future
FROM "DailyOrderTask"
WHERE shift_id IS NULL;


-- ---------------------------------------------------------------------------
-- E. Coverage check for 002's backfill
-- ---------------------------------------------------------------------------
-- How many ordering checklist items can be matched to a category by name?
-- Anything unmatched keeps relying on task-text parsing until fixed by hand.
SELECT count(*)                                              AS ordering_items_total,
       count(oc.category_id)                                 AS matchable_by_name,
       count(*) - count(oc.category_id)                      AS unmatched
FROM "ShiftChecklistItem" sci
LEFT JOIN "OrderCategory" oc
       ON oc.business_id = sci.business_id
      AND sci.task_text = 'Order ' || oc.category_name
WHERE sci.task_text LIKE 'Order %';

-- RESULT (recorded): total 96, matched 75, unmatched 21.
-- NOTE: this query UNDERCOUNTS the real exposure in two ways — see section F.


-- ---------------------------------------------------------------------------
-- F. Exposure breakdown — how many gates are actually not firing?
-- ---------------------------------------------------------------------------
-- Section E is looser than the runtime check in two ways:
--   1. It does not apply `is_active` / `is_archived`, which the runtime lookup
--      does (checklist-engine.ts:1109-1110). Some of the "75 matched" are
--      matched here but NOT at runtime.
--   2. It only looks at tasks starting with 'Order '. Custom template items
--      supply their own task text (checklist-engine.ts:233), and those are
--      invisible to both this query and the runtime check.

-- F1. Runtime-accurate match rate. Compare `truly_enforced` against E's 75 —
--     the difference is tasks pointing at archived or deactivated categories.
SELECT count(*)                        AS ordering_items_total,
       count(oc.category_id)           AS truly_enforced,
       count(*) - count(oc.category_id) AS gate_bypassed
FROM "ShiftChecklistItem" sci
LEFT JOIN "OrderCategory" oc
       ON oc.business_id = sci.business_id
      AND sci.task_text = 'Order ' || oc.category_name
      AND oc.is_active = true
      AND oc.is_archived = false
WHERE sci.task_text LIKE 'Order %';

-- F2. What ARE the 21? Grouped, with a likely cause.
SELECT sci.task_text,
       count(*) AS items,
       CASE
         WHEN EXISTS (SELECT 1 FROM "OrderCategory" c
                       WHERE c.business_id = sci.business_id
                         AND 'Order ' || c.category_name = sci.task_text)
           THEN 'category exists but is archived/inactive'
         WHEN sci.instructions LIKE '%[category_id:%'
           THEN 'category renamed or deleted — id still in instructions (002 CAN recover this)'
         ELSE 'no category link at all — needs manual attention'
       END AS likely_cause
FROM "ShiftChecklistItem" sci
WHERE sci.task_text LIKE 'Order %'
  AND NOT EXISTS (
        SELECT 1 FROM "OrderCategory" oc
        WHERE oc.business_id = sci.business_id
          AND sci.task_text = 'Order ' || oc.category_name
  )
GROUP BY sci.task_text, sci.business_id, sci.instructions
ORDER BY items DESC;

-- F3. The blind spot: CUSTOM-NAMED ordering tasks.
--     These carry a category marker but do not start with 'Order ', so the
--     runtime check never even recognises them as ordering tasks. Section E
--     could not see these at all. Every row is an unguarded clock-out gate.
SELECT sci.task_text,
       count(*) AS items
FROM "ShiftChecklistItem" sci
WHERE sci.instructions LIKE '%[category_id:%'
  AND sci.task_text NOT LIKE 'Order %'
GROUP BY sci.task_text
ORDER BY items DESC;

-- F4. Duplicate category names — a separate silent bypass.
--     verifyOrderingTaskCompleteness uses .maybeSingle() (checklist-engine.ts:1111).
--     If two active categories share a name, that call errors, `category` comes
--     back null, and the function returns `allowed: true`.
SELECT business_id, category_name, count(*) AS duplicates
FROM "OrderCategory"
WHERE is_active = true AND is_archived = false
GROUP BY business_id, category_name
HAVING count(*) > 1;

-- F5. How many of the unmatched can 002 actually recover?
--     RESULT (recorded): recoverable_by_002 = 0, needs_manual_fix = 21.
--     => the [category_id:…] marker rescues NONE of the unmatched items.
--     Section G works out why, and what that means for 002's backfill.
SELECT count(*) FILTER (WHERE instructions LIKE '%[category_id:%') AS recoverable_by_002,
       count(*) FILTER (WHERE instructions NOT LIKE '%[category_id:%'
                            OR instructions IS NULL)                AS needs_manual_fix
FROM "ShiftChecklistItem" sci
WHERE sci.task_text LIKE 'Order %'
  AND NOT EXISTS (
        SELECT 1 FROM "OrderCategory" oc
        WHERE oc.business_id = sci.business_id
          AND sci.task_text = 'Order ' || oc.category_name
  );


-- ---------------------------------------------------------------------------
-- G. Deciding 002's backfill strategy  (F5 returned recoverable = 0)
-- ---------------------------------------------------------------------------
-- The three questions below determine whether 002 ships as written, and what
-- has to happen to the 21 unlinked tasks.

-- G1. Does the [category_id:…] marker exist AT ALL?
--     If marked_items = 0, backfill pass 2 is inert everywhere and should be
--     dropped from 002 rather than left in as dead code.
SELECT count(*)                                                          AS all_items,
       count(*) FILTER (WHERE instructions LIKE '%[category_id:%')       AS marked_items,
       count(*) FILTER (WHERE task_text LIKE 'Order %')                  AS order_prefixed_items
FROM "ShiftChecklistItem";

-- G2. Is backfill pass 1 (the authoritative one) viable?
--     Pass 1 reads ChecklistTemplateItem.order_category_id via source_item_id.
--     If populated_order_category = 0, pass 1 recovers nothing either — and 002
--     would fall back entirely to name matching, which is what we are replacing.
SELECT count(*)                                                     AS template_items,
       count(order_category_id)                                     AS populated_order_category,
       count(*) FILTER (WHERE item_type = 'order')                  AS typed_as_order
FROM "ChecklistTemplateItem";

-- Same question from the shift side: can the 21 even reach a template row?
SELECT count(*)                          AS unmatched_items,
       count(sci.source_item_id)         AS have_source_item_id
FROM "ShiftChecklistItem" sci
WHERE sci.task_text LIKE 'Order %'
  AND NOT EXISTS (
        SELECT 1 FROM "OrderCategory" oc
        WHERE oc.business_id = sci.business_id
          AND sci.task_text = 'Order ' || oc.category_name
  );

-- G3. ⭐ THE DECIDING QUESTION — are the 21 on past or upcoming shifts?
--     The clock-out gate only ever evaluates the shift being clocked out of.
--     Tasks on shifts that already ended are inert: nobody will clock out of
--     them again, so an unguarded gate there has no live consequence.
--
--     If all 21 are historical  -> no manual data fix needed. Prevent new ones.
--     If any are today/future   -> those specific tasks need a category
--                                  assigned by hand before the code change.
SELECT CASE
         WHEN s.shift_date::date <  CURRENT_DATE THEN 'past (inert)'
         WHEN s.shift_date::date =  CURRENT_DATE THEN 'TODAY — live exposure'
         ELSE                                         'future — live exposure'
       END                     AS shift_window,
       count(*)                AS items,
       min(s.shift_date::date) AS earliest,
       max(s.shift_date::date) AS latest
FROM "ShiftChecklistItem" sci
JOIN "Shift" s ON s.shift_id = sci.shift_id
WHERE sci.task_text LIKE 'Order %'
  AND NOT EXISTS (
        SELECT 1 FROM "OrderCategory" oc
        WHERE oc.business_id = sci.business_id
          AND sci.task_text = 'Order ' || oc.category_name
  )
GROUP BY 1
ORDER BY 1;

-- G4. If G3 shows live exposure, this lists the individual tasks to fix,
--     with the closest-matching category name as a starting suggestion.
SELECT sci.checklist_item_id,
       sci.business_id,
       s.shift_date::date AS shift_date,
       sci.task_text,
       sci.status,
       (SELECT oc.category_name
          FROM "OrderCategory" oc
         WHERE oc.business_id = sci.business_id
           AND oc.is_active AND NOT oc.is_archived
         ORDER BY similarity(oc.category_name, replace(sci.task_text, 'Order ', '')) DESC
         LIMIT 1)          AS closest_category_guess
FROM "ShiftChecklistItem" sci
JOIN "Shift" s ON s.shift_id = sci.shift_id
WHERE sci.task_text LIKE 'Order %'
  AND s.shift_date::date >= CURRENT_DATE
  AND NOT EXISTS (
        SELECT 1 FROM "OrderCategory" oc
        WHERE oc.business_id = sci.business_id
          AND sci.task_text = 'Order ' || oc.category_name
  )
ORDER BY s.shift_date, sci.task_text;
-- NOTE: closest_category_guess needs the pg_trgm extension:
--   CREATE EXTENSION IF NOT EXISTS pg_trgm;
-- If you would rather not install it, delete that subquery — the rest works.
