-- ============================================================================
-- MIGRATION 015 — make the public holiday key per-business
-- ============================================================================
-- WHY
--   `PublicHoliday` is a per-tenant table: every row carries `business_id`, and
--   the timesheet engine reads it filtered by business
--   (lib/timesheet-engine.ts, "Fetch Public Holidays"). But the unique index was
--
--       publicholiday_unique = (date, state)
--
--   which is GLOBAL. Two businesses in the same state cannot both record
--   Christmas Day: the first one to insert claims the row, and every other NSW
--   business gets
--
--       duplicate key value violates unique constraint "publicholiday_unique"
--
--   Three of the seven current businesses are NSW, two are VIC. So manual entry
--   worked exactly once per (date, state) across the whole platform.
--
--   It also broke the automatic sync, in a quieter way. Both callers upsert with
--   ON CONFLICT (date, state, business_id) — lib/holiday-sync.ts and
--   app/api/cron/sync-holidays/route.ts. Postgres requires that column list to
--   match a unique index; it matched nothing, so every call raised 42P10
--   ("no unique or exclusion constraint matching the ON CONFLICT
--   specification"). Both callers then tested `if (!error)` and moved on, so the
--   failure was invisible: registration reported success, the cron reported
--   success, and `PublicHoliday` stayed empty for seven businesses over five
--   months.
--
-- WHAT THIS COSTS IF IT IS WRONG
--   A missing public holiday is not a cosmetic problem. `rateTypeFor` decides
--   'public Holiday' purely from whether the date is in this table, and
--   `priceIntervals` then applies `public_holiday_multiplier` (2.5). No row
--   means the day is priced as an ordinary weekday — a 60% underpayment on
--   every hour worked that day, applied silently and identically to everyone.
--
-- SAFETY
--   `PublicHoliday` currently holds ZERO rows, so dropping and recreating the
--   index cannot conflict with existing data and nothing is rewritten. The new
--   index is strictly more permissive than the old one: every row the old index
--   allowed, the new one allows too.
-- ============================================================================

BEGIN;

-- The old global key. It is a CONSTRAINT backed by an index, so DROP INDEX is
-- refused ("constraint publicholiday_unique requires it") — the constraint has
-- to go first, and the index goes with it.
ALTER TABLE public."PublicHoliday" DROP CONSTRAINT IF EXISTS publicholiday_unique;

-- One row per business, per date, per state.
--
-- `state` stays in the key rather than being dropped as redundant. A business
-- has one state today, but the column is per row and the sync writes it from
-- the business's state at the time. Keeping it means a business that later
-- operates across a border can hold both sets without the rows colliding.
ALTER TABLE public."PublicHoliday"
    ADD CONSTRAINT publicholiday_business_date_state_unique
    UNIQUE (business_id, date, state);

COMMIT;

-- Verify: expect exactly the two indexes below, and no (date, state) index.
--
--   SELECT i.relname,
--          (SELECT string_agg(a.attname, ', ' ORDER BY x.ord)
--             FROM unnest(idx.indkey) WITH ORDINALITY AS x(k, ord)
--             JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = x.k) AS cols
--     FROM pg_index idx
--     JOIN pg_class i ON i.oid = idx.indexrelid
--     JOIN pg_class t ON t.oid = idx.indrelid
--    WHERE t.relname = 'PublicHoliday' AND idx.indisunique;
--
--   publicholiday_pkey                        | holiday_id
--   publicholiday_business_date_state_unique  | business_id, date, state
