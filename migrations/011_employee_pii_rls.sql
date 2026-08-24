-- ============================================================================
-- MIGRATION 011 — restrict who can read employee PII
-- ============================================================================
-- WHY
--   The `Employee` policy was business isolation ONLY:
--
--       "Business Isolation for Employee"  FOR ALL  TO authenticated
--       USING (business_id = get_user_business_id())
--
--   Every authenticated user in a business could therefore read EVERY colleague's
--   row — including `tfn`, `bank_account_number`, `bank_bsb` and `dob` — by
--   querying Supabase directly with their own JWT. No app change was needed to
--   exploit it; the anon key and a session are enough.
--
--   TFN is protected under the Privacy Act TFN Rule. Bank details and DOB are
--   the rest of an identity-theft kit.
--
-- WHY THIS IS SAFE TO APPLY
--   Measured before writing, not assumed:
--     - Every API route that reads Employee uses `createAdminClient()` (service
--       role), which BYPASSES RLS entirely. app/api/employees/route.ts,
--       employees/[id]/route.ts and profile/route.ts all do.
--     - No client-side code queries any table. `lib/supabase/client.ts` is used
--       for auth only — sessions, password reset, OTP. Grepping `.from(` across
--       app/**/*.tsx and components/ returns no Supabase table reads.
--   So this policy gates no application feature. It closes the direct-JWT path
--   and nothing else.
--
-- THE RULE
--   Owners and managers see their whole business. Everyone else sees only their
--   own row. Deliberately tighter than the app needs: since the app reads via the
--   service role, an over-tight policy breaks nothing, while an over-loose one
--   leaves TFNs readable. Supervisors are NOT given business-wide access here —
--   their team views run through the service role like everything else.
--
-- STILL NOT DONE
--   This does not encrypt TFN at rest, and does not stop an owner or manager from
--   reading it — both are legitimate under this policy. Column-level encryption
--   is a separate decision, and it conflicts with the Xero sync, which needs
--   plaintext to transmit.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: rls_enabled true, policy_count 1, role_helper_exists 0

SELECT
  (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='Employee')                    AS rls_enabled,
  (SELECT count(*) FROM pg_policies WHERE tablename='Employee')           AS policy_count,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='get_user_role')               AS role_helper_exists;


-- ══════════════════════ STEP 2 — role helper ══════════════════════
-- Mirrors get_user_business_id() exactly: same claim path, same STABLE marking,
-- same swallow-and-return-NULL on a malformed claim. A NULL role falls through
-- to "own row only", which is the safe direction.
--
-- `role` is written into user_metadata by lib/supabase/middleware.ts. A user
-- whose metadata has not synced yet simply sees their own row until it does.

CREATE OR REPLACE FUNCTION public.get_user_role()
RETURNS text
LANGUAGE plpgsql
STABLE
AS $function$
BEGIN
  RETURN nullif(current_setting('request.jwt.claims', true)::jsonb->'user_metadata'->>'role', '');
EXCEPTION
  WHEN OTHERS THEN
    RETURN NULL;
END;
$function$;


-- ══════════════════════ STEP 3 — replace the policy ══════════════════════

BEGIN;

DROP POLICY IF EXISTS "Business Isolation for Employee" ON "Employee";

CREATE POLICY "Employee business isolation and PII scope"
    ON "Employee"
    FOR ALL
    TO authenticated
    USING (
        business_id = get_user_business_id()
        AND (
            get_user_role() IN ('owner', 'manager')
            OR user_id = auth.uid()
        )
    );

COMMIT;


-- ══════════════════════ STEP 4 — verify ══════════════════════
-- EXPECTED: policy_count 1, role_helper_exists 1, and the policy predicate
--           mentions both get_user_role and auth.uid().

SELECT
  (SELECT count(*) FROM pg_policies WHERE tablename='Employee')           AS policy_count,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='get_user_role')               AS role_helper_exists,
  (SELECT qual FROM pg_policies WHERE tablename='Employee' LIMIT 1)       AS policy_predicate;


-- ============================================================================
-- ROLLBACK — restores the previous, wide-open policy
-- ============================================================================
-- DROP POLICY IF EXISTS "Employee business isolation and PII scope" ON "Employee";
-- CREATE POLICY "Business Isolation for Employee"
--     ON "Employee" FOR ALL TO authenticated
--     USING (business_id = get_user_business_id());
-- DROP FUNCTION IF EXISTS public.get_user_role();
--
-- Reverting re-exposes every employee's TFN and bank details to every colleague.
-- ============================================================================
