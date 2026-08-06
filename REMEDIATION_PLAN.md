# Remediation Plan — Live Modules

Scope: the six modules currently used by real users — **Roster, Checklist, Compliance, Order Guide, Attendance, Employee**.
Payroll / Timesheets / Leave / Analytics / Xero / Billing are out of scope except where noted in Phase 6.

Each task carries: **What → Where → Why → Verify**. Do not batch tasks across phases; each phase ends in a
deployable, verifiable state.

---

## Status

### ✅ Batch 1 — shipped (no test harness required)

These are additive guards, config renames, and deletions. None changes business logic, which is why they
were safe to ship ahead of Phase 0. Typecheck clean (`npx tsc --noEmit`, exit 0).

| Task | Files |
|---|---|
| Fail-closed cron guard | **new** `lib/cron-auth.ts` |
| `cleanup-proofs` secured + POST-only + 500-item cap | `app/api/cron/cleanup-proofs/route.ts` |
| All 5 cron routes on the shared guard | `app/api/cron/*/route.ts` |
| `CORN_SECRET` → `CRON_SECRET`, `EXT_PUBLIC_…` → `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `.env.local` (backup at `.env.local.bak`) |
| Shared tenant guard | **new** `lib/tenant.ts` |
| Compliance cross-tenant **read** closed (1.1) | `app/api/compliance-submissions/[id]/route.ts` |
| Compliance cross-tenant **write** closed (1.2) | `app/api/compliance-submissions/route.ts`, `lib/compliance-engine.ts` |
| `user_id` no longer falls back to a `business_id` (1.6) | `lib/compliance-engine.ts` |
| 21 debug/test/dev routes deleted | `app/api/{debug*,test*,dev}` |

> **⚠️ Deploy blocker:** the cron guard now **fails closed**. `CRON_SECRET` must be set in the production
> environment (Vercel → Settings → Environment Variables) *before* this deploys, or all five scheduled jobs
> will return 503. Local `.env.local` alone is not enough.

> **Note:** `/api/dev/expire-trial` and `/api/dev/restore-trial` were deleted with the rest. Nothing
> referenced them, but restore from git if they are used for billing QA.

### ✅ Batch 2 — Phase 0 test harness (shipped)

`pnpm test` → **105 tests, 5 files, all passing.** Typecheck clean.

| Task | Detail |
|---|---|
| 0.1 Harness | `vitest` + `vite-tsconfig-paths`; `vitest.config.ts`; `pnpm test` / `pnpm test:watch` |
| 0.2 Characterisation tests | `lib/__tests__/` — compliance-validation (25), shift-utils (33), timezone-utils (21), attendance-logic (18), order-guide-utils (8) |

The runner pins `TZ=UTC` deliberately. Several functions under test exist to stop server-local time leaking
into business logic, so the process timezone must **not** match the business timezone in the fixtures.

Tests that document a known-broken behaviour are tagged in-place — invert them when the fix lands:

- `BUG(1.3)` — conditional-mandatory validation is unreachable
- `BUG(6.3)` — `createBusinessTimestamp` is off by one hour across a DST boundary

**Two findings surfaced while writing these tests:**

1. **DST bug confirmed empirically (6.3).** `createBusinessTimestamp('2026-04-05','01:00','Australia/Sydney')`
   returns `2026-04-04T15:00:00.000Z`; the correct value is `…T14:00:00.000Z`. Sydney DST ends at 03:00 AEDT
   that day, and the function reads the offset at the UTC-interpreted instant, which lands *after* the
   transition. Affects two days a year. Previously reasoned about statically — now reproduced.
2. **NEW — `ShiftType` union does not match `getShiftTypeFromTime`.** `types/database.ts:18` declares
   `'morning' | 'afternoon' | 'evening'`, but `lib/shift-utils.ts:11` also returns `'day'` (08:00–11:59) and
   `'night'` (21:00–04:59). If `Shift.shift_type` is a Postgres enum with only the three declared values,
   any shift starting at 08:00 or 21:00 fails at the database layer. **Needs checking against the live
   schema** — if the DB enum is wider than the TS union, this is only a typing gap; if not, it is a live bug
   in the Roster module. Added as task 6.4.

### 📌 Decisions taken

| # | Question | Decision |
|---|---|---|
| 1.5 | Should an out-of-range compliance reading complete the checklist task? | **No** — mark `done` only when validation passed **or** a corrective action was supplied. Otherwise leave `pending` so the clock-out gate holds. |
| 3.4 | Are daily order tasks shift-scoped or business-day-scoped? | **Shift-scoped.** `generateDailyOrderTasks` must stamp the real `shift_id` instead of `null`; the gate keeps matching on `shift_id`. |

### ✅ Batch 3 — Phase 1 complete (shipped)

`pnpm test` → **117 tests, 6 files, all passing.** Typecheck clean.

| Task | Change |
|---|---|
| 1.3 | Conditional-mandatory check moved above the empty-value early return in `compliance-validation.ts`. `BUG(1.3)` test inverted; 5 further conditional cases added. |
| 1.4 | `ComplianceSubmission` → `ComplianceSubmission!inner` in the duplicate-window query. Duplicate detection no longer matches other tenants' readings. |
| 1.5 | `completesTask = !isOutofRange \|\| !!corrective_action`. An out-of-range reading with no corrective action leaves the checklist item `pending` (submission still linked). Returned to callers as `completesTask`. Manager notification text no longer claims a corrective action was logged when none was. |
| 1.7 | `rollbackSubmission()` compensating cleanup. Fatal on values-insert failure, and on corrective-action failure when out of range — losing the action that licensed completion must not leave a submission that reads as compliant. Signature failure stays non-fatal, as before. |

New engine test suite `lib/__tests__/compliance-engine.test.ts` (8 tests) with a faked Supabase query
builder — covers all four 1.5 branches, all three 1.7 rollback paths, and template tenant isolation.

**Phase 1 is now closed.** Remaining Phase 0 item **0.5 (RLS status)** is an investigation and does not
block code work.

> **Follow-up not yet done:** 1.7 is an in-application compensating rollback, not a real transaction. The
> durable fix is a Postgres RPC wrapping header + children in one statement. Rollback is best-effort: if the
> cleanup itself fails it is logged loudly but cannot be retried automatically.

### ⏭️ Next: Phase 2 (Checklist)

2.1 `is_active` + demotion guard · 2.2 stop swallowing errors · 2.3 sync-function tests.

---

## Sequencing rationale

Modules are *not* fixed in isolation, because three dependencies force an order:

1. **Phase 0 must land first.** There are no tests. Every fix below is a behaviour change to logic that
   currently has no safety net.
2. **Checklist before Order Guide.** The Order Guide's completion gates read and write `ShiftChecklistItem`.
   Fixing the gates on top of a broken checklist query just moves the bug.
3. **Order Guide schema before Order Guide logic.** Three functions use `AuditLog` as a primary data store.
   The table has to exist before the call sites can be rewritten.

| Phase | Module | Theme | Blocking? |
|---|---|---|---|
| 0 | Cross-cutting | Test harness + shared guards | **Yes — blocks all** |
| 1 | Compliance | Tenant isolation + dead validation | Yes — actively exploitable |
| 2 | Checklist | One-line dead query + error visibility | Blocks Phase 3 |
| 3 | Order Guide | Schema, real joins, fail-closed gates | — |
| 4 | Attendance | Cron auth + timezone correctness | — |
| 5 | Employee | Privilege cache invalidation | — |
| 6 | Roster | Regression lock-in + pre-emptive fixes | — |

---

## Phase 0 — Cross-cutting foundation

**Nothing else starts until this is merged.**

### 0.1 Test harness
- **What:** Add Vitest + `pnpm test`. No DB, no mocking framework yet.
- **Where:** new `vitest.config.ts`, `package.json` scripts.
- **Why:** Phases 1–4 change validation and pay-adjacent logic. Without characterisation tests, we cannot
  tell a fix from a regression.
- **Verify:** `pnpm test` runs green in CI.

### 0.2 Characterisation tests for pure functions
Write tests that capture *current* behaviour first, then flip the assertions as each fix lands. These
five files are pure and need no database:

| File | Priority |
|---|---|
| `lib/compliance-validation.ts` | Highest — Phase 1 changes it |
| `lib/order-guide-utils.ts` | High — min/max maths |
| `lib/timezone-utils.ts` | High — Phase 4 depends on it |
| `lib/attendance-logic.ts` | Medium — state machine |
| `lib/shift-utils.ts` | Medium |

**Verify:** every branch in `validateValue()` has a test, including the conditional-required branch that is
currently unreachable (assert the broken behaviour now; invert it in 1.3).

### 0.3 Shared tenant guard
- **What:** Add `lib/tenant.ts`:
  ```ts
  export async function assertBelongsToBusiness(
    supabase: SupabaseClient,
    table: string,
    pkColumn: string,
    id: string,
    businessId: string
  ): Promise<boolean>
  ```
- **Why:** The IDORs in Phase 1 exist because tenant scoping is hand-written in ~130 routes. A single helper
  makes the check greppable and reviewable.
- **Verify:** unit test with a matching and non-matching `business_id`.

### 0.4 Fail-closed cron guard
- **What:** Add `lib/cron-auth.ts` exporting `assertCronRequest(request): NextResponse | null`.
  Must return 401 when `CRON_SECRET` is **unset** — the opposite of today's behaviour.
- **Why:** Current guards are `if (process.env.CRON_SECRET && …)`. An unset var disables the check entirely.
- **Verify:** unit test asserting 401 with no env var set.

### 0.5 Confirm RLS posture — *investigation, not a code change*
- **What:** Document which tables have RLS enabled and what the policies say.
- **Why:** Many routes use `createAdminClient()` (service role, RLS bypassed). Whether the Phase 1 IDORs are
  *fully* open or *partially* mitigated depends on this, and it changes how much of Phase 1 is urgent.
- **Verify:** a short `docs/RLS_STATUS.md` listing table → RLS on/off → policy summary.

---

## Phase 1 — Compliance

Highest risk: audit-grade food-safety records, cross-tenant read **and** write.

### 1.1 Close cross-tenant read *(critical)*
- **Where:** `app/api/compliance-submissions/[id]/route.ts:36,44`
- **What:**
  - Add `.eq('business_id', authUser.business_id)` to the query.
  - Fix the guard operator — it is currently `&&` where it must be `||`, so non-employee roles are never
    checked at all:
    ```ts
    // before
    if (authUser.role === 'employee' && submission.user_id !== authUser.user_id && submission.business_id !== authUser.business_id)
    // after — tenant scoping now handled by the query; this only restricts employees to their own records
    if (authUser.role === 'employee' && submission.user_id !== authUser.user_id)
    ```
- **Verify:** integration test — manager in business A requests a submission ID from business B → 404.

### 1.2 Close cross-tenant write *(critical — do not defer)*
- **Where:** `app/api/compliance-submissions/route.ts:22-30` and `lib/compliance-engine.ts:214-233`
- **What:**
  1. In the route, validate **both** `template_id` and `shift_id` against `authUser.business_id` using
     `assertBelongsToBusiness` (0.3) *before* calling `submitComplianceLog`.
  2. Pass `business_id` into the engine's checklist-linking step and add `.eq('business_id', business_id)`
     to the `createAdminClient()` update. That update currently bypasses RLS and filters only on
     `shift_id` + `compliance_template_id`.
- **Why:** An authenticated employee can post another business's `shift_id` and mark that shift's checklist
  item `done`.
- **Verify:** integration test — employee in business A posts a `shift_id` from business B → 403, and
  business B's checklist item is untouched.

### 1.3 Restore conditional-required validation
- **Where:** `lib/compliance-validation.ts:26-37`
- **What:** Move the conditional-mandatory block **above** the `if (trimmed === '') return null;` early
  return. Today the check tests `conditionMet && trimmed === ''` at a point where `trimmed` cannot be empty —
  it is unreachable.
- **Why:** Conditional mandatory fields are silently never enforced. Templates relying on them are
  producing incomplete records right now.
- **Verify:** flip the 0.2 characterisation test — a form with an unmet conditional requirement must now fail.

### 1.4 Fix cross-tenant duplicate detection
- **Where:** `lib/compliance-engine.ts:69-76`
- **What:** Change the embedded filter to an inner join:
  ```ts
  .select('value_id, ComplianceSubmission!inner(submitted_at)')
  ```
- **Why:** In PostgREST, filtering an embedded resource without `!inner` does **not** constrain parent rows.
  The duplicate-reading window currently matches identical values across *every* tenant, producing false
  "duplicate value" rejections.
- **Verify:** two businesses log the same temperature within the window → both accepted.

### 1.5 Enforce out-of-range policy — **DECIDED: option (a)**
- **Where:** `lib/compliance-engine.ts:213-239`
- **What:** Step 8 currently marks the checklist item `done` unconditionally, regardless of `isOutofRange`.
  Change it to mark `done` only when `!isOutofRange || corrective_action` is present; otherwise leave the
  item `pending` so the clock-out gate still holds.
- **Why:** Today a failed fridge-temperature reading completes the task and clears the clock-out gate.
- **Verify:** submit an out-of-range value with no corrective action → checklist item stays `pending`,
  clock-out blocked.

### 1.6 Stop writing a business_id into a user_id column
- **Where:** `lib/compliance-engine.ts:206`
- **What:** `user_id: user_id || template.business_id` → `user_id: user_id || null`.
- **Verify:** submit anonymously → `DigitalSignature.user_id` is null, no FK error.

### 1.7 Make submission writes atomic
- **Where:** `lib/compliance-engine.ts:151-186`
- **What:** Move header + values insert into a Postgres RPC (`submit_compliance_log`), or add a compensating
  delete of the header when the values insert fails.
- **Why:** A failure between the two inserts leaves an orphaned submission with a status but no data.
- **Verify:** force the values insert to fail → no orphaned `ComplianceSubmission` row remains.

**Definition of done:** cross-tenant tests pass for read and write; conditional-required enforced;
no orphan rows under induced failure.

---

## Phase 2 — Checklist

Small surface, very high value. **Blocks Phase 3.**

### 2.1 Delete the query filter on a non-existent column — **and add a demotion guard**
> ⚠️ **This is not a safe one-liner.** Removing the filter *activates dormant code*.
> `app/api/daily-orders/draft/route.ts:158-160` calls `autoUpdateChecklistStatus` after every draft save,
> and that function does `const newStatus = allCompleted ? 'done' : 'pending'` (`checklist-engine.ts:1195`).
> Once the query starts succeeding, saving a draft without finalising will **reset a manually-completed
> ordering task back to `pending`**. Today the broken query masks this.
> Ship the filter removal together with a guard that only ever promotes to `done` and never demotes an item
> a user completed by hand — or explicitly confirm that demotion is the intended behaviour.

- **Where:** `lib/checklist-engine.ts:1191`
- **What:** Remove `.eq('is_active', true)` from the `ShiftChecklistItem` query in
  `autoUpdateChecklistStatus`, plus the demotion guard above.
- **Why:** `ShiftChecklistItem` has no `is_active` column (`types/database.ts:496-517`) — it belongs to
  `ChecklistTemplateItem`. The query errors, `checklistItem` resolves to null, and the `catch` at line 1203
  swallows it. **This function has never successfully marked an ordering task done.** It is the only such
  usage in the codebase.
- **Verify:** finalize a category's orders → the matching `Order <Category>` checklist item flips to `done`.

### 2.2 Stop swallowing errors in the engine
- **Where:** `lib/checklist-engine.ts` — all `catch` blocks that `console.error` and return silently
  (notably 1203, and the sync functions).
- **What:** Log with a structured prefix **and** re-throw, or return an explicit `{ ok: false, error }`
  that callers must handle.
- **Why:** 2.1 went undetected in production for months precisely because the error was swallowed.
- **Verify:** induce a DB error → the failure is visible at the API boundary, not silent.

### 2.3 Tests for the template-sync functions
- **Where:** `syncTemplateItemInsert / Update / Delete / Bulk` (`lib/checklist-engine.ts:648-1053`)
- **What:** Integration tests against a seeded test schema.
- **Why:** ~400 lines maintaining the hardest invariant in the system — live shift checklists staying
  consistent with mutating templates — with zero coverage.
- **Verify:** edit / delete / reorder a template item → open shifts reflect it; completed items are not
  clobbered.

**Definition of done:** 2.1 verified working in staging; sync functions covered; no silent catches remain.

---

## Phase 3 — Order Guide

Depends on Phase 2. Contains the one genuine schema change in this plan.

### 3.1 Create a real `OrderReport` table *(migration)*
- **What:** New table — `report_id, business_id, category_id, order_date, shift_id, confirmed_by,
  order_reference, confirmed_at`. Index on `(business_id, category_id, order_date)`.
  Backfill from existing `AuditLog` rows where `table_name = 'OrderReport'`.
- **Why:** Three functions currently treat `AuditLog` as a primary data store —
  `order-guide-engine.ts:250`, `checklist-engine.ts:1116`, `checklist-engine.ts:1169`. Audit logs are the
  one table you would expect to prune or archive; doing so would silently un-complete historical orders.
- **Verify:** backfill row count matches the distinct `(record_id, after_value.date, after_value.shiftId)`
  tuples in `AuditLog`.

### 3.2 Rewrite the three call sites against `OrderReport`
- **What:** Replace each `AuditLog` scan with an indexed `OrderReport` query filtered on
  `business_id + category_id + order_date + shift_id` **in SQL**.
- **Why (performance):** `order-guide-engine.ts:250-254` has no date and no `record_id` filter — it loads the
  business's entire OrderReport audit history on **every clock-out** and filters in memory. This degrades
  every day the system runs.
- **Verify:** clock-out latency is flat as `OrderReport` grows; behaviour identical to pre-migration.

### 3.3 Replace task-text parsing with a real foreign key
- **Where:** `lib/checklist-engine.ts:1097-1101` (parses `task_text.substring(6)`) and `:1184`
  (reconstructs `Order ${category_name}`)
- **What:** `ChecklistTemplateItem` **already has `order_category_id`** (`types/database.ts:399`). Add the
  same column to `ShiftChecklistItem`, populate it in `copyTemplateTasksToShift`, and join on it.
- **Why:** Renaming a category silently breaks the link, and any task not starting with `"Order "` hits
  `if (!categoryName) return { allowed: true }` and bypasses the gate entirely.
- **Verify:** rename a category → the checklist gate still works.

### 3.4 Fix the inconsistent clock-out gate — **DECIDED: shift-scoped**
- **Where:** `lib/order-guide-engine.ts:242` vs `:157`
- **What:** `validateOrderCompletion` matches `.eq('shift_id', shiftId)`, but `generateDailyOrderTasks`
  always inserts `shift_id: null`, so only tasks created via `app/api/daily-orders/draft/route.ts:102` are
  ever found. Tasks are **shift-scoped**: `generateDailyOrderTasks` must stamp the real `shift_id` (it
  already accepts one as a parameter and ignores it), and the gate predicate stays as-is.
- **Migration:** existing `DailyOrderTask` rows with `shift_id IS NULL` need backfilling against the shift
  that covered that category on that date, or explicit closing out. Decide the cut-over date first.
- **Also:** the idempotency check at `:167-172` filters `.is('shift_id', null)` and the unique constraint is
  on `(business_id, item_id, order_date)`. Both must be revisited once `shift_id` is populated, or two
  shifts on the same day will collide on the same item.
- **Why:** Whether an employee is blocked from clocking out currently depends on whether they happened to
  save a draft first.
- **Verify:** engine-generated tasks left pending → clock-out is blocked.

### 3.5 Make the gates fail closed
- **Where:** `lib/order-guide-engine.ts:287-290`
- **What:** The `catch` returns `blocked: false`. Return `blocked: true` with a distinct message, or
  propagate the error.
- **Why:** Any transient DB error silently opens a food-safety-adjacent gate.
- **Verify:** induce a DB error during clock-out → employee is blocked with a clear message, not waved
  through.

### 3.6 Fix filter injection on a DELETE query
- **Where:** `app/api/daily-orders/draft/route.ts:149`
- **What:** Request-body values are interpolated straight into a PostgREST filter string:
  ```ts
  deleteQuery.not('item_id', 'in', `(${itemIdsInDraft.map(id => `'${id}'`).join(',')})`)
  ```
  `item_id` comes from the client. Validate each entry is a UUID before use, or pass an array rather than a
  hand-built string.
- **Why:** Filter-injection vector on a `DELETE` against `DailyOrderTask`.
- **Verify:** a crafted `item_id` containing a quote or comma cannot widen the delete predicate.

**Definition of done:** no `AuditLog` reads remain in the order path; gates block correctly and fail closed;
category rename does not break linkage; no string-built query filters remain.

---

## Phase 4 — Attendance

### 4.1 Fix the cron secret typo *(critical, trivial)*
- **Where:** `.env.local` defines **`CORN_SECRET`**; all five cron routes read `CRON_SECRET`.
- **What:** Rename the env var, and switch every cron route to `assertCronRequest` from 0.4.
- **Why:** With the var unset, the guard short-circuits and the endpoints are **unauthenticated**. Three of
  them serve live modules — `shift-reminders`, `order-cutoff-reminder`, and `cleanup-proofs`, which
  **deletes checklist proof images**.
- **Verify:** unauthenticated call to each of the five cron routes → 401.
- **Also:** fix `EXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` → `NEXT_PUBLIC_…` while in the file.

### 4.2 Fix timezone handling in the timesheet engine *(pre-emptive — do it now)*
- **Where:** `lib/timesheet-engine.ts:98,106` (`l.timestamp.split('T')[0]` → UTC date),
  `:336-337,353-357` (`.toTimeString()` → server-local), `:305-306` (`getHours()` → server-local)
- **What:** Replace all of these with `getDateInTimezone()` / `getTimeInTimezone()`. The same file already
  does this correctly at `:276`, so the pattern is established.
- **Why this is in the live-module phase:** Timesheets are not in production, but they are fed by attendance
  data being collected **today**. For a Sydney business, a 7:00am clock-in stores as `…T21:00:00Z` — UTC date
  is the *previous day*. Every morning shift you log now is accumulating data the engine will misread on the
  day you switch timesheets on. Fixing the reader is cheap; re-deriving history later is not.
- **Verify:** unit test — a 7am Sydney clock-in against a same-day roster produces one timesheet on the
  correct local date, with local times, and no `Absent` / `Unscheduled Work` flag pair.

### 4.3 Harden `getShiftChecklistProgress`
- **Where:** `lib/checklist-engine.ts:301`
- **What:** `acc[item.status]++` produces `NaN` for any unexpected status value. Guard with a known-key check.
- **Verify:** unknown status → counted as pending, no `NaN` in the response.

**Definition of done:** all cron routes reject unauthenticated calls; timezone unit tests green.

---

## Phase 5 — Employee

### 5.1 Invalidate cached privileges on change
- **Where:** `lib/auth.ts:121-134` and `lib/supabase/middleware.ts:71-131`
- **What:** `role`, `business_id` and `can_order_liquor` are cached in Supabase `user_metadata` with no
  invalidation path. On any change to a `User` or `Employee` role — and specifically on `can_order_liquor` —
  call `adminClient.auth.admin.updateUserById(userId, { user_metadata: {…} })` to rewrite the cache
  immediately.
- **Why:** `can_order_liquor` gates Liquor Key Items ordering. Revoking it has no effect until something
  else happens to rewrite the metadata.
- **Verify:** revoke `can_order_liquor` → the next request from that user is denied, with no logout required.

### 5.2 Audit the employee invite / join flow
- **Where:** `app/api/employees/invite`, `/join`, `/resend-invite`, `/[id]/reset-password`
- **What:** Confirm tenant scoping and token expiry on each; apply `assertBelongsToBusiness` where missing.
- **Why:** These routes mint credentials. Not yet reviewed in depth — treat as unknown until checked.
- **Verify:** cross-tenant invite acceptance → rejected; expired token → rejected.

---

## Phase 6 — Roster

This is the healthiest module. The work here is **locking in** its correctness, not repairing it.

### 6.1 Regression tests for copy / publish / duplicate
- **Where:** `app/api/rosters/copy-shifts`, `/[id]/publish`, `/[id]/duplicate`
- **What:** Integration tests covering shift duplication, checklist duplication
  (`duplicateChecklistsBulk`), and publish notifications.
- **Why:** `copy-shifts` correctly scopes `business_id` on every query — it is the pattern the other modules
  should be measured against. Tests keep it that way.

### 6.2 Use Roster as the reference pattern
- **What:** Document `app/api/rosters/copy-shifts/route.ts` as the canonical example of correct tenant
  scoping, and reference it in code review guidance.

### 6.4 Reconcile `ShiftType` with `getShiftTypeFromTime` *(surfaced by Phase 0 tests)*
- **Where:** `types/database.ts:18` vs `lib/shift-utils.ts:11`
- **What:** The union declares `'morning' | 'afternoon' | 'evening'`; the helper also returns `'day'` and
  `'night'`. First **check the live Postgres enum for `Shift.shift_type`**:
  - enum is wider than the TS union → typing gap only; widen the union.
  - enum has only the three values → **live bug**: any shift starting 08:00–11:59 or 21:00–04:59 fails to
    insert. Fix the helper's mapping or widen the enum.
- **Verify:** create shifts starting at 09:00 and 22:00 and confirm they persist.

### 6.3 Verify overlap detection under timezone edge cases
- **Where:** `app/api/shift/route.ts:118-122`
- **What:** Confirm the overlap predicate holds for shifts crossing midnight and across DST transitions.
- **Note:** `lib/timezone-utils.ts:76-83` computes the offset at the *UTC-interpreted* instant rather than the
  local wall time — off by an hour near a DST boundary, twice a year. Fix here or as a follow-up.

---

## Explicitly out of scope

Do **not** bundle these in. They are real, but they are backlog until the relevant module goes live:

- Payroll reads a non-existent `Employee.weekday_rate` (`lib/payroll-engine.ts:86`) → leave pays $0
- Payroll never increments `taken_hours` → leave can be paid repeatedly
- Payroll's leave-overlap predicate drops boundary-spanning leave (`:38-43`)
- `total_net = total_gross` — no PAYG, no superannuation
- Timesheet upsert overwrites approved records (`app/api/timesheets/generate/route.ts`)
- Cross-tenant IDOR on `app/api/leave/[id]/route.ts:39-43`
- ~12 debug/test routes still live (`/api/debug-*`, `/api/test-*`, `/api/dev/*`) — **delete these before
  any public launch** regardless of module scope
- `lib/subscription.ts` is empty and unreferenced — delete

---

## Ground rules

1. **One phase per PR.** Never mix a security fix with a refactor — it makes the security change unreviewable.
2. **Test first, then fix.** Every phase adds its tests before changing behaviour (0.2 sets the pattern).
3. **Fail closed.** Where a gate's failure mode is ambiguous, block the user and log it. Two of the bugs
   above exist because a `catch` returned "allowed".
4. **No new `createAdminClient()` calls** without an explicit `business_id` filter in the same statement.
5. **Migrations are forward-only** and backfilled in a separate step from the code that reads the new table.
