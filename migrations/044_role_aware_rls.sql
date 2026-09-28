-- 044 — Role-aware RLS for the roster / time / leave tables (ROSTER_AUDIT.md 1.1)
--
-- STATUS: written for review. NOT applied anywhere. Read 044_role_aware_rls.README.md
--         (rollout order, breakage table, rollback) before running.
--
-- THE PROBLEM
--   Every table below had exactly one policy:
--
--       "Business Isolation for <T>"  FOR ALL TO authenticated
--       USING / WITH CHECK (business_id = get_user_business_id())
--
--   and `authenticated` holds INSERT/UPDATE/DELETE on all of them. The API routes
--   do the role checks, but the browser holds a normal Supabase session and the
--   public anon key, so any signed-in employee can call PostgREST directly and
--     - read every DRAFT shift of the business,
--     - UPDATE "Shift".employee_id, INSERT/DELETE shifts and rosters,
--     - UPDATE "TimeSheet".actual_hours / gross_pay, approve their own leave,
--     - back-date their own AttendanceLog clock-ins, tick colleagues' tasks, …
--
-- WHAT THIS DOES
--   Replaces the single FOR ALL policy on each table with one policy per command,
--   built from four questions:
--
--     rls_is_admin()          owner / manager           -> whole business, as today
--     rls_role()='supervisor' supervisor                -> what the supervisor screens use
--     rls_can(mods, rank)     custom-role matrix         -> exactly the modules whose API
--     rls_can_read(mods)        (base 'custom' OR an       routes reach this table through
--                                add-on held by a           the COOKIE client (audited —
--                                manager/supervisor/        see the README table)
--                                employee, migration 038)
--     rls_employee_id()       the caller's own Employee  -> own rows + published shifts
--
--   Every branch is additionally AND-ed with business_id = rls_business_id().
--
-- DESIGN DECISIONS (each one is load-bearing — do not "simplify" without reading)
--
--   1. business_id comes ONLY from app_metadata (service-role written). The old
--      get_user_business_id() / get_user_role() still fall back to user_metadata,
--      which any user can rewrite with supabase.auth.updateUser() (see 029). The
--      new policies do not use them. The old helpers are left untouched so every
--      other table's policies behave exactly as before.
--
--   2. Role and custom-role permissions are read from the DATABASE ("User",
--      "UserCustomRole", "CustomRole"), not from the JWT. getAuthUser() reads the
--      user fresh from GoTrue on every request, so a promotion or a newly granted
--      add-on is live in the app immediately. A JWT-based policy would keep the
--      old role until the access token refreshes (up to the JWT expiry, default
--      1 h) and in that window the app would authorise requests that the DB then
--      silently filters to zero rows. Reading the DB keeps the two in step.
--      The role falls back to app_metadata.role only for accounts with no "User"
--      row (today: 14 employees and 1 owner, all of which carry app_metadata.role).
--
--   3. Module lists mirror lib/permissions/modules.ts:
--        - level ranks:  read=1, edit=2, write=3 ('none'/unknown = no grant)
--        - a WRITE need is met by edit (rank 2); the API's 'delete' need is met by
--          write (rank 3). Policies below use rank 2 for every mutation, i.e. they
--          are never NARROWER than the API (the API still enforces delete=write).
--        - implied reads (ModuleDef.requires, one hop, read only) are encoded in
--          rls_can_read(). KEEP IN SYNC with MODULES[*].requires.
--        - ownerOnly modules (audit, settings) never count.
--
--   4. Plain employees: SELECT their own rows, and every PUBLISHED shift of their
--      business (daily-orders and the colleague/cover views need other people's
--      published shifts; drafts are never visible — including their own). They
--      cannot INSERT/UPDATE/DELETE "Shift", "Roster", "TimeSheet",
--      "ShiftSwapRequest", "ShiftTaskOverride". The only self-writes kept are the
--      ones a live code path performs with the cookie client:
--        AttendanceLog  INSERT own clock event, stamped within ±10 min of now()
--        LeaveRequest   INSERT own PENDING request; DELETE own PENDING, unpaid
--        ShiftChecklistItem UPDATE items on their own PUBLISHED shift
--        employee_availability INSERT/UPDATE own
--        notifications  UPDATE/DELETE own
--
--   5. notifications INSERT stays business-wide. lib/notifications.ts
--      createNotification() inserts rows for OTHER users (managers, colleagues)
--      through the caller's cookie client — an employee clocking in or requesting
--      leave notifies their managers. Narrowing INSERT needs that function moved
--      to the admin client first (README, follow-up F1).
--
--   6. 'shifts' (My Shifts) is kept in the Shift/Roster/checklist WRITE lists
--      because the live /api/shift/* write routes still admit it
--      (requireAnyPermission(['roster','shifts'], 'write', …) — ROSTER_AUDIT 1.2).
--      Remove it in a follow-up once the 1.2 route change has deployed (F2).
--
-- Idempotent: every policy is dropped before it is created, functions are
-- CREATE OR REPLACE. One transaction: there is never a moment with no policy.

BEGIN;

-- ═════════════════════════════════════════════════════════════════════════════
-- 1. Helpers
-- ═════════════════════════════════════════════════════════════════════════════

-- The caller's business, from app_metadata ONLY (never user_metadata).
CREATE OR REPLACE FUNCTION public.rls_business_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
BEGIN
  RETURN nullif(
    current_setting('request.jwt.claims', true)::jsonb -> 'app_metadata' ->> 'business_id',
    ''
  )::uuid;
EXCEPTION
  WHEN OTHERS THEN
    RETURN NULL;
END;
$function$;

-- The caller's base role: "User".role in their business, else app_metadata.role.
-- SECURITY DEFINER so it can read "User" regardless of that table's own RLS.
CREATE OR REPLACE FUNCTION public.rls_role()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid  uuid := auth.uid();
  v_bid  uuid := public.rls_business_id();
  v_role text;
BEGIN
  IF v_uid IS NULL OR v_bid IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT nullif(u.role, '') INTO v_role
  FROM public."User" u
  WHERE u.user_id = v_uid
    AND u.business_id = v_bid;

  IF v_role IS NULL THEN
    v_role := nullif(
      current_setting('request.jwt.claims', true)::jsonb -> 'app_metadata' ->> 'role',
      ''
    );
  END IF;

  RETURN v_role;
EXCEPTION
  WHEN OTHERS THEN
    RETURN NULL;
END;
$function$;

-- The caller's own Employee id in their business (Employee.user_id is unique).
CREATE OR REPLACE FUNCTION public.rls_employee_id()
RETURNS character varying
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT e.employee_id
  FROM public."Employee" e
  WHERE e.user_id = auth.uid()
    AND e.business_id = public.rls_business_id()
  LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION public.rls_is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT coalesce(public.rls_role() IN ('owner', 'manager'), false);
$function$;

-- Merged custom-role matrix as { module: rank } — the SQL twin of
-- mergePermissions(): highest level per module across every ACTIVE role held in
-- this business. Only base roles that can hold custom roles get one (an owner
-- never does — canHoldCustomRoles()).
CREATE OR REPLACE FUNCTION public.rls_module_ranks()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN public.rls_role() IN ('manager', 'supervisor', 'employee', 'custom') THEN
      coalesce((
        SELECT jsonb_object_agg(m.module, m.rank)
        FROM (
          SELECT g.key AS module,
                 max(CASE g.value WHEN 'read' THEN 1 WHEN 'edit' THEN 2 WHEN 'write' THEN 3 END) AS rank
          FROM public."UserCustomRole" ucr
          JOIN public."CustomRole" cr
            ON cr.role_id = ucr.role_id
           AND cr.business_id = ucr.business_id
          CROSS JOIN LATERAL jsonb_each_text(
            CASE WHEN jsonb_typeof(cr.permissions::jsonb) = 'object' THEN cr.permissions::jsonb ELSE '{}'::jsonb END
          ) AS g(key, value)
          WHERE ucr.user_id = auth.uid()
            AND ucr.business_id = public.rls_business_id()
            AND cr.is_active
            AND g.value IN ('read', 'edit', 'write')
            AND g.key NOT IN ('audit', 'settings')          -- ownerOnly, never grantable
          GROUP BY g.key
        ) m
      ), '{}'::jsonb)
    ELSE '{}'::jsonb
  END;
$function$;

-- Direct grant of at least `min_rank` on any of `mods`.
--   min_rank 1 = read, 2 = edit (the API's 'write' need), 3 = write ('delete' need)
CREATE OR REPLACE FUNCTION public.rls_can(mods text[], min_rank integer)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM jsonb_each_text(public.rls_module_ranks()) AS g(key, value)
    WHERE g.key = ANY (mods)
      AND g.value::integer >= min_rank
  );
$function$;

-- Read access as hasApiAccess(perms, mod, 'read') decides it: a direct read
-- grant, OR a read grant on a module that `requires` one of `mods` (one hop).
-- KEEP IN SYNC with MODULES[*].requires in lib/permissions/modules.ts.
CREATE OR REPLACE FUNCTION public.rls_can_read(mods text[])
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT public.rls_can(mods, 1)
      OR EXISTS (
        SELECT 1
        FROM (VALUES
          ('dashboard',   'shifts'),
          ('roster',      'employees'),
          ('roster',      'availability'),
          ('shifts',      'attendance'),
          ('shifts',      'orders'),
          ('attendance',  'employees'),
          ('attendance',  'shifts'),
          ('attendance',  'checklists'),
          ('timesheets',  'employees'),
          ('analytics',   'sales'),
          ('checklists',  'roster'),
          ('checklists',  'compliance'),
          ('checklists',  'order_guide'),
          ('order_guide', 'orders')
        ) AS req(parent, dep)
        JOIN jsonb_each_text(public.rls_module_ranks()) AS g(key, value)
          ON g.key = req.parent
        WHERE req.dep = ANY (mods)
          AND g.value::integer >= 1
      );
$function$;

REVOKE ALL ON FUNCTION public.rls_business_id()          FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rls_role()                 FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rls_employee_id()          FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rls_is_admin()             FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rls_module_ranks()         FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rls_can(text[], integer)   FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rls_can_read(text[])       FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rls_business_id()        TO authenticated;
GRANT EXECUTE ON FUNCTION public.rls_role()               TO authenticated;
GRANT EXECUTE ON FUNCTION public.rls_employee_id()        TO authenticated;
GRANT EXECUTE ON FUNCTION public.rls_is_admin()           TO authenticated;
GRANT EXECUTE ON FUNCTION public.rls_module_ranks()       TO authenticated;
GRANT EXECUTE ON FUNCTION public.rls_can(text[], integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rls_can_read(text[])     TO authenticated;

-- Notation used below. Every helper call is wrapped in (SELECT …) so Postgres
-- evaluates it once per statement (initplan), not once per row.
--   B      business_id = (SELECT public.rls_business_id())
--   ADMIN  (SELECT public.rls_is_admin())
--   SUP    (SELECT public.rls_role()) = 'supervisor'
--   MEMBER (SELECT public.rls_role()) IS NOT NULL
--   ME     (SELECT public.rls_employee_id())

-- ═════════════════════════════════════════════════════════════════════════════
-- 2. "Shift"
-- ═════════════════════════════════════════════════════════════════════════════
DROP POLICY IF EXISTS "Business Isolation for Shift" ON public."Shift";
DROP POLICY IF EXISTS "Shift select" ON public."Shift";
DROP POLICY IF EXISTS "Shift insert" ON public."Shift";
DROP POLICY IF EXISTS "Shift update" ON public."Shift";
DROP POLICY IF EXISTS "Shift delete" ON public."Shift";

CREATE POLICY "Shift select" ON public."Shift"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_role()) = 'supervisor'
     OR (SELECT public.rls_can_read(ARRAY['roster','shifts','attendance','orders','dashboard','analytics',
                                          'leave','checklists','timesheets','order_guide','approvals']))
     OR (SELECT public.rls_can(ARRAY['employees'], 2))            -- hard-delete releases shifts (.select after update)
     OR (shift_status = 'published' AND (SELECT public.rls_role()) IS NOT NULL)
  )
);

CREATE POLICY "Shift insert" ON public."Shift"
FOR INSERT TO authenticated
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['roster','shifts'], 2))
  )
);

CREATE POLICY "Shift update" ON public."Shift"
FOR UPDATE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['roster','shifts','leave','employees'], 2))
  )
)
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['roster','shifts','leave','employees'], 2))
  )
);

CREATE POLICY "Shift delete" ON public."Shift"
FOR DELETE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['roster','shifts'], 2))     -- delete-many asks only 'write' (audit 1.4)
  )
);

-- ═════════════════════════════════════════════════════════════════════════════
-- 3. "Roster"  — the row is only dates + status; every member may read it
--               (shifts/me embeds it for the employee's own published shifts).
-- ═════════════════════════════════════════════════════════════════════════════
DROP POLICY IF EXISTS "Business Isolation for Roster" ON public."Roster";
DROP POLICY IF EXISTS "Roster select" ON public."Roster";
DROP POLICY IF EXISTS "Roster insert" ON public."Roster";
DROP POLICY IF EXISTS "Roster update" ON public."Roster";
DROP POLICY IF EXISTS "Roster delete" ON public."Roster";

CREATE POLICY "Roster select" ON public."Roster"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (SELECT public.rls_role()) IS NOT NULL
);

CREATE POLICY "Roster insert" ON public."Roster"
FOR INSERT TO authenticated
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['roster','shifts'], 2)))
);

CREATE POLICY "Roster update" ON public."Roster"
FOR UPDATE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['roster','shifts'], 2)))
)
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['roster','shifts'], 2)))
);

CREATE POLICY "Roster delete" ON public."Roster"
FOR DELETE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['roster','shifts'], 2)))
);

-- ═════════════════════════════════════════════════════════════════════════════
-- 4. "ShiftChecklistItem"
--    Readable wherever the parent shift is readable as PUBLISHED (daily-orders
--    lists every published shift's order tasks for the day); writable by an
--    employee only on their OWN published shift.
-- ═════════════════════════════════════════════════════════════════════════════
DROP POLICY IF EXISTS "Business Isolation for ShiftChecklistItem" ON public."ShiftChecklistItem";
DROP POLICY IF EXISTS "ShiftChecklistItem select" ON public."ShiftChecklistItem";
DROP POLICY IF EXISTS "ShiftChecklistItem insert" ON public."ShiftChecklistItem";
DROP POLICY IF EXISTS "ShiftChecklistItem update" ON public."ShiftChecklistItem";
DROP POLICY IF EXISTS "ShiftChecklistItem delete" ON public."ShiftChecklistItem";

CREATE POLICY "ShiftChecklistItem select" ON public."ShiftChecklistItem"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_role()) = 'supervisor'
     OR (SELECT public.rls_can_read(ARRAY['checklists','approvals','roster','shifts','orders','order_guide',
                                          'leave','attendance']))
     OR (SELECT public.rls_can(ARRAY['employees'], 2))
     OR (
          (SELECT public.rls_role()) IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM public."Shift" s
            WHERE s.shift_id = "ShiftChecklistItem".shift_id
              AND s.business_id = "ShiftChecklistItem".business_id
              AND s.shift_status = 'published'
          )
        )
  )
);

CREATE POLICY "ShiftChecklistItem insert" ON public."ShiftChecklistItem"
FOR INSERT TO authenticated
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['checklists','roster','shifts','leave','employees','order_guide','orders'], 2))
  )
);

CREATE POLICY "ShiftChecklistItem update" ON public."ShiftChecklistItem"
FOR UPDATE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_role()) = 'supervisor'                 -- compliance approve/reject resets the task
     OR (SELECT public.rls_can(ARRAY['checklists','approvals','roster','shifts','orders','order_guide',
                                     'leave','employees'], 2))
     OR EXISTS (
          SELECT 1 FROM public."Shift" s
          WHERE s.shift_id = "ShiftChecklistItem".shift_id
            AND s.business_id = "ShiftChecklistItem".business_id
            AND s.shift_status = 'published'
            AND s.employee_id = (SELECT public.rls_employee_id())
        )
  )
)
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_role()) = 'supervisor'
     OR (SELECT public.rls_can(ARRAY['checklists','approvals','roster','shifts','orders','order_guide',
                                     'leave','employees'], 2))
     OR EXISTS (
          SELECT 1 FROM public."Shift" s
          WHERE s.shift_id = "ShiftChecklistItem".shift_id
            AND s.business_id = "ShiftChecklistItem".business_id
            AND s.shift_status = 'published'
            AND s.employee_id = (SELECT public.rls_employee_id())
        )
  )
);

CREATE POLICY "ShiftChecklistItem delete" ON public."ShiftChecklistItem"
FOR DELETE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['checklists','roster','shifts','orders','order_guide','leave','employees'], 2))
  )
);

-- ═════════════════════════════════════════════════════════════════════════════
-- 5. "ShiftTaskOverride" — only the task-sync engine touches it, always on
--    behalf of a roster/checklist/leave/employee writer. No self access.
-- ═════════════════════════════════════════════════════════════════════════════
DROP POLICY IF EXISTS "Business Isolation for ShiftTaskOverride" ON public."ShiftTaskOverride";
DROP POLICY IF EXISTS "ShiftTaskOverride select" ON public."ShiftTaskOverride";
DROP POLICY IF EXISTS "ShiftTaskOverride insert" ON public."ShiftTaskOverride";
DROP POLICY IF EXISTS "ShiftTaskOverride update" ON public."ShiftTaskOverride";
DROP POLICY IF EXISTS "ShiftTaskOverride delete" ON public."ShiftTaskOverride";

CREATE POLICY "ShiftTaskOverride select" ON public."ShiftTaskOverride"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can_read(ARRAY['roster','shifts','checklists','leave','order_guide']))
     OR (SELECT public.rls_can(ARRAY['employees'], 2))
  )
);

CREATE POLICY "ShiftTaskOverride insert" ON public."ShiftTaskOverride"
FOR INSERT TO authenticated
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin())
       OR (SELECT public.rls_can(ARRAY['roster','shifts','checklists','leave','employees','order_guide'], 2)))
);

CREATE POLICY "ShiftTaskOverride update" ON public."ShiftTaskOverride"
FOR UPDATE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin())
       OR (SELECT public.rls_can(ARRAY['roster','shifts','checklists','leave','employees','order_guide'], 2)))
)
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin())
       OR (SELECT public.rls_can(ARRAY['roster','shifts','checklists','leave','employees','order_guide'], 2)))
);

CREATE POLICY "ShiftTaskOverride delete" ON public."ShiftTaskOverride"
FOR DELETE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin())
       OR (SELECT public.rls_can(ARRAY['roster','shifts','checklists','leave','employees','order_guide'], 2)))
);

-- ═════════════════════════════════════════════════════════════════════════════
-- 6. "ShiftSwapRequest" — every employee-side write goes through
--    /api/shifts/swaps* on the ADMIN client, so staff get read-only self access:
--    swaps they asked for, swaps offered to them, and open offers (no target).
-- ═════════════════════════════════════════════════════════════════════════════
DROP POLICY IF EXISTS "Business Isolation for ShiftSwapRequest" ON public."ShiftSwapRequest";
DROP POLICY IF EXISTS "ShiftSwapRequest select" ON public."ShiftSwapRequest";
DROP POLICY IF EXISTS "ShiftSwapRequest insert" ON public."ShiftSwapRequest";
DROP POLICY IF EXISTS "ShiftSwapRequest update" ON public."ShiftSwapRequest";
DROP POLICY IF EXISTS "ShiftSwapRequest delete" ON public."ShiftSwapRequest";

CREATE POLICY "ShiftSwapRequest select" ON public."ShiftSwapRequest"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can_read(ARRAY['dashboard','roster','shifts','approvals']))
     OR (SELECT public.rls_can(ARRAY['employees'], 2))
     OR requester_id       = (SELECT public.rls_employee_id())
     OR target_employee_id = (SELECT public.rls_employee_id())
     OR (target_employee_id IS NULL AND (SELECT public.rls_role()) IS NOT NULL)
  )
);

CREATE POLICY "ShiftSwapRequest insert" ON public."ShiftSwapRequest"
FOR INSERT TO authenticated
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND (SELECT public.rls_is_admin())
);

CREATE POLICY "ShiftSwapRequest update" ON public."ShiftSwapRequest"
FOR UPDATE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['roster','shifts'], 2)))
)
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['roster','shifts'], 2)))
);

CREATE POLICY "ShiftSwapRequest delete" ON public."ShiftSwapRequest"
FOR DELETE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['roster','shifts','employees'], 2)))
);

-- ═════════════════════════════════════════════════════════════════════════════
-- 7. "TimeSheet" — staff read their own; nobody but timesheet/payroll writers
--    changes one.
-- ═════════════════════════════════════════════════════════════════════════════
DROP POLICY IF EXISTS "Business Isolation for TimeSheet" ON public."TimeSheet";
DROP POLICY IF EXISTS "TimeSheet select" ON public."TimeSheet";
DROP POLICY IF EXISTS "TimeSheet insert" ON public."TimeSheet";
DROP POLICY IF EXISTS "TimeSheet update" ON public."TimeSheet";
DROP POLICY IF EXISTS "TimeSheet delete" ON public."TimeSheet";

CREATE POLICY "TimeSheet select" ON public."TimeSheet"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can_read(ARRAY['timesheets','analytics','dashboard','payroll']))
     OR (SELECT public.rls_can(ARRAY['employees'], 2))
     OR employee_id = (SELECT public.rls_employee_id())
  )
);

CREATE POLICY "TimeSheet insert" ON public."TimeSheet"
FOR INSERT TO authenticated
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['timesheets'], 2)))
);

CREATE POLICY "TimeSheet update" ON public."TimeSheet"
FOR UPDATE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['timesheets','payroll'], 2)))
)
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['timesheets','payroll'], 2)))
);

CREATE POLICY "TimeSheet delete" ON public."TimeSheet"
FOR DELETE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['timesheets','employees'], 2)))
);

-- ═════════════════════════════════════════════════════════════════════════════
-- 8. "AttendanceLog"
--    Employee self-INSERT is what /api/attendance/me does (timestamp = server
--    now, override_by NULL). The ±10 min window stops a direct PostgREST call
--    from back-dating a clock-in — timesheets and pay are derived from these rows.
--    A supervisor may insert/correct their OWN logs (the /api/attendance routes
--    confine them to employee_id = their own).
-- ═════════════════════════════════════════════════════════════════════════════
DROP POLICY IF EXISTS "Business Isolation for AttendanceLog" ON public."AttendanceLog";
DROP POLICY IF EXISTS "AttendanceLog select" ON public."AttendanceLog";
DROP POLICY IF EXISTS "AttendanceLog insert" ON public."AttendanceLog";
DROP POLICY IF EXISTS "AttendanceLog update" ON public."AttendanceLog";
DROP POLICY IF EXISTS "AttendanceLog delete" ON public."AttendanceLog";

CREATE POLICY "AttendanceLog select" ON public."AttendanceLog"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can_read(ARRAY['attendance','roster','timesheets']))
     OR (SELECT public.rls_can(ARRAY['employees'], 2))
     OR employee_id = (SELECT public.rls_employee_id())
  )
);

CREATE POLICY "AttendanceLog insert" ON public."AttendanceLog"
FOR INSERT TO authenticated
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['attendance'], 2))
     OR (
          employee_id = (SELECT public.rls_employee_id())
          AND (
                (SELECT public.rls_role()) = 'supervisor'
             OR (
                  override_by IS NULL
                  AND "timestamp" BETWEEN now() - interval '10 minutes' AND now() + interval '10 minutes'
                )
          )
        )
  )
);

CREATE POLICY "AttendanceLog update" ON public."AttendanceLog"
FOR UPDATE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['attendance','employees'], 2))
     OR ((SELECT public.rls_role()) = 'supervisor' AND employee_id = (SELECT public.rls_employee_id()))
  )
)
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['attendance','employees'], 2))
     OR ((SELECT public.rls_role()) = 'supervisor' AND employee_id = (SELECT public.rls_employee_id()))
  )
);

CREATE POLICY "AttendanceLog delete" ON public."AttendanceLog"
FOR DELETE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['attendance'], 2)))
);

-- ═════════════════════════════════════════════════════════════════════════════
-- 9. "LeaveRequest"
-- ═════════════════════════════════════════════════════════════════════════════
DROP POLICY IF EXISTS "Business Isolation for LeaveRequest" ON public."LeaveRequest";
DROP POLICY IF EXISTS "LeaveRequest select" ON public."LeaveRequest";
DROP POLICY IF EXISTS "LeaveRequest insert" ON public."LeaveRequest";
DROP POLICY IF EXISTS "LeaveRequest update" ON public."LeaveRequest";
DROP POLICY IF EXISTS "LeaveRequest delete" ON public."LeaveRequest";

CREATE POLICY "LeaveRequest select" ON public."LeaveRequest"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can_read(ARRAY['leave','approvals','dashboard','analytics','payroll',
                                          'roster','shifts','timesheets']))
     OR (SELECT public.rls_can(ARRAY['employees'], 2))
     OR employee_id = (SELECT public.rls_employee_id())
  )
);

-- Non-admins may only file their OWN request, and only as an untouched pending one.
CREATE POLICY "LeaveRequest insert" ON public."LeaveRequest"
FOR INSERT TO authenticated
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (
          employee_id = (SELECT public.rls_employee_id())
          AND status = 'pending'
          AND reviewed_by IS NULL
          AND reviewed_at IS NULL
          AND paid_in_payroll_id IS NULL
        )
  )
);

CREATE POLICY "LeaveRequest update" ON public."LeaveRequest"
FOR UPDATE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['leave','payroll'], 2)))
)
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['leave','payroll'], 2)))
);

CREATE POLICY "LeaveRequest delete" ON public."LeaveRequest"
FOR DELETE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['employees'], 2))
     OR (
          employee_id = (SELECT public.rls_employee_id())
          AND status = 'pending'
          AND paid_in_payroll_id IS NULL
        )
  )
);

-- ═════════════════════════════════════════════════════════════════════════════
-- 10. "employee_availability"
--     /api/availability GET serves the whole business to anyone who is not a
--     plain employee (supervisor included — the read-only roster shows it).
-- ═════════════════════════════════════════════════════════════════════════════
DROP POLICY IF EXISTS "Business Isolation for employee_availability" ON public."employee_availability";
DROP POLICY IF EXISTS "employee_availability select" ON public."employee_availability";
DROP POLICY IF EXISTS "employee_availability insert" ON public."employee_availability";
DROP POLICY IF EXISTS "employee_availability update" ON public."employee_availability";
DROP POLICY IF EXISTS "employee_availability delete" ON public."employee_availability";

CREATE POLICY "employee_availability select" ON public."employee_availability"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_role()) = 'supervisor'
     OR (SELECT public.rls_can_read(ARRAY['availability','roster']))
     OR (SELECT public.rls_can(ARRAY['employees'], 2))
     OR employee_id = (SELECT public.rls_employee_id())
  )
);

CREATE POLICY "employee_availability insert" ON public."employee_availability"
FOR INSERT TO authenticated
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['availability','roster'], 2))
     OR employee_id = (SELECT public.rls_employee_id())
  )
);

CREATE POLICY "employee_availability update" ON public."employee_availability"
FOR UPDATE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['availability','roster'], 2))
     OR employee_id = (SELECT public.rls_employee_id())
  )
)
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR (SELECT public.rls_can(ARRAY['availability','roster'], 2))
     OR employee_id = (SELECT public.rls_employee_id())
  )
);

CREATE POLICY "employee_availability delete" ON public."employee_availability"
FOR DELETE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR (SELECT public.rls_can(ARRAY['availability','roster','employees'], 2)))
);

-- ═════════════════════════════════════════════════════════════════════════════
-- 11. "notifications" — each person reads/marks/deletes only their own.
--     INSERT stays business-wide on purpose (design decision 5).
-- ═════════════════════════════════════════════════════════════════════════════
DROP POLICY IF EXISTS "Business Isolation for notifications" ON public."notifications";
DROP POLICY IF EXISTS "notifications select" ON public."notifications";
DROP POLICY IF EXISTS "notifications insert" ON public."notifications";
DROP POLICY IF EXISTS "notifications update" ON public."notifications";
DROP POLICY IF EXISTS "notifications delete" ON public."notifications";

CREATE POLICY "notifications select" ON public."notifications"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND user_id = (SELECT auth.uid())
);

CREATE POLICY "notifications insert" ON public."notifications"
FOR INSERT TO authenticated
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND (SELECT public.rls_role()) IS NOT NULL
);

CREATE POLICY "notifications update" ON public."notifications"
FOR UPDATE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND user_id = (SELECT auth.uid())
)
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND user_id = (SELECT auth.uid())
);

CREATE POLICY "notifications delete" ON public."notifications"
FOR DELETE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND user_id = (SELECT auth.uid())
);

-- ═════════════════════════════════════════════════════════════════════════════
-- 12. Grants hygiene
--     TRUNCATE ignores RLS entirely. PostgREST cannot issue it today, but there
--     is no reason for the API roles to hold it (or TRIGGER / REFERENCES).
--     SELECT/INSERT/UPDATE/DELETE are deliberately left alone: RLS now decides.
-- ═════════════════════════════════════════════════════════════════════════════
REVOKE TRUNCATE, TRIGGER, REFERENCES ON
  public."Shift", public."Roster", public."ShiftChecklistItem", public."ShiftTaskOverride",
  public."ShiftSwapRequest", public."TimeSheet", public."AttendanceLog", public."LeaveRequest",
  public."employee_availability", public."notifications"
FROM anon, authenticated;

COMMIT;

-- ── Verify after running (read-only) ─────────────────────────────────────────
--   1. No table in scope still has a FOR ALL business-isolation policy:
--        SELECT tablename, policyname, cmd FROM pg_policies
--        WHERE schemaname = 'public'
--          AND tablename IN ('Shift','Roster','ShiftChecklistItem','ShiftTaskOverride','ShiftSwapRequest',
--                            'TimeSheet','AttendanceLog','LeaveRequest','employee_availability','notifications')
--        ORDER BY 1, 3;
--      Expect 4 rows per table (SELECT/INSERT/UPDATE/DELETE), none with cmd = 'ALL'.
--
--   2. Every account the policies depend on carries app_metadata.business_id:
--        SELECT id FROM auth.users
--        WHERE raw_app_meta_data ? 'role' AND NOT raw_app_meta_data ? 'business_id';
--      Expect zero rows.
--
--   3. The role-impersonation smoke test in 044_role_aware_rls.README.md.
