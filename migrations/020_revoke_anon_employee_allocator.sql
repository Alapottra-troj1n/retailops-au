-- ============================================================================
-- MIGRATION 020 — close anon access to the employee ID allocator
-- ============================================================================
-- WHY
--   Migration 018 meant to restrict `next_employee_serial` to signed-in callers:
--
--       REVOKE ALL ON FUNCTION next_employee_serial(uuid) FROM public;
--       GRANT EXECUTE ON FUNCTION next_employee_serial(uuid)
--           TO authenticated, service_role;
--
--   That did not do it. `REVOKE ... FROM public` removes the grant held by the
--   PUBLIC pseudo-role, but Supabase's default privileges hand `EXECUTE` on new
--   functions in `public` to the `anon` ROLE explicitly, and an explicit role
--   grant is not touched by revoking from PUBLIC. The function shipped callable
--   by anyone at /rest/v1/rpc/next_employee_serial — confirmed by the database
--   linter (0028_anon_security_definer_function_executable) and by
--   has_function_privilege('anon', ...) returning true.
--
--   It is SECURITY DEFINER, so an anonymous caller could increment any
--   business's counter at will: burning employee_id serials, leaving visible
--   gaps in staff numbering, and given enough calls walking `last_serial`
--   toward integer overflow. No data is disclosed and no Employee row is
--   written, but it is an unauthenticated write to a table nothing else may
--   touch.
--
-- SAFETY
--   Nothing legitimate calls this as `anon`. All three creation routes reach it
--   through a signed-in server client behind requireRole(), or through the
--   service_role admin client in the public self-join path — service_role
--   bypasses this grant entirely. See lib/utils/employee-id.ts.
--
--   `consume_rate_limit` is deliberately left executable by anon: login,
--   register and join all call it before the caller has a session. That one is
--   working as designed, and migration 019 says so.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: anon_can_execute true (this is the defect being fixed)

SELECT has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_execute
FROM pg_proc p
WHERE p.proname = 'next_employee_serial';


-- ══════════════════════ STEP 2 — revoke ══════════════════════

REVOKE EXECUTE ON FUNCTION next_employee_serial(uuid) FROM anon;


-- ══════════════════════ STEP 3 — verification ══════════════════════
-- EXPECTED: anon false, authenticated true, service_role true

SELECT r.rolname AS grantee,
       has_function_privilege(r.rolname, p.oid, 'EXECUTE') AS can_execute
FROM pg_proc p
CROSS JOIN (SELECT unnest(ARRAY['anon','authenticated','service_role']) AS rolname) r
WHERE p.proname = 'next_employee_serial'
ORDER BY r.rolname;


-- ══════════════════════ ROLLBACK ══════════════════════
-- Reverting re-opens unauthenticated serial burning. There is no reason to.
--
-- GRANT EXECUTE ON FUNCTION next_employee_serial(uuid) TO anon;
