-- ============================================================================
-- MIGRATION 001 — OrderReport table.  Paste-and-run for the Supabase SQL Editor.
-- ============================================================================
-- WHY
--   Order confirmations are currently stored as AuditLog rows with
--   table_name = 'OrderReport' and read back to decide whether a category's
--   order was placed. app/api/order-reports/route.ts:103 even says so:
--   "Save Report in AuditLog (acts as the permanent reports table)".
--
--   Audit logs are the first thing anyone prunes. Doing so would silently
--   un-complete historical orders and re-block staff at clock-out.
--
-- MEASURED against production before writing this:
--   AuditLog.after_value       jsonb          (backfill below is valid)
--   all key ids                uuid           (types below are correct)
--   Order report rows          28
--     … with a shiftId          27
--     … legacy, no shiftId       1
--   Businesses                  7             (RLS policy is essential)
--
-- RLS
--   Verified enabled and enforcing across the schema. The policy below is an
--   exact copy of the one on AuditLog / DailyOrderTask / OrderCategory. That
--   matters: app/api/attendance/me/route.ts reads this table through the
--   USER-scoped client, feeding a FAIL-CLOSED clock-out gate. A wrong policy
--   would block every employee on self-service clock-out.
--
-- SAFETY
--   Additive. Creates one table and copies data in. Nothing dropped, nothing
--   overwritten. No code reads this table until the matching deploy, so it is
--   safe to run ahead of shipping.
--
-- Run STEP 1, then 2, 3, 4. Select each block and Ctrl/Cmd+Enter.
-- ============================================================================


-- ══════════════════════ STEP 1 — table ══════════════════════

CREATE TABLE IF NOT EXISTS "OrderReport" (
    report_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id     uuid NOT NULL REFERENCES "Business"(business_id)      ON DELETE CASCADE,
    category_id     uuid NOT NULL REFERENCES "OrderCategory"(category_id) ON DELETE CASCADE,
    order_date      date NOT NULL,

    -- Nullable: 1 legacy report predates shift tracking, and a manager may
    -- confirm an order outside any shift.
    shift_id        uuid NULL REFERENCES "Shift"(shift_id) ON DELETE SET NULL,

    confirmed_by    uuid NULL REFERENCES "User"(user_id)   ON DELETE SET NULL,
    order_reference text NULL,
    total_quantity  numeric NULL,
    proof_image_url text NULL,

    -- Full historic payload (the `items` array) without forcing a line-item
    -- table in this migration.
    payload         jsonb NULL,

    confirmed_at    timestamptz NOT NULL DEFAULT now(),
    created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE "OrderReport" IS
    'Confirmed category order reports. Replaces reading AuditLog rows where table_name = ''OrderReport''.';


-- ══════════════════════ STEP 2 — indexes + RLS ══════════════════════

-- Primary read pattern: "is this category confirmed for this date?" — evaluated
-- on every clock-out.
CREATE INDEX IF NOT EXISTS order_report_lookup_idx
    ON "OrderReport" (business_id, category_id, order_date);

CREATE INDEX IF NOT EXISTS order_report_shift_idx
    ON "OrderReport" (shift_id) WHERE shift_id IS NOT NULL;

-- One report per category per date per shift. Two partial indexes because NULL
-- never equals NULL in a plain UNIQUE, so shift-less rows could otherwise
-- duplicate freely.
CREATE UNIQUE INDEX IF NOT EXISTS order_report_unique_with_shift
    ON "OrderReport" (business_id, category_id, order_date, shift_id)
    WHERE shift_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS order_report_unique_without_shift
    ON "OrderReport" (business_id, category_id, order_date)
    WHERE shift_id IS NULL;

-- RLS — identical in shape to AuditLog / DailyOrderTask / OrderCategory.
ALTER TABLE "OrderReport" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Business Isolation for OrderReport" ON "OrderReport";
CREATE POLICY "Business Isolation for OrderReport" ON "OrderReport"
    FOR ALL
    TO authenticated
    USING (business_id = get_user_business_id())
    WITH CHECK (business_id = get_user_business_id());


-- ══════════════════════ STEP 3 — backfill from AuditLog ══════════════════════
-- Defensive by design:
--   * skips reports whose category no longer exists (the FK would reject them)
--   * skips rows with no parsable date
--   * DISTINCT ON keeps the LATEST report per (business, category, date, shift),
--     matching the current "any matching report confirms it" semantics
--   * confirmed_by / shift_id resolve to NULL when they no longer exist, rather
--     than failing the whole migration
-- Safe to re-run: ON CONFLICT DO NOTHING against the unique indexes above.

INSERT INTO "OrderReport" (
    business_id, category_id, order_date, shift_id,
    confirmed_by, order_reference, total_quantity, proof_image_url,
    payload, confirmed_at
)
SELECT DISTINCT ON (
        a.business_id,
        a.record_id::uuid,
        (a.after_value->>'date')::date,
        NULLIF(a.after_value->>'shiftId', '')::uuid
    )
    a.business_id,
    a.record_id::uuid,
    (a.after_value->>'date')::date,
    (SELECT s.shift_id FROM "Shift" s
      WHERE s.shift_id = NULLIF(a.after_value->>'shiftId', '')::uuid),
    (SELECT u.user_id FROM "User" u WHERE u.user_id = a.changed_by),
    a.after_value->>'orderReference',
    NULLIF(a.after_value->>'totalQuantity', '')::numeric,
    a.after_value->>'proofImageUrl',
    a.after_value,
    a.changed_at
FROM "AuditLog" a
WHERE a.table_name = 'OrderReport'
  AND a.after_value->>'date' ~ '^\d{4}-\d{2}-\d{2}$'
  AND EXISTS (
        SELECT 1 FROM "OrderCategory" c
        WHERE c.category_id = a.record_id::uuid
          AND c.business_id = a.business_id
  )
ORDER BY
    a.business_id,
    a.record_id::uuid,
    (a.after_value->>'date')::date,
    NULLIF(a.after_value->>'shiftId', '')::uuid,
    a.changed_at DESC
ON CONFLICT DO NOTHING;


-- ══════════════════════ STEP 4 — verify ══════════════════════
-- Paste this result back.
--
-- EXPECTED:
--   source_reports    28   (or fewer if any category was deleted)
--   migrated          28
--   with_shift        27
--   without_shift      1   <- the known legacy row
--   orphaned_skipped   0   <- reports whose category no longer exists

SELECT
  (SELECT count(DISTINCT (a.business_id, a.record_id, a.after_value->>'date', a.after_value->>'shiftId'))
     FROM "AuditLog" a
    WHERE a.table_name = 'OrderReport'
      AND a.after_value->>'date' ~ '^\d{4}-\d{2}-\d{2}$')                       AS source_reports,
  (SELECT count(*) FROM "OrderReport")                                          AS migrated,
  (SELECT count(*) FROM "OrderReport" WHERE shift_id IS NOT NULL)               AS with_shift,
  (SELECT count(*) FROM "OrderReport" WHERE shift_id IS NULL)                   AS without_shift,
  (SELECT count(*) FROM "AuditLog" a
    WHERE a.table_name = 'OrderReport'
      AND NOT EXISTS (SELECT 1 FROM "OrderCategory" c
                       WHERE c.category_id = a.record_id::uuid
                         AND c.business_id = a.business_id))                    AS orphaned_skipped;


-- ══════════════════════ STEP 5 — index amendment (REQUIRED) ══════════════════════
--
-- ⚠️ RUN THIS TOO. Correcting my own STEP 2.
--
-- STEP 2 created two PARTIAL unique indexes to handle NULL shift_id. They are
-- correct as constraints, but PostgREST's upsert cannot use a partial index as
-- its conflict target — it needs a plain unique index over the exact columns.
-- The application confirms orders with an upsert (re-confirming a category
-- should update, not error), so without this the write fails with
-- "no unique or exclusion constraint matching the ON CONFLICT specification".
--
-- NULLS NOT DISTINCT makes NULL shift_ids compare equal, so this single index
-- enforces exactly what the two partial ones did.

DROP INDEX IF EXISTS order_report_unique_with_shift;
DROP INDEX IF EXISTS order_report_unique_without_shift;

CREATE UNIQUE INDEX IF NOT EXISTS order_report_unique_scoped
    ON "OrderReport" (business_id, category_id, order_date, shift_id) NULLS NOT DISTINCT;

-- Requires PostgreSQL 15+. If that errors with a syntax error near
-- "NULLS NOT DISTINCT", you are on 14 or older — stop, restore the two partial
-- indexes from STEP 2, and tell me: the application write needs a
-- check-then-insert instead of an upsert.

-- Confirm it exists:
SELECT indexname, indexdef FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'OrderReport'
ORDER BY indexname;


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- DROP TABLE IF EXISTS "OrderReport";
-- ============================================================================
