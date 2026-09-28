# 044 — Role-aware RLS (ROSTER_AUDIT 1.1)

**Status: design for review. Not applied anywhere.** It covers `Shift`, `Roster`, `ShiftChecklistItem`,
`ShiftTaskOverride`, `ShiftSwapRequest`, `TimeSheet`, `AttendanceLog`, `LeaveRequest`,
`employee_availability` and `notifications`.

## What changes

Each table used to have one `FOR ALL` policy, `business_id = get_user_business_id()`. This migration
replaces it with four per-command policies. Each policy also requires `business_id = rls_business_id()`.

| Who | Gets |
|---|---|
| owner, manager (`rls_is_admin`) | The whole business, same as today |
| supervisor | Every shift (drafts too) and roster, every checklist item (plus UPDATE, for compliance approval), everyone's availability. Their own attendance: read, insert and correct |
| custom role, or an add-on role held by a manager/supervisor/employee | Access decided by module. Reads use the direct grant or an implied read (`requires`, one hop). Writes need `edit` or higher on a module whose API route touches the table through the cookie client |
| everyone in the business (incl. plain employees) | Their own rows. Every **published** shift and its checklist items. Rosters. Swaps they asked for, swaps offered to them, and open swap offers |
| plain employee writes | Only these: an own `AttendanceLog` clock event (timestamp within ±10 min of `now()`, `override_by` null); an own **pending** `LeaveRequest` (insert, and delete while unpaid); `ShiftChecklistItem` on their own published shift; own `employee_availability`; UPDATE/DELETE on their own `notifications` |

Hardening details:

- **Where the helpers read from.** `rls_business_id` reads **only app_metadata**. `rls_role` and `rls_module_ranks`
  read the **DB** (`User`, `UserCustomRole`, `CustomRole`), not the JWT. The old `get_user_*` helpers are left
  unchanged, and they still trust user_metadata. That avoids two problems:
  - the user_metadata forgery hole from 029;
  - a stale JWT after a promotion or a new add-on. The app reads fresh claims on every request, so a JWT-based
    policy would silently return 0 rows for up to 1 h.
- **Grants.** `TRUNCATE/TRIGGER/REFERENCES` are revoked from `anon` and `authenticated`.
- **Live data checked with SELECT only:**
  - 30/31 auth users carry `app_metadata.business_id` and `app_metadata.role`. The one that doesn't has no role at all.
  - `Employee.user_id` is unique.
  - The permission merge in SQL gives the same matrices as the app's cached claims for all 3 role holders.

## Audit: cookie-client paths × role × operation

Every `lib/supabase/server` / `lib/supabase/client` use touching these tables was audited, on `origin/main` (live)
and on the working tree. That includes browser realtime (`postgres_changes`), which is filtered by RLS.
Admin-client paths are unaffected and not listed: kiosk, crons, `/api/shifts/swaps*`, `/api/shifts/colleague`,
`/api/order-reports`, `compliance-engine` item linking, and the `employees` list.

Rows marked ✅ keep working exactly as today.

| Table | Role | Op | Code path | New policy |
|---|---|---|---|---|
| Shift | employee | SELECT own published | `shifts/me`, `attendance/me`, `daily-orders` (own shift), realtime on `employee/dashboard`, `employee/shifts` | ✅ |
| Shift | employee | SELECT colleagues' published | `daily-orders` GET (who orders today), `[id]` PATCH, PUT, finalize | ✅ |
| Shift | employee | SELECT own **draft** | `leave` POST → `checkLeaveConflicts`; `daily-orders` finalize/`[id]`/PUT (no status filter) | ⚠️ drafts hidden (**B3**, **B1**) |
| Shift | employee/any | INSERT/UPDATE/DELETE | none (swaps use the admin client) | ✅ now denied |
| Shift | supervisor | SELECT all | `/api/shift`, `/api/rosters[/id]`, roster realtime | ✅ |
| Shift | custom/add-on | R/W | roster/shifts routes, `leave/[id]` (release), `employees/[id]` delete, dashboard, analytics, timesheets, approvals (`Shift!inner`), orders, checklists sync | ✅ module lists |
| Roster | all members | SELECT | `shifts/me` embed, `/api/rosters`, realtime | ✅ |
| Roster | roster/shifts writers | I/U/D | shift + roster routes | ✅ |
| ShiftChecklistItem | employee | SELECT own and published-shift items | checklist GET, clock-out gates, `daily-orders` GET (all published shifts' order tasks), dashboard realtime | ✅ |
| ShiftChecklistItem | employee | UPDATE own published shift | `shift/[id]/checklist/[itemId]` PATCH | ✅ |
| ShiftChecklistItem | employee | UPDATE **colleague's** item | `shift/[id]/checklist/[itemId]` PATCH (audit 1.3) | ⚠️ now 400 (**B4**, intended) |
| ShiftChecklistItem | employee (orders) | UPDATE colleague's order task | `daily-orders/[id]` PATCH, `daily-orders` PUT (`autoUpdateChecklistStatus` loops every shift of the day), `finalize` (`tasks[0].shift_id`) | ⚠️ silently 0 rows (**B1/B2**) |
| ShiftChecklistItem | supervisor | UPDATE | `compliance-submissions/[id]/approve` (reject resets task) | ✅ |
| ShiftChecklistItem | custom | R/W | checklists, approvals, roster, orders, order_guide, leave, employees paths | ✅ |
| ShiftTaskOverride | writers only | all | task-sync engine (working tree only) | ✅ |
| ShiftSwapRequest | employee | SELECT own, offered, open | dashboard and shifts realtime | ✅ |
| ShiftSwapRequest | custom | R/U/D | dashboard summary, `rosters/[id]` DELETE, `releaseSwapTargets`, employee delete | ✅ |
| TimeSheet | employee | SELECT own | `/api/timesheets`, `/employee/[id]` | ✅ |
| TimeSheet | supervisor | SELECT all | `/api/timesheets` returns everything to a non-`employee` role, but no supervisor page calls it | ⚠️ own only (**B7**, no UI) |
| TimeSheet | custom | R/W | timesheets, payroll-engine, analytics, dashboard, employee delete | ✅ |
| AttendanceLog | employee | SELECT own / INSERT own | `attendance/me` (server `now`), `daily-orders` | ✅ (backdating blocked) |
| AttendanceLog | supervisor | S/I/U own | `/api/attendance[/id]` (routes already confine to own) | ✅ |
| AttendanceLog | custom | R/W | attendance routes, `employees/[id]/roster`, timesheet-engine, employee delete | ✅ |
| LeaveRequest | employee/custom | SELECT own, INSERT own pending, DELETE own pending | `/api/leave`, `leave/[id]` DELETE, `leave/[id]/document` | ✅ |
| LeaveRequest | custom | R/U | `leave/[id]` PUT, payroll, dashboard, analytics, approvals and roster realtime, leave checks in shift routes | ✅ |
| employee_availability | employee | S/I/U own | `/api/availability` | ✅ |
| employee_availability | supervisor | SELECT all | `/api/availability` GET, roster realtime | ✅ |
| employee_availability | supervisor | I/U others | `/api/availability` POST admits any non-employee, but the supervisor roster is read-only | ⚠️ denied (**B7**, no UI) |
| notifications | all | S/U/D own | `/api/notifications`, `notifications/read`, bell realtime (already `user_id=eq.me`) | ✅ |
| notifications | all | INSERT for others | `createNotification()` via cookie client | ✅ kept open (F1) |

### Behaviour changes and the code needed

| # | Change | Severity | Code change |
|---|---|---|---|
| B1 | `daily-orders/[id]` PATCH and `daily-orders` PUT: an **employee's** order no longer re-syncs the order task on *other people's* (or draft) shifts of that day. The update matches 0 rows. `autoUpdateChecklistStatus` returns `changed:true` without having changed anything. Their own shift still syncs. | Low | **Required before rollout** to stay strictly non-breaking. After the route's own authorisation, run the per-shift `autoUpdateChecklistStatus` loop through `createAdminClient()`, still scoped by `business_id`. Or narrow the loop to the caller's shift. |
| B2 | `daily-orders/finalize`: if `shift_id` / `tasks[0].shift_id` is a colleague's shift, the task tick is a silent no-op | Low | Same fix as B1 (admin client for the ShiftChecklistItem update), or resolve the caller's own shift |
| B3 | An employee's leave request no longer lists **their own draft** shifts as conflicts. The reviewer still sees them, because GET recomputes with the manager's session. | Intended | None (optional: run `checkLeaveConflicts` through the admin client) |
| B4 | An employee can no longer tick a colleague's task (audit 1.3 write side, enforced at the DB) | Intended | Optional: return 403 before the update instead of the generic 400 |
| B5 | `compliance-submissions` POST that names a **draft** shift now fails the tenant check (403) | Edge | None |
| B6 | Realtime: employees stop receiving change events for rows they can no longer read (drafts, other people's attendance and timesheets). DELETE events are not RLS-filtered, so they still arrive. | Intended | None |
| B7 | Supervisor: `/api/timesheets` returns own rows only, and availability writes for others are denied. Neither is reachable from supervisor pages; live DB has 0 supervisors. | Intended | Optional: make the routes explicit |
| B8 | An `AttendanceLog` self-insert fails if the app server and DB clocks differ by more than 10 min | Very low | None |

**No path breaks for owners, managers or the live custom/add-on roles.** Two roles are live: a custom role with
`{roster: write, sales, visitor_log}`, held by one custom user and as an add-on by one employee, and a custom role
with `{sales, compliance}`. Owner impersonation is unaffected: server reads go through the admin proxy, and the
browser uses the owner's JWT.

## Rollout order

1. **Deploy the app change for B1/B2 first:** the daily-orders cross-shift sync via the admin client after authz.
   Skipping it is not an outage. Colleagues' order tasks stop auto-syncing when someone else places the order.
2. Apply 044 on a **Supabase branch** first. Run the smoke test below for each role (employee, employee+add-on,
   custom, supervisor, manager, owner). Click through: employee dashboard, clock in/out, tick a task, leave request
   and cancel, availability, orders page. Manager roster, publish, copy, delete, timesheets generate and approve,
   leave approve.
3. Apply 044 to production in a quiet window. It is one transaction, so there is no policy-less gap.
   No re-login is needed: role and permissions come from the DB, and business_id from existing tokens.
4. Watch the logs for `new row violates row-level security` and for `PGRST116` (0 rows on `.single()`) for 24 h.

Is it safe before the new code deploys? **Yes, with B1/B2 accepted as a temporary degradation.** Everything else in
the live code keeps working. Deploying the B1/B2 fix first makes it fully non-breaking.

### Follow-ups (separate migrations, after code changes)

- **F1:** move `createNotification()` to the admin client, then narrow `notifications insert` to `user_id = auth.uid()`
  or to admins.
- **F2:** after ROSTER_AUDIT 1.2 ships, remove `'shifts'` from the Shift/Roster/ShiftChecklistItem/ShiftTaskOverride
  write lists and from the Shift business-wide read.
- **F3:** move `attendance/me` to the admin client, then drop the employee AttendanceLog INSERT branch entirely.
- **F4:** column guard, via a trigger, so an employee's own-shift item UPDATE can change only
  `status/reason/proof_image_url/completed_*`.
- Keep `rls_can_read()`'s `requires` table in sync with `lib/permissions/modules.ts`.

## Smoke test (staging branch; wrap in a transaction and ROLLBACK)

```sql
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', '<auth user id>', 'role', 'authenticated',
  'app_metadata', json_build_object('business_id', '<business id>', 'role', 'employee'))::text, true);
SELECT public.rls_role(), public.rls_employee_id(), public.rls_module_ranks();
SELECT count(*) FROM "Shift" WHERE shift_status = 'draft';            -- employee: 0
SELECT count(*) FROM "TimeSheet" WHERE employee_id <> public.rls_employee_id();  -- employee: 0
UPDATE "Shift" SET employee_id = employee_id;                          -- employee: UPDATE 0
ROLLBACK;
```

## Rollback

This restores the exact pre-044 state. The helper functions are harmless to leave, and dropping them is optional.

```sql
BEGIN;
DO $$
DECLARE t text; c text;
BEGIN
  FOREACH t IN ARRAY ARRAY['Shift','Roster','ShiftChecklistItem','ShiftTaskOverride','ShiftSwapRequest',
                           'TimeSheet','AttendanceLog','LeaveRequest','employee_availability','notifications'] LOOP
    FOREACH c IN ARRAY ARRAY['select','insert','update','delete'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || ' ' || c, t);
    END LOOP;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Business Isolation for ' || t, t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO authenticated '
      'USING (business_id = get_user_business_id()) WITH CHECK (business_id = get_user_business_id())',
      'Business Isolation for ' || t, t);
    EXECUTE format('GRANT TRUNCATE, TRIGGER, REFERENCES ON public.%I TO anon, authenticated', t);
  END LOOP;
END $$;
-- optional:
-- DROP FUNCTION public.rls_can_read(text[]); DROP FUNCTION public.rls_can(text[], integer);
-- DROP FUNCTION public.rls_module_ranks(); DROP FUNCTION public.rls_is_admin();
-- DROP FUNCTION public.rls_employee_id(); DROP FUNCTION public.rls_role(); DROP FUNCTION public.rls_business_id();
COMMIT;
```
