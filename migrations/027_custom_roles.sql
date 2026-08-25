-- ============================================================================
-- MIGRATION 027 — owner-defined custom roles with per-module access
-- ============================================================================
-- WHY
--   The app has exactly four roles, hardcoded as a TypeScript union in
--   types/database.ts:47 ('owner' | 'manager' | 'supervisor', plus an implicit
--   'employee' synthesised when a person has no "User" row). Access is decided
--   by fixed allow-lists — requireRole('owner','manager') in ~135 API routes and
--   a four-branch `allowed` expression in lib/supabase/middleware.ts:179-183.
--
--   There is no permission model at all. The single precedent is
--   User.can_order_liquor: one boolean an owner can grant an individual manager.
--
--   So an owner cannot express "this person runs the kitchen — let them edit the
--   roster and read timesheets, but never see payroll." Their only choices are
--   manager (too much) or employee (too little).
--
--   This adds a fifth role value, 'custom', backed by owner-created named roles
--   ("Head Chef", "Shift Lead", "Bookkeeper"), each carrying a module ->
--   none | read | write matrix that the owner edits from a new Roles screen.
--
-- WHY JSONB AND NOT A JOIN TABLE
--   The whole matrix is read as one blob on every request — it rides in
--   auth user_metadata so getAuthUser() keeps its no-DB-round-trip fast path
--   (lib/auth.ts:135). A "RolePermission" join table would add an N+1 on the hot
--   path for zero benefit; this repo has no ORM and every handler hand-writes
--   its queries.
--
-- MEASURED before writing, not assumed
--   - "User" exists with PK user_id and column business_id -> "Business".
--   - No table, column, type or policy named CustomRole / custom_role_id /
--     permissions exists anywhere in public (checked in STEP 1 below).
--   - `role` is a plain text column with no CHECK constraint and no Postgres
--     enum, so widening the union to include 'custom' needs no DDL on "User".
--     Grepping migrations/*.sql for `role` returns only get_user_role() and
--     OrderCategory.responsible_role.
--   - gen_random_uuid() is available (pgcrypto/pg13+); it is already used by
--     earlier migrations in this series.
--
-- SAFETY — purely additive
--   Creates one new table and adds one nullable column. Nothing is dropped,
--   renamed or re-typed. Every existing row keeps custom_role_id = NULL and is
--   therefore untouched by the new code path, which only engages when
--   User.role = 'custom'. The four built-in roles keep flowing through
--   requireRole() exactly as before.
--
-- ⚠️ APPLY THIS BEFORE DEPLOYING THE CODE.
--   can_order_liquor is the cautionary tale: it was added to the app without a
--   migration, so every read of it is wrapped in an
--   `error.message.includes('can_order_liquor')` retry-without-the-column
--   fallback — in lib/auth.ts (x2), lib/supabase/middleware.ts, and
--   app/api/employees/[id]/route.ts (x4). Do not create a second one of those.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: user_table 1, business_table 1, customrole_table 0,
--           custom_role_id_col 0, role_is_plain_text 1, gen_random_uuid_ok 1

SELECT
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='User')                     AS user_table,
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='Business')                 AS business_table,
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='CustomRole')               AS customrole_table,
  (SELECT count(*) FROM information_schema.columns
     WHERE table_schema='public' AND table_name='User'
       AND column_name='custom_role_id')                                    AS custom_role_id_col,
  (SELECT count(*) FROM information_schema.columns
     WHERE table_schema='public' AND table_name='User'
       AND column_name='role' AND data_type IN ('text','character varying')) AS role_is_plain_text,
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
     WHERE p.proname='gen_random_uuid')                                     AS gen_random_uuid_ok;


-- ══════════════════════ STEP 2 — the change ══════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS "CustomRole" (
    role_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  uuid NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    name         text NOT NULL,
    description  text,
    permissions  jsonb NOT NULL DEFAULT '{}'::jsonb,
    is_active    boolean NOT NULL DEFAULT true,
    created_by   uuid,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),

    -- A name is the only thing staff see, so an empty one is meaningless.
    CONSTRAINT customrole_name_not_blank CHECK (btrim(name) <> ''),
    -- The matrix must be an object, never an array/scalar. Legal module keys and
    -- levels are validated in lib/permissions — Postgres only guarantees shape.
    CONSTRAINT customrole_permissions_is_object CHECK (jsonb_typeof(permissions) = 'object')
);

COMMENT ON TABLE  "CustomRole" IS
    'Owner-defined roles. User.role = ''custom'' plus User.custom_role_id points here. The owner supplies `name`; `permissions` maps a module key to none|read|write.';
COMMENT ON COLUMN "CustomRole".name IS
    'Owner-supplied display name, e.g. "Head Chef". This is what staff and the Roles screen show — ''custom'' is only the internal role value.';
COMMENT ON COLUMN "CustomRole".permissions IS
    'Module access matrix, e.g. {"roster":"write","timesheets":"read"}. Keys are ModuleKey from lib/permissions/modules.ts; values are none|read|write. A missing key means no access.';
COMMENT ON COLUMN "CustomRole".is_active IS
    'Soft delete. Roles are never hard-deleted so AuditLog rows referencing them stay resolvable.';

-- Two active roles in one business may not share a name (case-insensitively) —
-- the owner picks a role by name, so duplicates are unusable. Partial on
-- is_active so a soft-deleted "Head Chef" does not block creating a new one.
CREATE UNIQUE INDEX IF NOT EXISTS customrole_business_name_active_uniq
    ON "CustomRole" (business_id, lower(name))
    WHERE is_active;

-- Every handler filters by business_id (see lib/tenant.ts); this backs that.
CREATE INDEX IF NOT EXISTS customrole_business_idx
    ON "CustomRole" (business_id);

ALTER TABLE "User"
    ADD COLUMN IF NOT EXISTS custom_role_id uuid
        REFERENCES "CustomRole"(role_id) ON DELETE SET NULL;

COMMENT ON COLUMN "User".custom_role_id IS
    'Set only when role = ''custom''. ON DELETE SET NULL means a hard-deleted role degrades the user to no permissions rather than orphaning the FK — but the Roles API soft-deletes and refuses while users are still assigned.';

-- Finds everyone holding a role when its matrix changes, which is what
-- syncUsersWithCustomRole() in lib/auth.ts does after every role edit.
CREATE INDEX IF NOT EXISTS user_custom_role_idx
    ON "User" (custom_role_id)
    WHERE custom_role_id IS NOT NULL;

-- Pattern A tenant isolation, matching migrations/004_visitor_log.sql:184 and
-- 024. Defence in depth only: the app reads this table through
-- createAdminClient() (RLS bypassed), so the load-bearing guard is the
-- .eq('business_id', authUser.business_id) in every handler.
ALTER TABLE "CustomRole" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Business Isolation for CustomRole" ON "CustomRole";
CREATE POLICY "Business Isolation for CustomRole"
    ON "CustomRole"
    FOR ALL
    TO authenticated
    USING      (business_id = get_user_business_id())
    WITH CHECK (business_id = get_user_business_id());

COMMIT;


-- ══════════════════════ STEP 3 — verify ══════════════════════
-- EXPECTED: customrole_table 1, custom_role_id_col 1, rls_enabled true,
--           policy_count 1, unique_idx 1, fk_to_customrole 1

SELECT
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='CustomRole')               AS customrole_table,
  (SELECT count(*) FROM information_schema.columns
     WHERE table_schema='public' AND table_name='User'
       AND column_name='custom_role_id')                                    AS custom_role_id_col,
  (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='public' AND c.relname='CustomRole')                   AS rls_enabled,
  (SELECT count(*) FROM pg_policies WHERE tablename='CustomRole')           AS policy_count,
  (SELECT count(*) FROM pg_indexes WHERE tablename='CustomRole'
     AND indexname='customrole_business_name_active_uniq')                  AS unique_idx,
  (SELECT count(*) FROM information_schema.table_constraints tc
     JOIN information_schema.constraint_column_usage ccu
       ON ccu.constraint_name = tc.constraint_name
     WHERE tc.table_name='User' AND tc.constraint_type='FOREIGN KEY'
       AND ccu.table_name='CustomRole')                                     AS fk_to_customrole;

-- EXPECTED: 0 rows. Nothing is assigned a custom role yet.
SELECT user_id, role, custom_role_id FROM "User" WHERE custom_role_id IS NOT NULL;


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- ALTER TABLE "User" DROP COLUMN IF EXISTS custom_role_id;
-- DROP TABLE IF EXISTS "CustomRole";
--
-- Safe ONLY while no user has role = 'custom'. Reverting after roles have been
-- assigned strands those users: their role value stays 'custom' with nothing to
-- resolve it against, so getAuthUser() returns a user with an empty permission
-- map and they lose all access without being told why. Demote them first:
--   UPDATE "User" SET role = 'employee' WHERE role = 'custom';
--   -- then re-run syncUserMetadata for each, or they keep the stale cached role.
-- ============================================================================
