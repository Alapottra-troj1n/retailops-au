-- ============================================================================
-- MIGRATION 038 — a person may hold several custom roles, on top of any base role
-- ============================================================================
-- WHY
--   Migration 027 let an owner define roles ("Head Chef", "Bookkeeper") with a
--   module matrix, but `User.custom_role_id` is a single uuid, and a custom role
--   REPLACED the person's built-in role. The owner could not say:
--
--       Manager    + "Bookkeeper"      (a manager who can also see payroll)
--       Supervisor + "Head Chef"
--       Staff      + "Stock Taker"     (an employee who can also place orders)
--       "Head Chef" + "Bookkeeper"     (two custom roles, no built-in one)
--
--   This moves assignments into a join table. The person's base role stays in
--   User.role exactly as today; every row here is an ADD-ON whose matrix is
--   merged (most permissive level wins, per module) into the single
--   `permissions` claim every guard already reads. See MULTI_ROLE_PLAN.md.
--
-- MEASURED before writing, not assumed
--   - "User" has PK user_id and column business_id (027 STEP 1).
--   - "CustomRole" exists with role_id, business_id, is_active (027).
--   - Nothing named UserCustomRole or set_user_custom_roles exists (STEP 1).
--
-- SAFETY — additive, expand-then-contract
--   Creates one table and one function. Nothing is dropped or re-typed.
--   User.custom_role_id is KEPT and the function below keeps it equal to the
--   primary assignment, so a rollback of the app restores today's behaviour
--   with no data loss. Dropping that column is a later migration.
--
--   Staff (the 'employee' base role) often have no "User" row at all — a plain
--   employee is synthesised from the Employee table. Giving one an add-on
--   creates a User row with role = 'employee' first; the application does that,
--   and getAuthUser() already reads such a row as a plain employee.
--
-- ⚠️ APPLY THIS BEFORE DEPLOYING THE CODE.
--   The resolver reads this table. On a database without it, every custom-role
--   user would resolve to an empty matrix and lose access.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: user_table 1, customrole_table 1, custom_role_id_col 1,
--           usercustomrole_table 0, fn_exists 0

SELECT
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='User')                     AS user_table,
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='CustomRole')               AS customrole_table,
  (SELECT count(*) FROM information_schema.columns
     WHERE table_schema='public' AND table_name='User'
       AND column_name='custom_role_id')                                    AS custom_role_id_col,
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='UserCustomRole')           AS usercustomrole_table,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
     WHERE n.nspname='public' AND p.proname='set_user_custom_roles')        AS fn_exists;


-- ══════════════════════ STEP 2 — the change ══════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS "UserCustomRole" (
    user_id      uuid NOT NULL REFERENCES "User"(user_id)         ON DELETE CASCADE,
    role_id      uuid NOT NULL REFERENCES "CustomRole"(role_id)   ON DELETE CASCADE,
    business_id  uuid NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    -- The primary role names the person in the UI and, for a custom-only
    -- person, supplies their URL slug. Exactly one per person (index below).
    is_primary   boolean NOT NULL DEFAULT false,
    assigned_by  uuid,
    assigned_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, role_id)
);

COMMENT ON TABLE "UserCustomRole" IS
    'Custom roles a person holds. Added on top of User.role; their matrices are merged, most permissive level per module. Written only through set_user_custom_roles().';

CREATE UNIQUE INDEX IF NOT EXISTS usercustomrole_one_primary
    ON "UserCustomRole" (user_id)
    WHERE is_primary;

-- syncUsersWithCustomRole() and the role DELETE holder check look up by role.
CREATE INDEX IF NOT EXISTS usercustomrole_role_idx
    ON "UserCustomRole" (role_id);

CREATE INDEX IF NOT EXISTS usercustomrole_business_idx
    ON "UserCustomRole" (business_id);

-- The middleware resolves a signed-in person's roles through THEIR OWN session
-- (it runs on the edge, without the service role), so a person must be able to
-- read their own rows. An owner may read the whole business's. Nobody writes
-- through RLS: set_user_custom_roles() is granted to service_role only.
ALTER TABLE "UserCustomRole" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "UserCustomRole read own or owner" ON "UserCustomRole";
CREATE POLICY "UserCustomRole read own or owner"
    ON "UserCustomRole"
    FOR SELECT
    TO authenticated
    USING (
        business_id = public.get_user_business_id()
        AND (user_id = auth.uid() OR public.get_user_role() = 'owner')
    );

-- Backfill: every current custom-role holder becomes one primary assignment.
INSERT INTO "UserCustomRole" (user_id, role_id, business_id, is_primary)
SELECT u.user_id, u.custom_role_id, u.business_id, true
FROM "User" u
JOIN "CustomRole" r ON r.role_id = u.custom_role_id AND r.business_id = u.business_id
WHERE u.custom_role_id IS NOT NULL
ON CONFLICT (user_id, role_id) DO NOTHING;

-- Replace a person's whole role set atomically. PostgREST has no transactions,
-- so a delete-then-insert from the app could leave someone half-assigned.
--
-- Validates here as well as in the API: every role must be active and in the
-- person's business, at most 5, and the primary must be one of them. An empty
-- array clears every assignment. Keeps User.custom_role_id equal to the
-- primary so the pre-038 code path stays correct during the transition.
CREATE OR REPLACE FUNCTION public.set_user_custom_roles(
    p_user_id     uuid,
    p_business_id uuid,
    p_role_ids    uuid[],
    p_primary     uuid,
    p_assigned_by uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE
    v_ids   uuid[] := coalesce(ARRAY(SELECT DISTINCT unnest(p_role_ids)), '{}');
    v_count int    := coalesce(array_length(v_ids, 1), 0);
    v_valid int;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public."User" WHERE user_id = p_user_id AND business_id = p_business_id
    ) THEN
        RAISE EXCEPTION 'set_user_custom_roles: user % is not in business %', p_user_id, p_business_id;
    END IF;

    IF v_count > 5 THEN
        RAISE EXCEPTION 'set_user_custom_roles: at most 5 roles per person (got %)', v_count;
    END IF;

    IF v_count > 0 THEN
        SELECT count(*) INTO v_valid
        FROM public."CustomRole"
        WHERE role_id = ANY (v_ids) AND business_id = p_business_id AND is_active;

        IF v_valid <> v_count THEN
            RAISE EXCEPTION 'set_user_custom_roles: a role is missing, inactive or in another business';
        END IF;

        IF p_primary IS NULL OR NOT (p_primary = ANY (v_ids)) THEN
            RAISE EXCEPTION 'set_user_custom_roles: primary role must be one of the assigned roles';
        END IF;
    END IF;

    DELETE FROM public."UserCustomRole"
    WHERE user_id = p_user_id AND NOT (role_id = ANY (v_ids));

    -- Clear the primary flag first so the one-primary index never sees two.
    UPDATE public."UserCustomRole" SET is_primary = false
    WHERE user_id = p_user_id AND is_primary AND role_id IS DISTINCT FROM p_primary;

    INSERT INTO public."UserCustomRole" (user_id, role_id, business_id, is_primary, assigned_by)
    SELECT p_user_id, rid, p_business_id, rid = p_primary, p_assigned_by
    FROM unnest(v_ids) AS rid
    ON CONFLICT (user_id, role_id) DO UPDATE SET is_primary = EXCLUDED.is_primary;

    UPDATE public."User" SET custom_role_id = CASE WHEN v_count > 0 THEN p_primary ELSE NULL END
    WHERE user_id = p_user_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.set_user_custom_roles(uuid, uuid, uuid[], uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_user_custom_roles(uuid, uuid, uuid[], uuid, uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_user_custom_roles(uuid, uuid, uuid[], uuid, uuid) TO service_role;

COMMIT;


-- ══════════════════════ STEP 3 — verify ══════════════════════
-- EXPECTED: usercustomrole_table 1, rls_enabled true, policy_count 1, fn_exists 1

SELECT
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='UserCustomRole')           AS usercustomrole_table,
  (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='public' AND c.relname='UserCustomRole')               AS rls_enabled,
  (SELECT count(*) FROM pg_policies WHERE tablename='UserCustomRole')       AS policy_count,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
     WHERE n.nspname='public' AND p.proname='set_user_custom_roles')        AS fn_exists;

-- EXPECTED: 0 rows. Every current holder was carried across.
SELECT u.user_id, u.custom_role_id
FROM "User" u
WHERE u.custom_role_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "UserCustomRole" x
                  WHERE x.user_id = u.user_id AND x.role_id = u.custom_role_id AND x.is_primary);


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- DROP FUNCTION IF EXISTS public.set_user_custom_roles(uuid, uuid, uuid[], uuid, uuid);
-- DROP TABLE IF EXISTS "UserCustomRole";
--
-- Safe while the app is rolled back too: User.custom_role_id still holds each
-- person's primary role, which is exactly what pre-038 code reads. Anyone who
-- held add-ons on a built-in role, or a second custom role, loses those extras.
-- ============================================================================
