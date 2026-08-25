-- ============================================================================
-- MIGRATION 022 — pin search_path on the remaining helper functions
-- ============================================================================
-- WHY
--   Three functions predating the migration series run with a mutable
--   search_path (linter 0011_function_search_path_mutable). Unqualified names
--   inside them resolve against whatever search_path the caller happens to
--   have, so anyone able to create an object earlier in that path can decide
--   what those names mean.
--
--   `sync_user_business_id_to_auth` is the one that matters: it is
--   SECURITY DEFINER and it WRITES to auth.users. It is not reachable as RPC —
--   PostgREST does not expose RETURNS trigger, and calling a trigger function
--   directly errors — but a definer-rights function that updates the auth
--   schema should not be resolving names by ambient configuration.
--
--   `get_user_role` and `get_user_business_id` are SECURITY INVOKER and only
--   read the caller's own JWT, so the exposure is small. They are pinned for
--   the same reason, and because they are load-bearing: migrations 001, 004 and
--   011 use them inside RLS policies.
--
-- SAFETY
--   ALTER FUNCTION ... SET search_path changes only the setting. No body is
--   rewritten, so there is nothing to get wrong in a re-declaration.
--
--   `search_path = ''` is safe for all three because every name they use is
--   already either schema-qualified (`auth.users`) or in pg_catalog, which
--   Postgres always searches implicitly (current_setting, nullif, coalesce,
--   jsonb_build_object, and the ::jsonb / ::uuid casts).
--
-- ⚠️ WHY THIS NEEDS A REAL TEST, NOT JUST A LINT RE-RUN
--   get_user_role and get_user_business_id both end in
--   `EXCEPTION WHEN OTHERS THEN RETURN NULL`. If pinning the path broke them
--   they would not raise — they would quietly return NULL, every RLS policy
--   built on them would evaluate false, and every user would lose access to
--   their own data with no error anywhere. STEP 1 and STEP 3 therefore assert
--   the RESULT under a simulated JWT, not merely that the functions still
--   exist.
-- ============================================================================


-- ══════════════════════ STEP 1 — baseline behaviour ══════════════════════
-- EXPECTED: role_before 'owner', business_id_before the uuid below

SELECT set_config(
  'request.jwt.claims',
  '{"user_metadata":{"role":"owner","business_id":"12fb566e-3c5b-4dd3-8efb-09db2a7375e6"}}',
  true
) IS NOT NULL AS claim_set;

SELECT get_user_role()        AS role_before,
       get_user_business_id() AS business_id_before;


-- ══════════════════════ STEP 2 — pin the path ══════════════════════

ALTER FUNCTION public.get_user_role()                 SET search_path = '';
ALTER FUNCTION public.get_user_business_id()          SET search_path = '';
ALTER FUNCTION public.sync_user_business_id_to_auth() SET search_path = '';


-- ══════════════════════ STEP 3 — verification ══════════════════════
-- EXPECTED: identical to STEP 1 — 'owner' and the same uuid.
-- Anything else, including NULL, means STEP 2 broke RLS: roll back immediately.

SELECT set_config(
  'request.jwt.claims',
  '{"user_metadata":{"role":"owner","business_id":"12fb566e-3c5b-4dd3-8efb-09db2a7375e6"}}',
  true
) IS NOT NULL AS claim_set;

SELECT get_user_role()        AS role_after,
       get_user_business_id() AS business_id_after;


-- EXPECTED: three rows, every proconfig showing search_path=
SELECT p.proname, p.proconfig
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('get_user_role','get_user_business_id','sync_user_business_id_to_auth')
ORDER BY p.proname;


-- ══════════════════════ ROLLBACK ══════════════════════
-- Restores the mutable search_path. Only needed if STEP 3 disagrees with
-- STEP 1 — in which case run this FIRST and diagnose afterwards, because the
-- symptom is every user silently losing access.
--
-- ALTER FUNCTION public.get_user_role()                 RESET search_path;
-- ALTER FUNCTION public.get_user_business_id()          RESET search_path;
-- ALTER FUNCTION public.sync_user_business_id_to_auth() RESET search_path;
