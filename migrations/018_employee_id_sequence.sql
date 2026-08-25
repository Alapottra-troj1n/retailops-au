-- ============================================================================
-- MIGRATION 018 — atomic per-business employee ID allocation
-- ============================================================================
-- WHY
--   All three routes that create an employee allocate the ID the same way:
--
--       SELECT employee_id FROM "Employee" WHERE business_id = ...   -- read max
--       INSERT INTO "Employee" (employee_id, ...) VALUES (max + 1)   -- act
--
--   That is check-then-act against a PRIMARY KEY. Two people added in the same
--   moment read the same maximum, build the same ID, and the second insert dies
--   on employee_pkey. The application now retries, which makes the failure
--   recoverable — but a retry loop is a workaround for the read being stale,
--   not a fix for it. Under a bulk invite of twenty staff it is also twenty
--   full-table reads.
--
--   A counter the database owns removes the race instead of recovering from it:
--   the increment and the read are one statement, so two callers cannot be
--   handed the same number.
--
-- SAFETY
--   Additive. The seed in STEP 3 sets each business's counter to the highest
--   serial already in use, so the first allocated ID continues the existing
--   run rather than colliding with it.
--
--   The routes keep working before this is applied: they call the function and
--   fall back to the scan-and-retry path if it is missing, so deploy order does
--   not matter. Remove the fallback only once this has run everywhere.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: sequence_table 0, allocator 0

SELECT
  (SELECT count(*) FROM information_schema.tables
    WHERE table_schema='public' AND table_name='EmployeeIdSequence')      AS sequence_table,
  (SELECT count(*) FROM pg_proc
    WHERE proname='next_employee_serial')                                 AS allocator;


-- Highest serial currently in use per business — what STEP 3 must reproduce.
SELECT business_id,
       count(*)                                                        AS employees,
       coalesce(max((regexp_match(employee_id, '(\d{4})$'))[1]::int), 0) AS max_serial
FROM "Employee"
GROUP BY business_id
ORDER BY business_id;


-- ══════════════════════ STEP 2 — the counter ══════════════════════

CREATE TABLE IF NOT EXISTS "EmployeeIdSequence" (
    business_id uuid PRIMARY KEY REFERENCES "Business"(business_id) ON DELETE CASCADE,
    last_serial integer NOT NULL DEFAULT 0 CHECK (last_serial >= 0),
    updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE "EmployeeIdSequence" IS
    'Last employee_id serial handed out per business. Written only by next_employee_serial(). Not a Postgres SEQUENCE because the counter is per business, and sequences cannot be parameterised.';


-- ══════════════════════ STEP 3 — seed from existing data ══════════════════════
-- Every business starts where its existing employees left off. Run BEFORE the
-- application starts calling the allocator, or the first call restarts from 1
-- and collides with a live row.

INSERT INTO "EmployeeIdSequence" (business_id, last_serial)
SELECT b.business_id,
       coalesce(
           (SELECT max((regexp_match(e.employee_id, '(\d{4})$'))[1]::int)
              FROM "Employee" e
             WHERE e.business_id = b.business_id
               AND e.employee_id ~ '\d{4}$'),
           0
       )
FROM "Business" b
ON CONFLICT (business_id) DO UPDATE
    SET last_serial = GREATEST("EmployeeIdSequence".last_serial, EXCLUDED.last_serial);


-- ══════════════════════ STEP 4 — the allocator ══════════════════════
--
-- One statement, so two concurrent callers cannot receive the same number: the
-- second blocks on the row lock the first holds and reads the incremented value
-- once it commits.
--
-- A business with no row yet (created after the seed) starts at 1 via the
-- INSERT branch. SECURITY DEFINER so it can be called with the anon/auth role
-- without opening the table itself for writing.

CREATE OR REPLACE FUNCTION next_employee_serial(p_business_id uuid)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    INSERT INTO "EmployeeIdSequence" (business_id, last_serial, updated_at)
    VALUES (p_business_id, 1, now())
    ON CONFLICT (business_id) DO UPDATE
        SET last_serial = "EmployeeIdSequence".last_serial + 1,
            updated_at  = now()
    RETURNING last_serial;
$$;

COMMENT ON FUNCTION next_employee_serial(uuid) IS
    'Atomically allocate the next employee_id serial for a business. Replaces the read-max-then-insert race in the three employee creation routes.';

REVOKE ALL ON FUNCTION next_employee_serial(uuid) FROM public;
GRANT EXECUTE ON FUNCTION next_employee_serial(uuid) TO authenticated, service_role;


-- The table is written only through the function above.
ALTER TABLE "EmployeeIdSequence" ENABLE ROW LEVEL SECURITY;


-- ══════════════════════ STEP 5 — verification ══════════════════════
-- EXPECTED: sequence_table 1, allocator 1, and seeded = number of businesses

SELECT
  (SELECT count(*) FROM information_schema.tables
    WHERE table_schema='public' AND table_name='EmployeeIdSequence') AS sequence_table,
  (SELECT count(*) FROM pg_proc WHERE proname='next_employee_serial') AS allocator,
  (SELECT count(*) FROM "EmployeeIdSequence")                         AS seeded,
  (SELECT count(*) FROM "Business")                                   AS businesses;


-- Every counter must be at or above the highest serial actually in use. Any row
-- returned here means the next allocation would collide with a live employee.
SELECT s.business_id, s.last_serial, m.max_serial
FROM "EmployeeIdSequence" s
JOIN (
    SELECT business_id,
           coalesce(max((regexp_match(employee_id, '(\d{4})$'))[1]::int), 0) AS max_serial
    FROM "Employee"
    WHERE employee_id ~ '\d{4}$'
    GROUP BY business_id
) m ON m.business_id = s.business_id
WHERE s.last_serial < m.max_serial;


-- ══════════════════════ ROLLBACK ══════════════════════
-- Safe: the routes fall back to scan-and-retry when the function is absent.
--
-- DROP FUNCTION IF EXISTS next_employee_serial(uuid);
-- DROP TABLE IF EXISTS "EmployeeIdSequence";
