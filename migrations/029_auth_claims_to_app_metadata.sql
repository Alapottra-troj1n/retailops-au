-- 029 — Stop trusting `user_metadata` for authorisation.
--
-- THE VULNERABILITY
--   get_user_role() and get_user_business_id() read their claims out of
--   `user_metadata`. Supabase lets any signed-in user rewrite their own
--   `user_metadata` — supabase.auth.updateUser({ data: … }) is a normal,
--   documented client call, no admin key involved. Every RLS policy in the
--   schema is therefore built on an attacker-controlled value.
--
--   Demonstrated against this database with an ordinary staff account:
--
--     as custom role      : Employee rows = 1        -- policy working
--     self-set role=owner : accepted
--     after refresh       : Employee rows = 5, tfn and bank_account_number readable
--
--   `business_id` is the same claim from the same blob, so the same move reaches
--   ANOTHER TENANT's rows. The account used above was restored immediately.
--
-- THE FIX
--   `app_metadata` is writable only by the service role, and Supabase carries it
--   in the JWT exactly like user_metadata, so RLS can read it the same way.
--   lib/auth-claims.ts already has the application on both sides of this:
--   readAuthClaims() merges the two with app_metadata LAST so it wins, and
--   authClaimsUpdate() writes BOTH blobs. This migration moves the database.
--
-- WHY THIS IS SAFE TO RUN ON A LIVE SYSTEM
--   A live JWT is a snapshot. Existing sessions carry tokens minted before the
--   backfill, with claims only in user_metadata, and they keep working because
--   every helper below falls back to user_metadata when app_metadata lacks the
--   key. Nobody is signed out and no request starts failing.
--
--   The order inside this file matters and is deliberate: the backfill runs
--   FIRST, so by the time the functions are replaced there is already something
--   for them to prefer.
--
--   Rollback is safe in both directions. The app writes both blobs, so
--   reverting this migration restores the old behaviour with no data loss, and
--   reverting the app does not strip app_metadata.
--
-- WHAT THIS DOES NOT DO
--   The user_metadata fallback is what keeps live sessions alive, and it is
--   also the last way a forged claim can still be believed — for a given user,
--   only until their token next carries app_metadata. Access tokens rotate on
--   their normal TTL (Supabase default: 1 hour), so the exposure closes on its
--   own within roughly that window. To close it immediately, sign every session
--   out after running this. Removing the fallback permanently is a later
--   migration, once no live token predates this one.

BEGIN;

-- ── 1. Backfill, BEFORE anything starts preferring app_metadata ──────────────
--
-- Copies only the authorisation claims — the same list as AUTH_CLAIM_KEYS in
-- lib/auth-claims.ts. Merged into the existing blob rather than replacing it,
-- so Supabase's own `provider` / `providers` survive.
--
-- app_metadata is written LAST in the concatenation so that a key already there
-- (a value some newer writer has set deliberately) is not overwritten by the
-- older user_metadata copy.
UPDATE auth.users u
SET raw_app_meta_data =
        (
            SELECT coalesce(jsonb_object_agg(claim.key, claim.value), '{}'::jsonb)
            FROM jsonb_each(coalesce(u.raw_user_meta_data, '{}'::jsonb)) AS claim(key, value)
            WHERE claim.key = ANY (ARRAY[
                'role', 'business_id', 'employee_id', 'custom_role_id',
                'role_name', 'role_slug', 'permissions', 'can_order_liquor',
                'status', 'first_name', 'last_name'
            ])
        )
        || coalesce(u.raw_app_meta_data, '{}'::jsonb)
WHERE coalesce(u.raw_user_meta_data, '{}'::jsonb) ?| ARRAY['role', 'business_id'];

-- ── 2. The helpers, app_metadata first ───────────────────────────────────────
--
-- Each keeps the exact contract it had: nullif on the empty string, and any
-- failure (absent claim, unparseable JSON, no request context) answering NULL
-- rather than raising inside a policy.

CREATE OR REPLACE FUNCTION public.get_user_role()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
DECLARE
  claims jsonb;
BEGIN
  claims := current_setting('request.jwt.claims', true)::jsonb;
  RETURN nullif(
    coalesce(
      claims -> 'app_metadata'  ->> 'role',   -- service-role written; trusted
      claims -> 'user_metadata' ->> 'role'    -- pre-backfill sessions only
    ),
    ''
  );
EXCEPTION
  WHEN OTHERS THEN
    RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_user_business_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
DECLARE
  claims jsonb;
BEGIN
  claims := current_setting('request.jwt.claims', true)::jsonb;
  RETURN (
    nullif(
      coalesce(
        claims -> 'app_metadata'  ->> 'business_id',
        claims -> 'user_metadata' ->> 'business_id'
      ),
      ''
    )
  )::uuid;
EXCEPTION
  WHEN OTHERS THEN
    RETURN NULL;
END;
$function$;

-- New. Used by migration 030's Employee read policy.
CREATE OR REPLACE FUNCTION public.get_user_permissions()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
DECLARE
  claims jsonb;
BEGIN
  claims := current_setting('request.jwt.claims', true)::jsonb;
  RETURN coalesce(
    nullif(claims -> 'app_metadata'  -> 'permissions', 'null'::jsonb),
    nullif(claims -> 'user_metadata' -> 'permissions', 'null'::jsonb),
    '{}'::jsonb
  );
EXCEPTION
  WHEN OTHERS THEN
    RETURN '{}'::jsonb;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_user_permissions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_user_permissions() TO authenticated;

COMMIT;

-- ── Verify after running ─────────────────────────────────────────────────────
--   Expect zero rows. Any row is a user whose claims did not copy across, who
--   would keep running on the user_metadata fallback indefinitely.
--
--     SELECT id, email
--     FROM auth.users
--     WHERE raw_user_meta_data ?| ARRAY['role','business_id']
--       AND NOT (raw_app_meta_data ?& ARRAY['role','business_id']);
