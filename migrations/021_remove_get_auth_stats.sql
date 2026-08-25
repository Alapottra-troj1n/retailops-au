-- ============================================================================
-- MIGRATION 021 — remove get_auth_stats(), an unauthenticated email dump
-- ============================================================================
-- WHY
--   `public.get_auth_stats()` was SECURITY DEFINER, took no arguments, applied
--   no filtering, and was executable by `anon`. Its body:
--
--       SELECT id, user_id, provider, provider_id, email, identity_data
--       FROM auth.identities
--
--   returned as JSON. The anon key ships in the browser bundle — it is meant to
--   be public — so ANY caller who knows the project URL could
--   POST /rest/v1/rpc/get_auth_stats and receive every user's email address and
--   identity data across every business in the deployment. No sign-in required.
--
--   RLS is no defence here on either count: SECURITY DEFINER executes as the
--   function owner, and `auth.identities` is not an RLS-protected app table.
--
--   On a system holding TFNs, bank details and dates of birth, that is a
--   personal-information disclosure, not a lint warning.
--
--   Found by the Supabase database linter
--   (0028_anon_security_definer_function_executable) while verifying migrations
--   017-019.
--
-- SAFETY
--   The function has NO references anywhere in the application — no route, no
--   lib module, no migration, no RLS policy. It reads as a debugging helper
--   that was left behind.
--
--   REVOKE runs before DROP so the hole is closed even if the DROP is rolled
--   back for any reason.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: anon_can_execute true, authenticated_can_execute true
--           (this is the defect; both go away below)

SELECT has_function_privilege('anon', p.oid, 'EXECUTE')          AS anon_can_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_can_execute
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'get_auth_stats';


-- ══════════════════════ STEP 2 — close, then remove ══════════════════════

REVOKE EXECUTE ON FUNCTION public.get_auth_stats() FROM anon, authenticated;

DROP FUNCTION IF EXISTS public.get_auth_stats();


-- ══════════════════════ STEP 3 — verification ══════════════════════
-- EXPECTED: 0

SELECT count(*) AS get_auth_stats_remaining
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'get_auth_stats';


-- ══════════════════════ ROLLBACK ══════════════════════
-- The original definition, preserved so this is recoverable. Do NOT restore it
-- without also restricting it: as written it discloses every user's email to
-- anonymous callers. If something genuinely needs these counts, give it
-- arguments, scope it to the caller's business, and grant it to service_role
-- only.
--
-- CREATE OR REPLACE FUNCTION public.get_auth_stats()
--  RETURNS json
--  LANGUAGE plpgsql
--  SECURITY DEFINER
-- AS $function$
-- DECLARE
--   users_count integer;
--   identities_count integer;
--   identities_detail json;
-- BEGIN
--   SELECT count(*) INTO users_count FROM auth.users;
--   SELECT count(*) INTO identities_count FROM auth.identities;
--
--   SELECT json_agg(t) INTO identities_detail FROM (
--     SELECT id, user_id, provider, provider_id, email, identity_data
--     FROM auth.identities
--   ) t;
--
--   RETURN json_build_object(
--     'users_count', users_count,
--     'identities_count', identities_count,
--     'identities_detail', identities_detail
--   );
-- END;
-- $function$;
