-- ============================================================================
-- 001 — Create a real OrderReport table  (plan 3.1)
-- ============================================================================
-- WHY
--   Three code paths currently treat AuditLog as a primary data store, reading
--   rows where table_name = 'OrderReport' to decide whether a category's order
--   was confirmed:
--       lib/order-guide-engine.ts  (validateOrderCompletion)
--       lib/checklist-engine.ts    (verifyOrderingTaskCompleteness)
--       lib/checklist-engine.ts    (autoUpdateChecklistStatus)
--   app/api/order-reports/route.ts:103 even comments it as "acts as the
--   permanent reports table".
--
--   Audit logs are the first thing anyone prunes. Pruning them today would
--   silently un-complete historical orders and re-block clock-outs.
--
-- ASSUMPTIONS (confirm via 000_preflight_checks.sql section B)
--   * business_id / category_id / shift_id / user_id are `uuid`
--   * AuditLog.after_value is `jsonb`
--   * AuditLog.record_id holds the category_id (see order-reports/route.ts:107)
--
-- SAFETY
--   Additive only. Creates one table and copies data into it. Nothing is
--   dropped, and no existing code reads this table yet — migration 002 of the
--   application code does that. Safe to run ahead of the code deploy.
--
-- ROLLBACK
--   DROP TABLE IF EXISTS "OrderReport";
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "OrderReport" (
    report_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id     uuid NOT NULL REFERENCES "Business"(business_id)      ON DELETE CASCADE,
    category_id     uuid NOT NULL REFERENCES "OrderCategory"(category_id) ON DELETE CASCADE,
    order_date      date NOT NULL,

    -- Nullable: legacy reports predate shift scoping, and the plan's 3.4
    -- decision only applies shift scoping to NEW rows.
    shift_id        uuid NULL REFERENCES "Shift"(shift_id) ON DELETE SET NULL,

    confirmed_by    uuid NULL REFERENCES "User"(user_id)   ON DELETE SET NULL,
    order_reference text NULL,
    total_quantity  numeric NULL,
    proof_image_url text NULL,

    -- Retains the full historic payload (the `items` array) without forcing a
    -- line-item table in this migration.
    payload         jsonb NULL,

    confirmed_at    timestamptz NOT NULL DEFAULT now(),
    created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE "OrderReport" IS
    'Confirmed category order reports. Replaces reading AuditLog rows where table_name = ''OrderReport''.';

-- ---------------------------------------------------------------------------
-- 2. Indexes
-- ---------------------------------------------------------------------------
-- Primary read pattern: "is this category confirmed for this date/shift?" —
-- evaluated on every clock-out.
CREATE INDEX IF NOT EXISTS order_report_lookup_idx
    ON "OrderReport" (business_id, category_id, order_date);

CREATE INDEX IF NOT EXISTS order_report_shift_idx
    ON "OrderReport" (shift_id) WHERE shift_id IS NOT NULL;

-- One report per category per date per shift. Two partial indexes because NULL
-- is never equal to NULL in a plain UNIQUE, so shift-less rows would otherwise
-- be free to duplicate.
CREATE UNIQUE INDEX IF NOT EXISTS order_report_unique_with_shift
    ON "OrderReport" (business_id, category_id, order_date, shift_id)
    WHERE shift_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS order_report_unique_without_shift
    ON "OrderReport" (business_id, category_id, order_date)
    WHERE shift_id IS NULL;

-- ---------------------------------------------------------------------------
-- 3. Backfill from AuditLog
-- ---------------------------------------------------------------------------
-- DEFENSIVE:
--   * Skips reports whose category no longer exists (FK would reject them).
--     Preflight section D counts these — expect that many to be dropped.
--   * Skips reports with no parsable date.
--   * DISTINCT ON keeps the LATEST report per (business, category, date, shift),
--     matching the code's current "any matching report confirms it" semantics.
--   * confirmed_by / shift_id are nulled when they no longer resolve, rather
--     than failing the whole migration.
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

-- ---------------------------------------------------------------------------
-- 4. Verify before committing
-- ---------------------------------------------------------------------------
-- Compare migrated rows against distinct source rows. A shortfall should be
-- explained entirely by the orphaned-report count from preflight section D.
SELECT
    (SELECT count(*) FROM "OrderReport") AS migrated,
    (SELECT count(DISTINCT (a.business_id,
                            a.record_id,
                            a.after_value->>'date',
                            a.after_value->>'shiftId'))
       FROM "AuditLog" a
      WHERE a.table_name = 'OrderReport'
        AND a.after_value->>'date' ~ '^\d{4}-\d{2}-\d{2}$') AS source_distinct;

-- Inspect before you commit. ROLLBACK; if the numbers look wrong.
COMMIT;


-- ============================================================================
-- RLS — REQUIRED IF THE REST OF YOUR SCHEMA USES IT
-- ============================================================================
-- Plan item 0.5 (documenting RLS posture) is still open, so this is left
-- commented out deliberately: enabling RLS with no policy would silently break
-- every non-service-role read of this table.
-- Match whatever your other tenant tables do.
--
-- ALTER TABLE "OrderReport" ENABLE ROW LEVEL SECURITY;
--
-- CREATE POLICY order_report_tenant_read ON "OrderReport"
--     FOR SELECT USING (business_id = (auth.jwt() -> 'user_metadata' ->> 'business_id')::uuid);
--
-- CREATE POLICY order_report_tenant_write ON "OrderReport"
--     FOR INSERT WITH CHECK (business_id = (auth.jwt() -> 'user_metadata' ->> 'business_id')::uuid);
