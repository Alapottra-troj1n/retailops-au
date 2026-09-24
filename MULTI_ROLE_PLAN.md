# Multiple Roles per Employee: Implementation Plan

**Status:** Implemented on `jasmin` (uncommitted), 2026-09-24. **Migration 038 applied to the live database on 2026-09-24** (as `user_custom_roles`; 2 existing holders carried across, verification checks all passed).
**Decisions taken:** A1, **B2**, C1, D1, E1, F1. For B, the owner chose built-in roles combined with
custom roles (Manager + custom, Supervisor + custom, Staff + custom) rather than B1.
**Date:** 2026-09-24 · **Branch:** `jasmin`

### As built: how an add-on is served
- The person's base role stays in `User.role`, and their custom roles live in `UserCustomRole`.
  All of their matrices merge into the single `permissions` claim.
- `requirePermission()`, in `lib/permissions/index.ts`:
  - If the base role's allow-list admits the person, they are served as their base role.
  - If only the add-on admits them, they are served as a `custom` user for that request, so every
    route's existing custom-role handling applies.
  - If both admit them, a manager stays a manager. A supervisor or Staff member is served according
    to the page the request came from: their own prefix means the base role, any other module page
    means the add-on. The client sends that page in `x-page-path`, and Referer is the fallback.
- `useAuth()` mirrors this on the client. On an add-on page, `role` reads `custom` and `base_role`
  keeps the real role. The sidebar shows the base nav plus one group named after the primary role.
- Role changes of any kind are owner-only now. The check runs before any write in
  `PUT /api/employees/[id]` and `POST /api/employees`. Before this change, an employee could promote
  themselves.
- Staff and supervisors with add-ons keep their own `/employee` or `/supervisor` URLs. Vanity slugs
  are used only for custom-only people.

### Before deploying
1. ~~Apply migration 038~~ Done 2026-09-24.
2. Deploy. Each signed-in person's cached claims lack `custom_role_ids`, so each person takes one
   database re-read on their first request, and after that the cache is used again.
3. Walk through the §5 manual scenarios on a Supabase branch.

---

## 1. What exists today

Most of this feature is already built. Owner-defined roles with per-module access shipped in
migrations 027 to 029:

| Piece | Where | State |
|---|---|---|
| Named roles ("Head Chef") with a module matrix | `CustomRole` table, `/owner/settings/roles` | ✅ Done |
| 17 grantable modules × 4 levels (`none / read / edit / write`) | `lib/permissions/modules.ts` `MODULES`, `ACCESS_LEVELS` | ✅ Done |
| Implied reads (Roster also reads Employees and Availability) | `impliedReadModules()` | ✅ Done |
| API guard | `requirePermission()` / `requireAnyPermission()`, used in 80 route files | ✅ Done |
| Page gate + vanity URLs (`/head-chef/roster`) | `lib/supabase/middleware.ts` | ✅ Done |
| Client gating | `hooks/use-permissions.ts` | ✅ Done |
| RLS reads the matrix | `get_user_permissions()` (029), Employee policy (030) | ✅ Done |
| Matrix cached in JWT `app_metadata` | `lib/auth-claims.ts`, `syncUserMetadata()` | ✅ Done |
| **A person holds more than one role** | `User.custom_role_id` is a single uuid | ❌ **This feature** |

**The limitation:** `User.custom_role_id` is a single column. Someone who is both "Head Chef" and
"Bookkeeper" can't be both. The owner's only workaround is to create a third role,
"Head Chef + Bookkeeper", which falls out of sync as soon as either original role is edited.

### Design principle

Every consumer, including the API guards, the page gate, the client hooks and RLS, reads a
**single `permissions` map**. None of them know or care which role produced it.

So the plan is to **merge all of a person's roles into that one map when it is resolved**. What
changes is where roles are stored, how they are resolved, how they are assigned and the UI.
**The ~80 guarded API routes, the page gate and RLS do not change.**

---

## 2. ⚠ Prerequisite: an existing privilege-escalation hole

I found this while tracing role assignment. It is not caused by this feature, but the feature
adds to the same surface, so it should be fixed first.

**Confirmed by reading the code. Not exploited or tested live.**

`PUT /api/employees/[id]` ([route.ts:191](app/api/employees/[id]/route.ts#L191)) admits
`owner`, `manager`, **`employee`**, and any custom role with `employees: write`. It then:

1. Accepts `body.role` in `['employee','manager','supervisor','custom']` (line ~243).
2. Checks for "owner only" **only when `body.role === 'custom'`** (line ~346).
3. Writes `User.role` through the **admin client** and re-syncs claims.

The Employee RLS policy (030) lets an employee read their own row, so the `beforeValue` lookup
succeeds. That means:

- **An employee can send `PUT /api/employees/<own id>` `{ "role": "manager" }` and become a manager.**
- A manager, or a custom role with Employees full access, can promote anyone to manager or supervisor.

**Fix (Phase 0):** any change to `role` or the custom-role assignment requires
`authUser.role === 'owner'`, and returns 403 otherwise. This is about 10 lines plus a test.

---

## 3. Decisions needed

### A. How do multiple roles combine?

- **A1 — Most permissive wins (recommended).** For each module, take the highest level across the
  person's roles. Head Chef (Roster: write) + Bookkeeper (Timesheets: read, Payroll: read) gives
  all three. This matches how people think about roles, and the owner can always predict the result.
- A2 — Least permissive wins. This makes adding a role *remove* access, which confuses owners.
  Not recommended.

### B. Can a custom role be combined with a built-in role (Manager / Supervisor)?

- **B1 — Custom roles only (recommended for v1).** A person is *either* a built-in role *or* one or
  more custom roles. The ~19 `requireRole()` call sites and the built-in branches stay untouched,
  which keeps the risk low.
- B2 — Built-in plus custom add-ons (e.g. Supervisor + "Payroll: read"). This needs
  `requirePermission`, `resolveModuleAccess`, the middleware `allowed` expression and
  `useModulePermissions` to consult the matrix for non-custom roles too. It is doable as a Phase 7
  and should be its own change.
- B3 — Turn Manager and Supervisor into editable, pre-seeded custom roles. This is the cleanest
  long-term model but the largest change, because it touches every `requireRole` site. Out of scope.

### C. Per-employee module overrides on top of roles?

- **C1 — No, roles only (recommended).** "Why can Sam see payroll?" always has an answer: "because
  Sam is a Bookkeeper." If one person needs something unusual, make a small role for it
  ("Payroll viewer") and add it as a second role. Multiple roles are what make this workable.
- C2 — Grant-only extras per person, stored as a `User.extra_permissions` jsonb and merged like
  another role. This is cheap to add later on the same merge function.
- C3 — Grants *and* denies per person. Not recommended, because denies break the "most permissive
  wins" rule and make access hard to reason about.

### D. Which role supplies the URL slug, the landing page and the display name?

A person can only browse under one vanity prefix (`/head-chef/...`).

- **D1 — The owner marks one role as primary (recommended).** The first role assigned defaults to
  primary. Its slug and name are used, and the others show as "+1" in the UI.
- D2 — Automatic: the oldest assignment is primary. Less UI, but the owner can't control it.

### E. Limit on roles per person

- **E1 — Cap at 5 (recommended).** This keeps the JWT small and the UI readable. It is enforced in
  the API.
- E2 — No cap.

### F. Deleting a role that some people hold

Today `DELETE /api/roles/[id]` refuses while anyone holds the role.

- **F1 — Keep refusing (recommended).** The error lists who holds it.
- F2 — Remove the role from people who hold other roles too, and refuse only for people for whom
  it is the *only* role.

---

## 4. Data model (migration `038_user_custom_roles.sql`)

This uses an expand-then-contract approach. The new table comes first, and the old column stays
as a mirror of the primary role until everything reads from the new table.

```sql
CREATE TABLE "UserCustomRole" (
    user_id      uuid NOT NULL REFERENCES "User"(user_id)        ON DELETE CASCADE,
    role_id      uuid NOT NULL REFERENCES "CustomRole"(role_id)  ON DELETE CASCADE,
    business_id  uuid NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    is_primary   boolean NOT NULL DEFAULT false,
    assigned_by  uuid,
    assigned_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, role_id)
);
-- exactly one primary per user
CREATE UNIQUE INDEX usercustomrole_one_primary ON "UserCustomRole"(user_id) WHERE is_primary;
-- syncUsersWithCustomRole() + role DELETE holder check
CREATE INDEX usercustomrole_role_idx ON "UserCustomRole"(role_id);
-- RLS: same "Business Isolation" pattern as CustomRole (027)

-- Backfill: every current holder becomes a one-row, primary assignment
INSERT INTO "UserCustomRole"(user_id, role_id, business_id, is_primary)
SELECT user_id, custom_role_id, business_id, true FROM "User"
WHERE role = 'custom' AND custom_role_id IS NOT NULL
ON CONFLICT DO NOTHING;
```

**Atomic replace.** PostgREST has no transactions, so "replace this person's role set" becomes an
RPC, `set_user_custom_roles(p_user_id, p_role_ids uuid[], p_primary uuid)`. It is
`SECURITY DEFINER` with `search_path=''` and is granted to `service_role` only. It deletes and
inserts in a single transaction, checks that every role is active and in the same business, and
updates `User.custom_role_id` to the primary so the old column stays correct.

**The claim shape stays compatible.** In `app_metadata`:

| Claim | Before | After |
|---|---|---|
| `permissions` | one role's matrix | **merged** matrix, same shape, so RLS and all guards are unchanged |
| `custom_role_id` / `role_name` / `role_slug` | the role | the **primary** role |
| `custom_role_ids` *(new)* | n/a | `string[]` |
| `role_names` *(new)* | n/a | `string[]` for display |

Add the two new keys to `AUTH_CLAIM_KEYS` in `lib/auth-claims.ts`. Also add a presence check for
`custom_role_ids` to `metaHasMatrix` in **both** `lib/auth.ts` and `lib/supabase/middleware.ts`,
so that JWTs issued before this change fall through to a DB re-read instead of being served stale.

Later, as `039` once the feature is stable: drop `User.custom_role_id`.

---

## 5. Implementation phases

### Phase 0: Close the escalation hole (S)
- `app/api/employees/[id]/route.ts`: role changes are owner-only.
- Check that `POST /api/employees` and `/api/employees/invite` apply the same owner-only rule to `role`.
- Test: an employee and a manager each attempting `{role:'manager'}` get 403.

### Phase 1: Migration 038 (S)
- Table, indexes, RLS, backfill and RPC as in §4, following the 027 file style (preconditions,
  change, verify, rollback).
- Apply it before deploying code. It is purely additive, so live behaviour doesn't change.

### Phase 2: Resolve multiple roles, with no visible change yet (M)
Every existing user has exactly one row after the backfill, so this phase must behave
identically to today. That is what makes it safe to ship on its own.

- `lib/permissions/modules.ts`: add a pure function
  `mergePermissions(maps: PermissionMap[]): PermissionMap`. It takes the max `LEVEL_RANK` per
  module, drops `ownerOnly` modules and runs the result through `normalisePermissions`.
  Implied reads still work, because `impliedReadModules()` runs on the merged direct grants.
- `lib/auth.ts`: replace `fetchCustomRole()` with
  `fetchCustomRoles(client, userId, businessId)`. It reads from the join table, keeps only roles
  that are active and in the same business, returns them primary first, and returns
  `{ roles[], primary, permissions: merged }`. If the primary is inactive, the next active role
  becomes the effective primary. **Zero active roles returns `{}`, never `undefined`**, to keep
  the existing fail-closed rule.
- Update every resolver to use it:
  - `lib/auth.ts`: `getAuthUser` (cache miss **and** impersonation branch), `syncUserMetadata`
  - `lib/supabase/middleware.ts`: the inline edge copy (it can't import `lib/auth`)
  - `app/api/auth/login/route.ts`, `app/api/auth/me/route.ts`
  - `app/api/impersonate/start/route.ts`, so the cookie carries the merged matrix
  - `app/api/employees/[id]/route.ts` GET and `app/api/employees/route.ts` list
- `syncUsersWithCustomRole(roleId)`: find holders via `UserCustomRole.role_id`, **not**
  `User.custom_role_id`. This is the most important change in the phase. Without it, editing a
  *secondary* role would not revoke access from the people who hold it.
- `app/api/roles/*`: `assigned_count` and the DELETE holder check use the join table.
- `AuthUser` / `types/database.ts` / `hooks/use-auth.ts`: add `custom_role_ids`, `role_names`.

### Phase 3: Assignment API (M)
- `PUT /api/employees/[id]` accepts `custom_role_ids: string[]` and `primary_custom_role_id`. It
  still accepts the old `custom_role_id` and treats it as a one-item list, so the UI can be
  deployed separately.
- Validation: owner only; the list is non-empty when `role='custom'`; ids are unique; at most 5;
  every role is active and in the caller's business (the RPC checks again); the primary must be in
  the list.
- Moving away from `custom` clears all of the person's role rows.
- Then call `syncUserMetadata(userId)` and report a sync failure the same way the roles PUT does.
- `logAudit` with the before and after `{role, custom_role_ids, primary}`.
- Apply the same changes to `POST /api/employees` and `/api/employees/invite`.

### Phase 4: UI (M)
- **Employee edit page** (`app/owner/employees/[id]/page.tsx`): replace the single custom-role
  select with a **multi-select** of role chips and a "primary" radio. Below it, show an
  **Effective access** table: one row per module showing the level and which role grants it, with
  a marker when the access is implied. This preview is what lets the owner trust the merge.
- **Add and Invite forms** (`app/owner/employees/page.tsx`): the same multi-select.
- **Employee list**: role chips, primary first, "+N" when there are more.
- **Roles screen** (`/owner/settings/roles/[id]`): list who holds the role, and warn when saving
  "changes access for N people".
- `hooks/use-auth.ts` display name: primary name, plus "+N" if there are more.
- `app/api/timesheets/bulk/match-roster/route.ts:182` label: use the primary name. No change in
  behaviour.

### Phase 5: Tests and verification (M)
- Unit tests for `mergePermissions`: max level wins; `ownerOnly` is stripped; an empty list gives
  `{}`; implied reads come from the merged grants; junk input is normalised.
- `lib/__tests__/custom-roles.test.ts`: resolving several roles, an inactive role dropping out,
  cross-business role ids rejected, primary fallback.
- Sync: editing role X re-syncs *only* the holders of X, including people for whom X is a
  secondary role.
- Manual checks on a Supabase branch:
  1. Head Chef (Roster: write) + Bookkeeper (Timesheets: read). Both modules appear in the nav,
     the URL is `/head-chef/...`, and editing a timesheet returns 403.
  2. Remove Roster from Head Chef. The person loses it on their next request.
  3. Deactivate Bookkeeper. The person keeps Head Chef access only.
  4. Remove all roles, which is rejected unless the person is moved to a built-in role.
  5. Impersonate a person with two roles. The owner sees the merged nav.
  6. An existing single-role user sees no change after deploy.

### Phase 6: Cleanup (S, later)
- Migration 039 drops `User.custom_role_id`, and the mirror writes are removed.

### Phase 7 (optional): Decisions B2 / C2
Only if chosen. Both reuse `mergePermissions`.

---

## 6. Risks and how the plan handles them

| Risk | Mitigation |
|---|---|
| A revoke doesn't take effect for secondary-role holders | `syncUsersWithCustomRole` looks up holders in the join table (Phase 2) and has a test |
| Stale JWTs from before the change | Presence check for `custom_role_ids` in `metaHasMatrix` forces a re-read |
| Middleware and `lib/auth` drift apart, because the edge copy is duplicated | Both call the same pure `mergePermissions` from `modules.ts`, which is edge-safe |
| The owner can't tell what a combination grants | Effective-access preview with "granted by" (Phase 4) |
| Partial writes when replacing roles | Single-transaction RPC |
| JWT bloat | 17-key map and a 5-role cap. The size is roughly the same as today |
| Impersonation audit gap (AUDIT_FINDINGS #4) | Not caused by this feature and left as is, but it matters when testing scenario 5 |

## 7. Files touched (summary)

**New:** `migrations/038_user_custom_roles.sql`, merge tests.
**Changed (logic):** `lib/permissions/modules.ts`, `lib/auth.ts`, `lib/auth-claims.ts`,
`lib/supabase/middleware.ts`, `app/api/auth/{login,me}`, `app/api/impersonate/start`,
`app/api/employees/{route,[id]/route,invite/route}`, `app/api/roles/{route,[id]/route}`,
`types/database.ts`, `hooks/use-auth.ts`.
**Changed (UI):** `app/owner/employees/page.tsx`, `app/owner/employees/[id]/page.tsx`,
`app/owner/settings/roles/[id]/page.tsx`.
**Unchanged:** the ~80 routes using `requirePermission`, the page gate logic, RLS policies,
`hooks/use-permissions.ts`, and the sidebar nav filtering.
