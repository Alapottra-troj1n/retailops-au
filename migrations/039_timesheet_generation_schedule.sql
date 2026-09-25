-- ============================================================================
-- 039 — Owner-configurable automatic timesheet generation
-- ============================================================================
--
-- The nightly cron generated "yesterday" for every business at a fixed hour.
-- Owners asked to choose when that happens: daily, weekly (which weekday),
-- fortnightly (which weekday, which of the two weeks) or monthly (which day),
-- and at what hour of their own day.
--
-- A run always generates EVERY day from the last covered day through
-- yesterday, so a weekly run produces the whole week and a run the server
-- missed is caught up on the next tick. `timesheet_generated_through` is the
-- marker that makes that possible; the runner writes it, owners never do.
--
-- All columns are additive with defaults that reproduce the historical
-- behaviour (daily at 02:00), so existing businesses change nothing until an
-- owner opens the setting. Idempotent.
-- ============================================================================

ALTER TABLE "Business"
    ADD COLUMN IF NOT EXISTS timesheet_auto_generate        BOOLEAN  NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS timesheet_generation_frequency TEXT     NOT NULL DEFAULT 'daily',
    -- weekly / fortnightly: weekday 0 (Sunday) – 6 (Saturday).
    -- monthly: day of month 1 – 28 (28 so every month has the day).
    -- daily: unused.
    ADD COLUMN IF NOT EXISTS timesheet_generation_day       SMALLINT NOT NULL DEFAULT 1,
    -- Business-local time of day the run fires: hour 0 – 23, minute 0 – 59.
    -- The scheduler ticks every 15 minutes, so a run lands on the first tick
    -- at or after this time.
    ADD COLUMN IF NOT EXISTS timesheet_generation_hour      SMALLINT NOT NULL DEFAULT 2,
    ADD COLUMN IF NOT EXISTS timesheet_generation_minute    SMALLINT NOT NULL DEFAULT 0,
    -- Fortnightly only: any date the run falls on, fixing which of the two weeks.
    ADD COLUMN IF NOT EXISTS timesheet_generation_anchor    DATE     NULL,
    -- Last day covered by a scheduled run or "Generate now". System-written.
    ADD COLUMN IF NOT EXISTS timesheet_generated_through    DATE     NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_timesheet_generation_frequency_check') THEN
        ALTER TABLE "Business" ADD CONSTRAINT business_timesheet_generation_frequency_check
            CHECK (timesheet_generation_frequency IN ('daily', 'weekly', 'fortnightly', 'monthly'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_timesheet_generation_day_check') THEN
        ALTER TABLE "Business" ADD CONSTRAINT business_timesheet_generation_day_check
            CHECK (timesheet_generation_day BETWEEN 0 AND 28);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_timesheet_generation_hour_check') THEN
        ALTER TABLE "Business" ADD CONSTRAINT business_timesheet_generation_hour_check
            CHECK (timesheet_generation_hour BETWEEN 0 AND 23);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_timesheet_generation_minute_check') THEN
        ALTER TABLE "Business" ADD CONSTRAINT business_timesheet_generation_minute_check
            CHECK (timesheet_generation_minute BETWEEN 0 AND 59);
    END IF;
END $$;

COMMENT ON COLUMN "Business".timesheet_generated_through IS
    'Last business-local day covered by automatic timesheet generation. Written by the runner (lib/timesheet-autorun.ts); the next run starts the day after.';
