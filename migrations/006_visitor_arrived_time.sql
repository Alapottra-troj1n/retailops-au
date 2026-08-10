-- ============================================================================
-- MIGRATION 006 — "VisitorLog".arrived_time (business-local HH24:MI)
-- ============================================================================
-- WHY
--   The visitor register needs to be searchable by arrival time ("who was on
--   site at 14:30?"). arrived_at is timestamptz in UTC, and the answer has to
--   be in the BUSINESS's local time — but Postgres has no idea which timezone
--   a given business keeps, so it cannot derive that in a WHERE clause.
--
--   Same reasoning that put visit_date on this table: denormalise the
--   business-local value at write time so the query is a plain indexed text
--   match instead of a per-row conversion.
--
-- SAFETY
--   Additive: one nullable text column, one index, and a backfill that only
--   touches rows where the column IS NULL. Idempotent — safe to re-run.
--   Nothing is dropped and no existing column changes.
--
--   The application writes this column from lib/visitor-engine.ts via
--   getTimeInTimezone(). The backfill below computes the identical value in
--   SQL by joining to "Business".timezone, so old and new rows agree.
--
-- ROLLBACK
--   At the bottom of this file.
-- ============================================================================

BEGIN;


-- ────────────────────────────────────────────────────────────────────────────
-- 1. Column
-- ────────────────────────────────────────────────────────────────────────────

ALTER TABLE "VisitorLog"
    ADD COLUMN IF NOT EXISTS arrived_time text NULL;

COMMENT ON COLUMN "VisitorLog".arrived_time IS
    'Business-local time of day of arrived_at, as HH24:MI. Written by lib/visitor-engine.ts via getTimeInTimezone(); exists so the register can be searched by arrival time without a per-row timezone conversion. Derived — always moves with arrived_at.';


-- ────────────────────────────────────────────────────────────────────────────
-- 2. Backfill existing rows
-- ────────────────────────────────────────────────────────────────────────────
-- COALESCE mirrors FALLBACK_TIMEZONE in lib/timezone-utils.ts, so a business
-- with no timezone set resolves the same way here as it does in the app.
-- Only fills NULLs, so re-running never rewrites a value the app has written.

UPDATE "VisitorLog" v
   SET arrived_time = to_char(
           v.arrived_at AT TIME ZONE COALESCE(NULLIF(b.timezone, ''), 'Australia/Sydney'),
           'HH24:MI'
       )
  FROM "Business" b
 WHERE b.business_id = v.business_id
   AND v.arrived_time IS NULL;


-- ────────────────────────────────────────────────────────────────────────────
-- 3. Index
-- ────────────────────────────────────────────────────────────────────────────
-- The search is a prefix match ("14" → 14:00-14:59), which text_pattern_ops
-- serves. Scoped by business_id because every query is.

CREATE INDEX IF NOT EXISTS visitor_log_arrived_time_idx
    ON "VisitorLog" (business_id, arrived_time text_pattern_ops)
    WHERE arrived_time IS NOT NULL;


-- ────────────────────────────────────────────────────────────────────────────
-- 4. Verify before committing
-- ────────────────────────────────────────────────────────────────────────────
-- EXPECTED:
--   column_exists     t
--   index_exists      t
--   total_rows        <your row count>
--   missing_time      0    <- every row backfilled
--   malformed_time    0    <- everything matches HH:MM

SELECT
  (SELECT count(*) FROM information_schema.columns
     WHERE table_name = 'VisitorLog' AND column_name = 'arrived_time') = 1     AS column_exists,
  (SELECT count(*) FROM pg_indexes
     WHERE schemaname = 'public' AND indexname = 'visitor_log_arrived_time_idx') = 1
                                                                                AS index_exists,
  (SELECT count(*) FROM "VisitorLog")                                           AS total_rows,
  (SELECT count(*) FROM "VisitorLog" WHERE arrived_time IS NULL)                AS missing_time,
  (SELECT count(*) FROM "VisitorLog"
     WHERE arrived_time IS NOT NULL
       AND arrived_time !~ '^[0-2][0-9]:[0-5][0-9]$')                           AS malformed_time;

COMMIT;


-- ============================================================================
-- SPOT CHECK (optional) — confirm the backfill matches what the app displays.
-- ============================================================================
-- Compare arrived_time against the UTC instant and the business timezone. A
-- Brisbane venue's 00:30 arrival should show 00:30 here and the PREVIOUS day's
-- 14:30 in UTC.
--
-- SELECT v.visitor_name, b.timezone, v.arrived_at, v.visit_date, v.arrived_time
--   FROM "VisitorLog" v
--   JOIN "Business" b ON b.business_id = v.business_id
--  ORDER BY v.arrived_at DESC
--  LIMIT 10;


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- DROP INDEX IF EXISTS visitor_log_arrived_time_idx;
-- ALTER TABLE "VisitorLog" DROP COLUMN IF EXISTS arrived_time;
-- ============================================================================
