-- 030 — Employee stays strict at the database; the staff list is served by the
--       route that already knows who may see which columns.
--
-- THE PROBLEM THIS REPLACES
--   A custom role granted "Roster: Full access" saw one person on their roster
--   — themselves. Every requirePermission() check passed and the rows were
--   discarded underneath by RLS:
--
--     get_user_role() = ANY (ARRAY['owner','manager']) OR user_id = auth.uid()
--
--   This hid behind impersonation, which swaps the identity the APP reports but
--   not the database session — the JWT stays the owner's, so get_user_role()
--   returns 'owner' and every row comes back. Impersonation is not a faithful
--   preview of a custom role.
--
-- WHY NOT JUST WIDEN THE POLICY
--   That was tried and reverted. Postgres RLS grants access by ROW and has no
--   conditional column security, so widening rows for a roster grant also
--   handed out `tfn`, `abn` and the bank columns to anyone calling PostgREST
--   directly with the public anon key — around the API route and around the
--   redaction inside it. Verified against a real session, not assumed: a
--   roster-only role read a colleague's tfn.
--
-- WHAT HAPPENS INSTEAD
--   /api/employees and /api/employees/[id] read through the ADMIN client when
--   the caller is a custom role, with an explicit business_id filter, having
--   already authorised them via requirePermission() and already chosen columns
--   by whether the Employees module is held DIRECTLY (EMPLOYEE_SELECT vs
--   EMPLOYEE_SELECT_REDACTED). A Roster grant therefore yields names and job
--   titles and nothing more, and only through that route.
--
--   Built-in roles are untouched and remain backed by this policy.
--
-- Requires migration 029.

BEGIN;

-- Helper kept for future policies; 029's get_user_permissions() backs it.
CREATE OR REPLACE FUNCTION public.user_has_any_module(modules text[])
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM jsonb_each_text(public.get_user_permissions()) AS granted(module, level)
    WHERE granted.module = ANY (modules)
      AND granted.level <> 'none'
  );
$function$;

REVOKE ALL ON FUNCTION public.user_has_any_module(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.user_has_any_module(text[]) TO authenticated;

DROP POLICY IF EXISTS "Employee read scope"   ON "Employee";
DROP POLICY IF EXISTS "Employee insert scope" ON "Employee";
DROP POLICY IF EXISTS "Employee update scope" ON "Employee";
DROP POLICY IF EXISTS "Employee delete scope" ON "Employee";
DROP POLICY IF EXISTS "Employee business isolation and PII scope" ON "Employee";

CREATE POLICY "Employee business isolation and PII scope"
ON "Employee" FOR ALL TO authenticated
USING (
  business_id = public.get_user_business_id()
  AND (
    public.get_user_role() = ANY (ARRAY['owner', 'manager'])
    OR user_id = auth.uid()
  )
);

COMMIT;
