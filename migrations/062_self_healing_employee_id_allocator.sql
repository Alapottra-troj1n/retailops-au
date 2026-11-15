-- ============================================================================
-- MIGRATION 062 — employee ID allocator can never fall behind live data
-- ============================================================================
-- WHY
--   On 2026-11-15 adding an employee by hand failed for Genesis Prime with
--   "Could not allocate an employee ID". Two faults combined:
--
--   1. The owner's Add form guessed the next id as max+1 over the employee
--      list it had loaded — one paginated page of 10, sorted by first name.
--      The highest id (GPP0016) sat on page 2, so the form kept sending a
--      taken id, and POST /api/employees inserted it without retry.
--      Fixed in the application: the id is now always allocated server-side.
--
--   2. Because those hand-added rows bypassed next_employee_serial, the
--      counter was left at 13 while GPP0016 existed. Invite / self-join would
--      have been handed 14, 15, 16 — three collisions out of five retries.
--
--   This migration makes the counter self-correcting: each allocation returns
--   GREATEST(counter, highest serial actually in "Employee") + 1. Whatever
--   writes an employee row in future — a new route, a manual SQL insert, a
--   data import — the next allocation steps past it instead of colliding.
--
-- SAFETY
--   CREATE OR REPLACE keeps the existing grants (authenticated, service_role;
--   anon was revoked in 020). Same signature and return type, so no
--   application change is needed. The extra max() reads one business's rows,
--   which is cheap at payroll scale. The counter row is still locked by the
--   upsert, so two concurrent callers still receive different numbers.
-- ============================================================================


-- ══════════════════════ STEP 1 — the allocator ══════════════════════

CREATE OR REPLACE FUNCTION next_employee_serial(p_business_id uuid)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    WITH live AS (
        SELECT coalesce(max((regexp_match(employee_id, '(\d{4})$'))[1]::int), 0) AS max_serial
        FROM "Employee"
        WHERE business_id = p_business_id
          AND employee_id ~ '\d{4}$'
    )
    INSERT INTO "EmployeeIdSequence" (business_id, last_serial, updated_at)
    SELECT p_business_id, live.max_serial + 1, now() FROM live
    ON CONFLICT (business_id) DO UPDATE
        SET last_serial = GREATEST("EmployeeIdSequence".last_serial, EXCLUDED.last_serial - 1) + 1,
            updated_at  = now()
    RETURNING last_serial;
$$;

COMMENT ON FUNCTION next_employee_serial(uuid) IS
    'Atomically allocate the next employee_id serial for a business. Never returns a serial at or below one already used in "Employee", even if rows were inserted without calling this (migration 062).';


-- ══════════════════════ STEP 2 — bring existing counters up to date ══════════════════════

UPDATE "EmployeeIdSequence" s
SET last_serial = m.max_serial,
    updated_at  = now()
FROM (
    SELECT business_id,
           max((regexp_match(employee_id, '(\d{4})$'))[1]::int) AS max_serial
    FROM "Employee"
    WHERE employee_id ~ '\d{4}$'
    GROUP BY business_id
) m
WHERE m.business_id = s.business_id
  AND s.last_serial < m.max_serial;


-- ══════════════════════ STEP 3 — verification ══════════════════════
-- EXPECTED: zero rows (no counter behind live data)

SELECT s.business_id, s.last_serial, m.max_serial
FROM "EmployeeIdSequence" s
JOIN (
    SELECT business_id,
           max((regexp_match(employee_id, '(\d{4})$'))[1]::int) AS max_serial
    FROM "Employee"
    WHERE employee_id ~ '\d{4}$'
    GROUP BY business_id
) m ON m.business_id = s.business_id
WHERE s.last_serial < m.max_serial;

-- EXPECTED: anon false, authenticated true
SELECT has_function_privilege('anon', 'next_employee_serial(uuid)', 'EXECUTE')          AS anon,
       has_function_privilege('authenticated', 'next_employee_serial(uuid)', 'EXECUTE') AS authenticated;


-- ══════════════════════ ROLLBACK ══════════════════════
-- Re-run STEP 4 of migration 018 to restore the plain counter.
