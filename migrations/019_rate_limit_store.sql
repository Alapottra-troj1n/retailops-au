-- ============================================================================
-- MIGRATION 019 — shared rate limit counters
-- ============================================================================
-- WHY
--   lib/rate-limit.ts counts attempts in the memory of one Node process. On a
--   single long-lived server that is the whole picture, but on any deployment
--   that runs more than one instance:
--
--     - an attacker's requests spread across instances, so each one counts only
--       its own share and the effective limit is multiplied by the instance
--       count;
--     - a cold start resets every counter to zero.
--
--   Login is the endpoint that matters: it answers password guesses, and a
--   limit that silently multiplies by the number of running instances is a
--   limit nobody can reason about.
--
--   A counter in the database is shared by every instance and survives restarts.
--
-- SAFETY
--   Additive, and nothing else reads this table.
--
--   The limiter keeps working before this is applied: it calls the function,
--   and falls back to its in-memory counter when the function is missing or the
--   database is unreachable. That fallback is deliberately FAIL-OPEN — if
--   Postgres is down then login is broken anyway, and refusing every sign-in
--   because the limiter cannot be consulted turns a database blip into a total
--   outage.
--
-- HOUSEKEEPING
--   Expired rows are deleted opportunistically by the function itself, so this
--   needs no cron job. See STEP 4 for a manual sweep if one is ever wanted.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: limit_table 0, consumer 0

SELECT
  (SELECT count(*) FROM information_schema.tables
    WHERE table_schema='public' AND table_name='RateLimit') AS limit_table,
  (SELECT count(*) FROM pg_proc WHERE proname='consume_rate_limit') AS consumer;


-- ══════════════════════ STEP 2 — the counter table ══════════════════════

CREATE TABLE IF NOT EXISTS "RateLimit" (
    key      text PRIMARY KEY,
    count    integer     NOT NULL DEFAULT 0,
    reset_at timestamptz NOT NULL
);

COMMENT ON TABLE "RateLimit" IS
    'Fixed-window request counters shared across app instances. Written only by consume_rate_limit(). Rows are disposable: deleting any of them only grants a caller a fresh window.';

-- Supports the opportunistic sweep inside the function.
CREATE INDEX IF NOT EXISTS ratelimit_reset_at_idx ON "RateLimit" (reset_at);

ALTER TABLE "RateLimit" ENABLE ROW LEVEL SECURITY;


-- ══════════════════════ STEP 3 — the consumer ══════════════════════
--
-- Counts one request against `p_key` and reports whether it is allowed. One
-- statement per branch, so concurrent callers cannot both read a stale count.
--
-- The window is fixed rather than sliding: simple, and the known weakness (up
-- to 2x the limit across a boundary) does not matter at these sizes.

CREATE OR REPLACE FUNCTION consume_rate_limit(
    p_key       text,
    p_limit     integer,
    p_window_ms integer
)
RETURNS TABLE (allowed boolean, retry_after_seconds integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now      timestamptz := now();
    v_count    integer;
    v_reset_at timestamptz;
BEGIN
    -- Opportunistic housekeeping, ~1 call in 100, so the table cannot grow
    -- without bound and no scheduled job is needed. Bounded so a sweep never
    -- turns one caller's request into a long transaction.
    IF random() < 0.01 THEN
        DELETE FROM "RateLimit"
        WHERE key IN (
            SELECT key FROM "RateLimit" WHERE reset_at <= v_now LIMIT 1000
        );
    END IF;

    INSERT INTO "RateLimit" AS r (key, count, reset_at)
    VALUES (p_key, 1, v_now + make_interval(secs => p_window_ms / 1000.0))
    ON CONFLICT (key) DO UPDATE
        SET count = CASE WHEN r.reset_at <= v_now THEN 1 ELSE r.count + 1 END,
            reset_at = CASE
                WHEN r.reset_at <= v_now
                    THEN v_now + make_interval(secs => p_window_ms / 1000.0)
                ELSE r.reset_at
            END
    RETURNING r.count, r.reset_at INTO v_count, v_reset_at;

    IF v_count > p_limit THEN
        RETURN QUERY SELECT
            false,
            GREATEST(1, ceil(extract(epoch FROM (v_reset_at - v_now)))::integer);
    ELSE
        RETURN QUERY SELECT true, 0;
    END IF;
END;
$$;

COMMENT ON FUNCTION consume_rate_limit(text, integer, integer) IS
    'Count one request against a fixed window and report whether it is allowed. Shared across app instances, unlike the in-memory fallback in lib/rate-limit.ts.';

REVOKE ALL ON FUNCTION consume_rate_limit(text, integer, integer) FROM public;
-- anon included deliberately: login, register and join are all pre-auth.
GRANT EXECUTE ON FUNCTION consume_rate_limit(text, integer, integer) TO anon, authenticated, service_role;


-- ══════════════════════ STEP 4 — verification ══════════════════════
-- EXPECTED: limit_table 1, consumer 1

SELECT
  (SELECT count(*) FROM information_schema.tables
    WHERE table_schema='public' AND table_name='RateLimit')          AS limit_table,
  (SELECT count(*) FROM pg_proc WHERE proname='consume_rate_limit')  AS consumer;


-- Behaviour check: two of a limit of two are allowed, the third is not.
--
-- Run these as THREE SEPARATE STATEMENTS. Wrapping them in one query — with
-- generate_series and LATERAL, say — does not work: every invocation then reads
-- the same statement snapshot, so none of them sees the others' increments and
-- all three come back allowed with the stored count still at 1. That is an
-- artifact of the test, not of the function: the application calls this once
-- per request, in its own statement, which is what the three lines below model.

SELECT * FROM consume_rate_limit('migration-019-selftest', 2, 60000);
-- EXPECTED: t, 0

SELECT * FROM consume_rate_limit('migration-019-selftest', 2, 60000);
-- EXPECTED: t, 0

SELECT * FROM consume_rate_limit('migration-019-selftest', 2, 60000);
-- EXPECTED: f, <seconds remaining>

DELETE FROM "RateLimit" WHERE key = 'migration-019-selftest';


-- Manual sweep, if the opportunistic one is ever not enough:
-- DELETE FROM "RateLimit" WHERE reset_at <= now();


-- ══════════════════════ ROLLBACK ══════════════════════
-- Safe: the limiter falls back to its in-memory counter, which is where it
-- started. Per-instance limits return.
--
-- DROP FUNCTION IF EXISTS consume_rate_limit(text, integer, integer);
-- DROP TABLE IF EXISTS "RateLimit";
