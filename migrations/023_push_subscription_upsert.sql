-- ============================================================================
-- MIGRATION 023 — make push subscriptions upsertable
-- ============================================================================
-- WHY
--   Enabling notifications failed with "Failed to save subscription". The
--   Postgres log shows both halves of the route failing, 170ms apart:
--
--     duplicate key ... "push_subscriptions_user_endpoint_unique"      <- insert
--     duplicate key ... "push_subscriptions_user_id_subscription_key"  <- fallback
--
--   Two separate defects, one symptom:
--
--   1. THE WRITE IS NOT ATOMIC. The route DELETEs by (user_id, endpoint) and
--      then INSERTs. PushNotificationManager fires that request from two places
--      — the silent sync on mount and the explicit "Enable" action — and React
--      re-invokes the mount effect in development. Two requests interleave as
--      delete/delete/insert/insert, and the second insert collides on the row
--      the first just wrote. The delete-then-insert can never fix this; only an
--      atomic upsert can.
--
--   2. UNIQUE (user_id, subscription) IS A SECOND WAY TO FAIL. `endpoint` IS
--      the subscription's identity — the route reads it straight out of the
--      payload (subscription->>'endpoint'), and this migration adds a CHECK to
--      keep them in agreement. So the jsonb constraint protects nothing that
--      (user_id, endpoint) does not already protect, while giving the same
--      write a differently-shaped way to fail. Worse, whole-jsonb equality is
--      key-order sensitive in principle and cannot back an ON CONFLICT target,
--      so it blocks the fix.
--
--   Dropping it leaves (user_id, endpoint) as the single identity, which is
--   what ON CONFLICT needs.
--
-- SAFETY
--   The one NULL-endpoint row is backfilled from its own payload, not deleted,
--   so that device keeps its subscription. Verified beforehand that the
--   backfill collides with nothing.
--
--   NULL endpoints only ever came from the route's "fallback insert", which
--   omitted the column. That fallback is removed in the same change, and the
--   NOT NULL below stops any future one reintroducing the problem.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: redundant_constraint 1, null_endpoints 1, endpoint_nullable YES

SELECT
  (SELECT count(*) FROM pg_constraint
    WHERE conname = 'push_subscriptions_user_id_subscription_key')   AS redundant_constraint,
  (SELECT count(*) FROM push_subscriptions WHERE endpoint IS NULL)   AS null_endpoints,
  (SELECT is_nullable FROM information_schema.columns
    WHERE table_schema='public' AND table_name='push_subscriptions'
      AND column_name='endpoint')                                    AS endpoint_nullable;


-- ══════════════════════ STEP 2 — repair NULL endpoints ══════════════════════

-- Drop only rows whose backfill WOULD collide with a live row: those are exact
-- duplicates of a subscription already recorded properly, so nothing is lost.
DELETE FROM push_subscriptions p
WHERE p.endpoint IS NULL
  AND EXISTS (
    SELECT 1 FROM push_subscriptions q
    WHERE q.user_id = p.user_id
      AND q.endpoint = p.subscription->>'endpoint'
      AND q.id <> p.id
  );

-- Everything else keeps its subscription; the endpoint was always recoverable
-- from the payload it was stored alongside.
UPDATE push_subscriptions
SET endpoint = subscription->>'endpoint'
WHERE endpoint IS NULL
  AND subscription->>'endpoint' IS NOT NULL;

-- Any row with no endpoint anywhere is unusable: it cannot be addressed, so it
-- can never receive a push and can never be matched for update.
DELETE FROM push_subscriptions WHERE endpoint IS NULL;


-- ══════════════════════ STEP 3 — one identity, enforced ══════════════════════

ALTER TABLE push_subscriptions ALTER COLUMN endpoint SET NOT NULL;

-- The redundant constraint. See WHY (2).
ALTER TABLE push_subscriptions
    DROP CONSTRAINT IF EXISTS push_subscriptions_user_id_subscription_key;

-- Keep the stored endpoint honest: it must be the one inside the payload, which
-- is what makes (user_id, endpoint) a true identity for the subscription.
ALTER TABLE push_subscriptions
    DROP CONSTRAINT IF EXISTS push_subscriptions_endpoint_matches_payload;
ALTER TABLE push_subscriptions
    ADD CONSTRAINT push_subscriptions_endpoint_matches_payload
    CHECK (endpoint = subscription->>'endpoint');

COMMENT ON CONSTRAINT push_subscriptions_user_endpoint_unique ON push_subscriptions IS
    'The subscription identity, and the ON CONFLICT target for the upsert in /api/notifications/subscribe. One row per user per device endpoint.';


-- ══════════════════════ STEP 4 — verification ══════════════════════
-- EXPECTED: null_endpoints 0, redundant_constraint 0, unique_target 1, check_constraint 1

SELECT
  (SELECT count(*) FROM push_subscriptions WHERE endpoint IS NULL)  AS null_endpoints,
  (SELECT count(*) FROM pg_constraint
    WHERE conname='push_subscriptions_user_id_subscription_key')    AS redundant_constraint,
  (SELECT count(*) FROM pg_constraint
    WHERE conname='push_subscriptions_user_endpoint_unique')        AS unique_target,
  (SELECT count(*) FROM pg_constraint
    WHERE conname='push_subscriptions_endpoint_matches_payload')    AS check_constraint,
  (SELECT count(*) FROM push_subscriptions)                         AS rows_remaining;


-- ══════════════════════ ROLLBACK ══════════════════════
-- Restoring the jsonb constraint reintroduces the second failure mode and
-- breaks the upsert's ON CONFLICT target. Revert the route with it.
--
-- ALTER TABLE push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_endpoint_matches_payload;
-- ALTER TABLE push_subscriptions ALTER COLUMN endpoint DROP NOT NULL;
-- ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscriptions_user_id_subscription_key UNIQUE (user_id, subscription);
