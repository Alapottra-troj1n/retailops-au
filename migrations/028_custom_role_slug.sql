-- ============================================================================
-- MIGRATION 028 — URL slug for custom roles
-- ============================================================================
-- WHY
--   Migration 027 gave owners named roles, but a custom role still browsed the
--   app under the route group whose PAGES it reuses — so a "Business Developer"
--   saw /owner/sales in the address bar. That reads as a lie to anyone who is
--   not an owner, and it leaks the internal route layout.
--
--   This adds a slug so each role browses under its own name:
--
--       /business-developer/sales      instead of   /owner/sales
--       /head-chef/roster              instead of   /manager/roster
--
--   The pages are NOT duplicated. lib/supabase/middleware.ts rewrites the slug
--   URL onto the canonical path, so the browser shows one thing and Next renders
--   the other. Nothing is added under app/.
--
-- WHY A STORED COLUMN AND NOT slugify(name) AT READ TIME
--   The slug is the first segment of a URL, so it has to be unique within the
--   business and must not collide with a real top-level route (owner, manager,
--   api, login, ...). Both are constraints, and constraints belong on the row.
--   Deriving it on every read would also mean two roles named "Head Chef" and
--   "Head  Chef" silently sharing a URL.
--
-- MEASURED before writing, not assumed
--   - "CustomRole" exists with columns role_id, business_id, name, is_active
--     (migration 027, applied as 20260825110501_custom_roles).
--   - No column named slug exists on it (checked in STEP 1).
--
-- SAFETY — additive, with one backfill
--   Adds a nullable column, backfills it from `name`, then adds the partial
--   unique index. The backfill runs before the index so an existing pair of
--   roles that slugify to the same string would fail the index rather than be
--   silently merged — if that happens, rename one and re-run. On a database
--   where 027 has just been applied there are no rows and the backfill is a
--   no-op.
--
-- ⚠️ APPLY THIS BEFORE DEPLOYING THE CODE, same as 027.
--   A NULL slug degrades safely — the middleware falls back to the canonical
--   /owner and /manager paths — but the pretty URLs simply will not appear.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: customrole_table 1, slug_col 0

SELECT
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='CustomRole')   AS customrole_table,
  (SELECT count(*) FROM information_schema.columns
     WHERE table_schema='public' AND table_name='CustomRole'
       AND column_name='slug')                                  AS slug_col;


-- ══════════════════════ STEP 2 — the change ══════════════════════

BEGIN;

ALTER TABLE "CustomRole" ADD COLUMN IF NOT EXISTS slug text;

COMMENT ON COLUMN "CustomRole".slug IS
    'First URL segment for this role, e.g. "business-developer". Derived from `name` by slugify() in lib/permissions/modules.ts and kept in sync on rename. Must not collide with a real top-level route — RESERVED_SLUGS in that file is the authority, enforced in the API rather than here because the list is a property of the app''s routes, not of the data.';

-- Backfill: lowercase, non-alphanumerics to single hyphens, trimmed. Mirrors
-- slugify() closely enough for existing rows; the app rewrites it on next save.
UPDATE "CustomRole"
SET slug = trim(both '-' from regexp_replace(lower(name), '[^a-z0-9]+', '-', 'g'))
WHERE slug IS NULL;

-- One active role per business per slug. Partial on is_active for the same
-- reason as the name index: a soft-deleted role must not reserve its URL.
CREATE UNIQUE INDEX IF NOT EXISTS customrole_business_slug_active_uniq
    ON "CustomRole" (business_id, slug)
    WHERE is_active AND slug IS NOT NULL;

COMMIT;


-- ══════════════════════ STEP 3 — verify ══════════════════════
-- EXPECTED: slug_col 1, slug_idx 1, null_slugs 0

SELECT
  (SELECT count(*) FROM information_schema.columns
     WHERE table_schema='public' AND table_name='CustomRole'
       AND column_name='slug')                                  AS slug_col,
  (SELECT count(*) FROM pg_indexes WHERE tablename='CustomRole'
     AND indexname='customrole_business_slug_active_uniq')      AS slug_idx,
  (SELECT count(*) FROM "CustomRole" WHERE is_active AND slug IS NULL) AS null_slugs;

-- EXPECTED: 0 rows. Any row listed here has a slug that shadows a real route
-- and must be renamed — the app would never generate one, but a hand-written
-- INSERT could.
SELECT role_id, name, slug FROM "CustomRole"
WHERE is_active AND slug IN (
    'api','employee','forgot-password','kiosk','login','manager','onboarding',
    'owner','pricing','profile','register','reset-password','supervisor'
);


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- DROP INDEX IF EXISTS customrole_business_slug_active_uniq;
-- ALTER TABLE "CustomRole" DROP COLUMN IF EXISTS slug;
--
-- Safe at any time. Reverting drops the pretty URLs and custom roles fall back
-- to browsing under /owner and /manager, which is exactly the pre-028 behaviour
-- — no user loses access. Any bookmark of a slug URL stops resolving.
-- ============================================================================
