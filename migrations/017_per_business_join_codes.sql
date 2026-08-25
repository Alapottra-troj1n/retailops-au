-- ============================================================================
-- MIGRATION 017 — per-business join codes
-- ============================================================================
-- WHY
--   /api/employees/join is a PUBLIC account creator. It is currently gated by
--   EMPLOYEE_JOIN_CODE, a single deployment-wide secret with no expiry, which
--   forced two compromises the code documents as stopgaps:
--
--     1. A shared secret cannot say WHICH business the caller meant, so the
--        route refuses to run at all once more than one Business row exists.
--        Self-registration is therefore already dead in any multi-tenant
--        deployment — and one orphaned Business row (see the rollback path in
--        auth/register) is enough to kill it in a single-tenant one.
--
--     2. Revoking it means editing an environment variable and redeploying,
--        which nobody does. In practice the code is permanent, and it is the
--        only thing between an anonymous caller and a working staff account.
--
--   A code that belongs to a business identifies the tenant, can be rotated
--   from the UI, and can expire on its own.
--
-- SAFETY
--   Purely additive and nullable. A business with no code has self-registration
--   closed, which is the correct default and matches today's behaviour when
--   EMPLOYEE_JOIN_CODE is unset.
--
--   The route keeps working before this is applied: it falls back to the old
--   environment-variable path when the columns are missing, so deploy order
--   does not matter.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: join_columns 0

SELECT count(*) AS join_columns
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'Business'
  AND column_name IN ('join_code', 'join_code_expires_at');


-- ══════════════════════ STEP 2 — columns ══════════════════════

ALTER TABLE "Business"
    ADD COLUMN IF NOT EXISTS join_code            text,
    ADD COLUMN IF NOT EXISTS join_code_expires_at timestamptz;

COMMENT ON COLUMN "Business".join_code IS
    'Self-registration code for /api/employees/join. NULL means self-registration is closed for this business. Rotate to revoke; compared case-insensitively.';

COMMENT ON COLUMN "Business".join_code_expires_at IS
    'When join_code stops being accepted. NULL means it does not expire — allowed, but rotation is then the only revocation.';


-- A code must identify exactly one business, or the route is back to guessing.
-- Case-insensitive because the code is displayed and typed by people, and the
-- route upper-cases before comparing.
CREATE UNIQUE INDEX IF NOT EXISTS business_join_code_key
    ON "Business" (upper(join_code))
    WHERE join_code IS NOT NULL;


-- ══════════════════════ STEP 3 — verification ══════════════════════
-- EXPECTED: join_columns 2, join_code_index 1

SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema='public' AND table_name='Business'
      AND column_name IN ('join_code','join_code_expires_at'))        AS join_columns,
  (SELECT count(*) FROM pg_indexes
    WHERE schemaname='public' AND indexname='business_join_code_key') AS join_code_index;


-- Businesses that currently accept self-registration. Expect 0 immediately
-- after this migration — codes are issued from the invite screen, not here.
SELECT business_id, business_name, join_code_expires_at
FROM "Business"
WHERE join_code IS NOT NULL
  AND (join_code_expires_at IS NULL OR join_code_expires_at > now());


-- ══════════════════════ ROLLBACK ══════════════════════
-- Reverting closes self-registration for every business and sends the join
-- route back to the shared EMPLOYEE_JOIN_CODE, which refuses to run at all once
-- a second business exists.
--
-- DROP INDEX IF EXISTS business_join_code_key;
-- ALTER TABLE "Business" DROP COLUMN IF EXISTS join_code_expires_at;
-- ALTER TABLE "Business" DROP COLUMN IF EXISTS join_code;
