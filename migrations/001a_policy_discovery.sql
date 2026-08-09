-- ============================================================================
-- Run this before migration 001. Read-only. Paste the result back.
-- ============================================================================
-- WHY THIS IS NEEDED
--   RLS is enabled and enforcing across the schema (verified: the anon key sees
--   0 rows on all 12 tables checked, including Business which has 7).
--
--   So the new OrderReport table MUST have RLS too — a new table with no policy
--   in a 7-tenant database would be the only unprotected one.
--
--   But the policy has to be right, and this matters more than usual:
--   app/api/attendance/me/route.ts reads order reports through the USER-scoped
--   client, and that read feeds a FAIL-CLOSED clock-out gate. Get the policy
--   wrong and every employee using the self-service clock-out is blocked.
--
--   Rather than guess at your JWT claim shape, 001 will mirror whatever AuditLog
--   already does — that table is read on exactly the same path today and works.
-- ============================================================================


-- Q1 — existing policies on the tables 001 will imitate.
SELECT tablename,
       policyname,
       cmd            AS applies_to,
       roles,
       qual           AS using_expression,
       with_check     AS with_check_expression
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('AuditLog', 'DailyOrderTask', 'OrderCategory')
ORDER BY tablename, policyname;


-- Q2 — confirm RLS is actually enabled (not just policy-less).
SELECT c.relname  AS table_name,
       c.relrowsecurity  AS rls_enabled,
       c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('AuditLog', 'DailyOrderTask', 'OrderCategory',
                    'ShiftChecklistItem', 'Employee')
ORDER BY c.relname;
