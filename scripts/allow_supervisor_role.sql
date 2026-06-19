-- =====================================================================
-- Allow the 'supervisor' system role
-- =====================================================================
-- The app stores roles as free-text in "User".role and "Employee".role and
-- enforces access in the API layer (requireRole). If either table was created
-- with a CHECK constraint that only permits ('owner','manager','employee'),
-- inserting/updating a row to role = 'supervisor' will FAIL at the database
-- level — which makes the UI appear to "not save" the supervisor role.
--
-- This script is idempotent and safe to run even if no such constraint exists:
-- it finds any CHECK constraint on the role column of "User" / "Employee" and
-- drops it, then (optionally) re-adds one that includes 'supervisor'.
-- Run it in the Supabase SQL editor.
-- =====================================================================

-- 1) Drop any CHECK constraint referencing the "role" column on "User"
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE rel.relname = 'User'
      AND nsp.nspname = 'public'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public."User" DROP CONSTRAINT %I', c.conname);
    RAISE NOTICE 'Dropped constraint % on "User"', c.conname;
  END LOOP;
END $$;

-- 2) Drop any CHECK constraint referencing the "role" column on "Employee"
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE rel.relname = 'Employee'
      AND nsp.nspname = 'public'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public."Employee" DROP CONSTRAINT %I', c.conname);
    RAISE NOTICE 'Dropped constraint % on "Employee"', c.conname;
  END LOOP;
END $$;

-- 3) (Optional) Re-add constraints that explicitly allow the four roles.
--    Comment these out if you prefer the columns to remain free-text.
ALTER TABLE public."User"
  ADD CONSTRAINT user_role_check
  CHECK (role IN ('owner', 'manager', 'supervisor', 'employee'));

ALTER TABLE public."Employee"
  ADD CONSTRAINT employee_role_check
  CHECK (role IN ('manager', 'supervisor', 'employee'));

-- 4) Verify what roles currently exist
-- SELECT role, count(*) FROM public."User" GROUP BY role;
-- SELECT role, count(*) FROM public."Employee" GROUP BY role;
