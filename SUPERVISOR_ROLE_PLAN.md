# Supervisor Role — Implementation Plan

**Scope (agreed):** A `supervisor` is a User-table role (like `manager`) who can:

1. **View all employees' rosters** (read-only — cannot create/edit/publish/delete shifts).
2. **Mark attendance manually** for any employee (create attendance logs; same as the manual entry managers already do).

No other manager powers (no order guide, timesheets, team management, approvals, leave, settings).
Created by the **owner** assigning the `supervisor` role.

---

## How roles work today (baseline)

- **Role storage:** `role` is a plain `TEXT` column on the `User` table. There is **no DB enum** — Supabase is used as a database only; access control is enforced in Next.js API routes via `requireRole(...)`. (See `scripts/product_order_guide_migration.sql` comments.) So adding a new role needs **no SQL migration**.
- **Types:** `types/database.ts` → `UserRole = 'owner' | 'manager'`; `AuthUser.role: UserRole | 'employee'`.
- **Auth:** `lib/auth.ts` → `getAuthUser()` reads role from auth metadata / `User` table; `requireRole(...allowedRoles)` is already generic — it accepts any role string we pass.
- **Routing/guard:** `lib/supabase/middleware.ts` gates `/owner`, `/manager`, `/employee` by role and redirects root + cross-role access.
- **Routes:** one folder tree per role under `app/` (`owner/`, `manager/`, `employee/`, plus `kiosk/`).
- **Nav:** `components/layout/sidebar.tsx` has `ownerNav` / `managerNav` / `employeeNav` + a `navMap[role]`.
- **Account creation:** owner creates managers via `POST /api/managers` — `adminClient.auth.admin.createUser({ ... role: 'manager' })` then inserts a `User` row with `role: 'manager'`.

---

## Changes required

### 1. Types — `types/database.ts`
Add `supervisor` to the user role union:
```ts
export type UserRole = 'owner' | 'manager' | 'supervisor';
```
`AuthUser.role` (`UserRole | 'employee'`) then covers supervisor automatically. No `EmployeeRole` change (supervisor lives in `User`, not `Employee`).

### 2. Auth — `lib/auth.ts`
No structural change. `requireRole` already accepts arbitrary roles. We just pass `'supervisor'` to the guards that should allow it (below). The background metadata sync already stores whatever `role` is in the `User` row.

### 3. Middleware — `lib/supabase/middleware.ts`
- Add `const isSupervisorRoute = pathname.startsWith('/supervisor');`
- Root redirect: map `supervisor` → `/supervisor/dashboard`.
- Add gate: if `isSupervisorRoute && resolvedRole !== 'supervisor'` → redirect to that role's dashboard (or `/login`).
- Update the existing owner/manager/employee gates' fallback logic so a `supervisor` hitting another tree is redirected to `/supervisor/dashboard` rather than falling through to employee.

### 4. Supervisor route tree — `app/supervisor/`
Create a minimal tree (mirror manager structure, only what's in scope):
- `app/supervisor/dashboard/page.tsx` — simple landing (links to Roster + Attendance).
- `app/supervisor/roster/page.tsx` — **read-only** roster of all employees. Reuse the existing roster view/components from `app/manager/roster/page.tsx`, but render in read-only mode: hide "Add shift", edit, delete, publish, copy, drag-reorder controls. Drive this off `role === 'supervisor'` (or a `readOnly` prop) so we don't fork the whole component.
- `app/supervisor/attendance/page.tsx` — manual attendance marking. Reuse the manager attendance page + `edit-attendance-modal` / manual-entry UI that already POSTs to `/api/attendance`.
- Layout reuses `DashboardLayout` (passes `role`).

> Recommendation: factor the manager roster grid into a shared component taking a `readOnly` flag rather than copy-pasting, to avoid drift.

### 5. API authorization guards
Add `'supervisor'` **only** to the endpoints in scope:

**Allow supervisor (read):**
- `GET /api/rosters` (`app/api/rosters/route.ts`) and `GET /api/rosters/[id]` — roster viewing.
- Whatever endpoint the roster page uses to list employees (e.g. `GET /api/employees` or `/api/managers`/employee list) — needed to render the roster. Add read access.

**Allow supervisor (write attendance):**
- `GET /api/attendance` and `POST /api/attendance` (`app/api/attendance/route.ts`) — list + manual mark.
- Consider `PUT /api/attendance/[id]` (edit a log) if "give attendance manually" should include corrections. `DELETE` stays **owner-only** (leave as is).

**Do NOT add supervisor** to roster mutations — keep these owner/manager only:
`POST/PUT/DELETE /api/rosters`, `/api/rosters/[id]`, `/publish`, `/duplicate`, `/copy-shifts`, and `/api/shift*`.

> Each guard is a one-line change: `requireRole('owner', 'manager')` → `requireRole('owner', 'manager', 'supervisor')` on the allowed routes only.

### 6. Navigation — `components/layout/sidebar.tsx`
- Extend `NavItem.role` union and `SidebarProps` to include `'supervisor'`.
- Add `supervisorNav` with just: Dashboard, Roster, Attendance.
- Add to `navMap`: `supervisor: supervisorNav`.
- `components/layout/topnav.tsx`: include supervisor where role is referenced (settings link guard etc. — supervisor has no settings, so just ensure it doesn't break).

### 7. Owner assigns the role — account creation
Owner currently creates managers via `POST /api/managers`. Two options:

- **(A, recommended)** Add a `role` field to the manager-creation form + API, letting owner pick **Manager** or **Supervisor**. The API uses that value in both `auth.admin.createUser({ data: { role } })` and the `User` insert (`role`). Lowest-effort, reuses the whole invite/email flow.
- **(B)** A separate "Supervisors" management page mirroring managers. More work, more duplication.

Go with (A): generalize `/api/managers` to accept `role: 'manager' | 'supervisor'` (default `'manager'`), and surface the choice in the owner UI (e.g. `app/owner/employees` create-manager dialog). Update the GET list filter if owner needs to see supervisors too.

### 8. Login / post-auth redirect
- `lib/supabase/middleware.ts` root redirect (covered in #3).
- Check `app/login/page.tsx` and any client-side post-login redirect (`hooks/use-auth`) for hardcoded role→dashboard maps and add `supervisor`.

### 9. Loose ends to verify
- `app/profile/page.tsx`, `components/layout/*`, `lib/notification-routes.ts`, `lib/attendance-notifications.ts` — anywhere role is switched on. The attendance-notification setting copy already says "managers and supervisors", so the concept is anticipated.
- `app/not-found.tsx` role-based home link.
- Ensure `getAuthUser` metadata cache doesn't pin an old role (it syncs from `User` row, so updating the row + re-login refreshes it).

---

## File-change checklist

| Area | File(s) | Change |
|---|---|---|
| Types | `types/database.ts` | add `supervisor` to `UserRole` |
| Middleware | `lib/supabase/middleware.ts` | supervisor route gate + redirects |
| Routes | `app/supervisor/{dashboard,roster,attendance}/page.tsx` | new (reuse manager components) |
| Roster view | manager roster component | add `readOnly` mode |
| API — rosters read | `app/api/rosters/route.ts`, `app/api/rosters/[id]/route.ts` (GET) | allow supervisor |
| API — employee list | employee/manager list endpoint used by roster | allow supervisor (read) |
| API — attendance | `app/api/attendance/route.ts` (GET+POST), optionally `[id]` PUT | allow supervisor |
| Nav | `components/layout/sidebar.tsx`, `topnav.tsx` | add supervisorNav + role union |
| Account creation | `app/api/managers/route.ts` + owner create-manager UI | role selector manager/supervisor |
| Login redirect | `app/login/page.tsx`, `hooks/use-auth` | supervisor → /supervisor/dashboard |

**No SQL migration needed** (role is free-text). Optionally seed/test one supervisor user.

---

## Verification

1. `pnpm tsc --noEmit` (or build) — type union changes compile clean.
2. Manual matrix:
   - Supervisor logs in → lands on `/supervisor/dashboard`.
   - Supervisor opens Roster → sees **all** employees' shifts, **no** add/edit/delete controls; direct `POST /api/rosters` returns 401.
   - Supervisor marks attendance for an employee → log created with `override_by = supervisor.user_id`; appears in owner/manager attendance views.
   - Supervisor visiting `/owner/*` or `/manager/*` → redirected to `/supervisor/dashboard`.
   - Owner creates a supervisor from the UI → user receives invite, role stored correctly.
3. Confirm a supervisor canNOT reach order-guide/timesheets/approvals APIs (still 401).

---

## Open question for you
For "give attendance manually" — should a supervisor also be able to **edit/correct existing** attendance logs (`PUT /api/attendance/[id]`), or only **create new** entries? Default in this plan: create + view, plus edit; delete stays owner-only. Tell me if you want edit excluded.
