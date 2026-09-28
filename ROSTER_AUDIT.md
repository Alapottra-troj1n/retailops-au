# Rostering Audit — consistency & sync defects

> **Status 2026-09-28: all sections fixed in the working tree (uncommitted)** — see `ROSTER_FIXES_BEFORE_AFTER.md`.
> Migrations 040, 041, 042, 043 are APPLIED to the shared DB. Still open, need a decision: 044 role-aware RLS (item 1.1,
> designed + reviewed, not applied — test on a branch first), compliance-overdue cron (commented in 042), QLD business
> timezone setting, 043 OrderReport RESTRICT (after deploy). Owner/manager roster pages were patched, not merged.

**Date:** 2026-09-28 · **Scope:** roster/shift APIs, owner/manager/supervisor roster UIs, and every downstream
consumer of `Shift` (timesheets, attendance, leave, swaps, reminders, checklists/orders, notifications).
Read-only audit; live DB inspected with SELECT queries only. Nothing was changed.

Severity: **H** = data loss / wrong pay / security, **M** = wrong behaviour users will hit, **L** = edge case / polish.
✅ = confirmed first-hand in source or DB during this audit.

Background facts that explain many findings:
- `Shift.start_time/end_time/shift_date` are `timestamp without time zone` holding **business-local wall-clock** time.
  Any `new Date(naive)` on the server (UTC on Vercel) is off by 8–11 h for AU businesses.
- `shift_status` ∈ {draft, published}; `Roster.status` ∈ {draft, locked, published}. No CHECK constraints on either table.
- `ShiftSwapRequest.target_shift_id` FK has **no ON DELETE** action (all other Shift children cascade / set null).

---

## 1. Security & permissions

| # | Sev | Finding | Where |
|---|-----|---------|-------|
| 1.1 | H ✅ | **RLS is business-isolation only.** `Shift`, `Roster`, `ShiftSwapRequest`, `TimeSheet` (also `AttendanceLog`, `LeaveRequest` per agent) have a single `ALL` policy `business_id = get_user_business_id()`. Any signed-in employee using the browser Supabase client with their own JWT can read draft shifts and UPDATE `Shift.employee_id` or `TimeSheet.actual_hours`. "Employees never see drafts" holds only via API routes. | DB policies |
| 1.2 | H ✅ | **"My Shifts" permission = full roster control.** Every shift write route uses `requireAnyPermission(['roster','shifts'], 'write', …)`, and `shifts` is described as "their own shifts". A custom role with My Shifts:edit can create/edit/reassign/publish/bulk-copy/bulk-delete any shift in the business. Attendance/Dashboard imply read of `shifts` → full `GET /api/shift` incl. drafts. | `lib/permissions/modules.ts:130-136`; `app/api/shift/route.ts:84`, `[id]/route.ts:73`, `copy-many:83`, `publish-many:27`, `delete-many:46`, `notify:33` |
| 1.3 | H ✅ | **Employees can read/tick any colleague's checklist.** The "employee must be assigned" check in GET is an empty `if` block; item PATCH admits `employee` with no ownership check. | `app/api/shift/[id]/checklist/route.ts:37-48`, `checklist/[itemId]/route.ts:29` |
| 1.4 | M | Bulk delete needs only `write`, single/roster delete need `delete` — an "edit, no delete" custom role can bulk-delete. | `delete-many/route.ts:46` vs `[id]/route.ts:307` |
| 1.5 | L | `employee_id` / `roster_id` in bodies (create, update, copy-many override) not checked against the caller's business; FK checks bypass RLS. | `shift/route.ts`, `[id]/route.ts`, `copy-many` |
| 1.6 | L | Supervisor allowed on `GET /api/shift` and `/api/rosters` but refused on `GET /api/shift/[id]`. | `shift/[id]/route.ts:35` |

## 2. Data corruption in shift times

| # | Sev | Finding | Where |
|---|-----|---------|-------|
| 2.1 | H ✅ | **Roster duplicate and copy-shifts break overnight shifts.** End time is put on the *start* date → 22:00–06:00 becomes end-before-start. `copy-many` and drag-drop handle it correctly (`spanDays`). Downstream: timesheet rostered hours, reminders, overlap checks all misread it. | `rosters/[id]/duplicate/route.ts:97-101`, `rosters/copy-shifts/route.ts:116-117` |
| 2.2 | M | Shift dialog (owner & manager) can't create/edit overnight shifts — builds end on the same date, API rejects. An overnight shift made by copy/drag can never be re-saved from the dialog. | `owner/roster/page.tsx:1372`, `manager/roster/page.tsx:1540` |
| 2.3 | M | `PUT /api/shift/[id]` has no `start < end` check (POST has) and no past-start guard → drafts can be moved into the past, or inverted, then published. | `shift/[id]/route.ts:98-164` |
| 2.4 | M | Unassigning a published shift (`employee_id: null`) is treated as "same employee": `updateData.employee_id \|\| existing.employee_id`. Overlap/leave run against the old employee; the removed employee is **never notified**. | `shift/[id]/route.ts:122,239`; `lib/notifications.ts:455` |

## 3. Validation parity — same rule, different answer per path

| Check | Single create | Single update | copy-many | copy-shifts | duplicate | publish / publish-many | Swap |
|-------|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Approved-leave conflict | ✅ (skipped by `force`) | ✅ (skipped by `force`) | ❌ | ❌ | ❌ | ❌ | ❌ |
| Overlap | inclusive `lte/gte` | inclusive | strict `<`/`>` | strict, misses prior-day overnight | whole-range only | ❌ | strict |
| start < end | ✅ | ❌ | ✅ | ❌ (2.1) | ❌ (2.1) | – | – |
| Employee is active | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Availability | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |

- **3.1 H ✅** `force` (owner's "Continue anyway" for overlap) wraps the leave check too — `if (employee_id && !force)` at `shift/route.ts:128`, `[id]/route.ts:125`. Overriding an overlap silently rosters someone on approved leave.
- **3.2 H** Copying last week (any copy path) re-rosters, and publishing then notifies, staff on approved leave or deactivated.
- **3.3 L** Back-to-back shifts (14:00 end / 14:00 start) are a "conflict" in single create but fine in copy.
- **3.4 L** `copy-many` in-batch dedupe only catches identical times → override employee can be double-booked (`copy-many:215-218`).
- **3.5 L** Create's past-start guard is skipped if any `id` is in the body; "today" is the server (UTC) date (`shift/route.ts:103-117`).

## 4. Roster ↔ Shift state drift

- **4.1 H ✅ Roster delete reports success when it failed.** None of the child/Shift/Roster delete results are checked; swap requests are only cleared by `shift_id`, so any shift that is a swap *target* blocks the Shift delete via FK — after checklists and swaps were already deleted. Returns 200 "Roster and all associated shifts deleted". (`rosters/[id]/route.ts:152-177`)
- **4.2 M Draft rosters holding published shifts.** Deleting the last shift resets roster to draft but keeps `published_at`; create/update only re-publish when `!published_at`. **Live: 3 draft rosters hold 25 published shifts.** Roster DELETE only blocks `published` rosters → these (and `locked` ones) can be deleted with worked/upcoming published shifts, no notification, no "already started" guard.
- **4.3 M Swap-target shifts are undeletable.** FK has no ON DELETE; single delete returns raw FK error, `delete-many` fails the whole batch. **Live: 3 shifts affected.**
- **4.4 M copy-shifts silently publishes** into a published target roster with no notification; `copy-many` and `duplicate` always create drafts.
- **4.5 M Roster publish re-notifies** everything changed since the first `published_at` on every click; `publish-many` bumps `updated_at` so already-notified shifts are re-notified. Channels differ: roster publish emails, the other paths are in-app only (email commented out in `lib/notifications.ts:424-440`).
- **4.6 L Orphan/overlapping rosters.** `duplicate` returns 200 with an empty roster if shift insert fails; create-shift can leave an empty roster; `copy-shifts` and `duplicate` don't check roster overlap; roster PUT has no start≤end/overlap check and can shrink a roster so shifts fall outside it; create-shift attaches to an arbitrary overlapping roster (`limit(1)`, no order).
- **4.7 L** Moving a shift into a week owned by another roster keeps the old `roster_id`, so that roster's publish/delete misses it. Roster auto-expand silently no-ops when `roster_start/end` aren't in the body.
- **4.8 L** Publish paths move a `locked` roster to `published` (unclear whether "locked" is meant to block this).
- **4.9 L (unverified)** Checklist copy pairs source/target shifts by RETURNING order.

## 5. Downstream sync

**Timesheets / payroll**
- **5.1 H ✅ Timesheet engine uses draft shifts and only one shift per day.** No `shift_status` filter (`lib/timesheet-engine.ts:115-120`); `.find` picks the first shift (`:200`). Drafts create "Absent" rows and rostered hours, while the attendance page (published-only, `lib/attendance-absent.ts:120`) disagrees. Split shifts: second shift counts as "Over Rostered Hours". Live: 24 same-day multi-shift rows, 2 overlapping pairs, 15 past-dated drafts.
- **5.2 H ✅ Deactivated employees lose their final days' pay.** Engine only loads `status='active'` (`timesheet-engine.ts:91`); payroll reads approved timesheets only. Deactivation also leaves future published shifts assigned (1 live) and swap requests open.
- **5.3 M Shift changes after generation never reach timesheets.** Draft edits/deletes, leave approval releasing past shifts, and swaps leave stale "Absent" rows and rostered hours; `match-roster` pays from the snapshot on the timesheet, so it can pay a deleted/shortened shift.
- **5.4 L** Manual Generate accepts today/future dates → $0 "Absent" rows for shifts that haven't happened.

**Swaps**
- **5.5 H ✅ Closed swaps can be reopened.** Direct accept/decline only checks the target employee, not status → an approved/rejected/expired request goes back to `pending_approval` and can be approved again, re-applying old moves. (`swaps/[id]/route.ts:83-121`)
- **5.6 H Approval acts on stale data.** Updates by `shift_id` only — no check the shift still belongs to requester/target, no overlap/leave/active/published re-check. A shift reassigned A→C after A requested a swap moves C→B on approval.
- **5.7 M** Swap create: no leave check, no active-target check, no published/future target check, duplicate-request check covers `shift_id` only. Stale requests are never auto-expired. Cancel hard-deletes approved swaps (audit trail lost). Half-applied swap is already in `AUDIT_FINDINGS.md`.

**Reminders / notifications**
- **5.8 M** Clock-out reminders never fire for overnight shifts (`endUtc` built from `shift_date`, `shift-reminders/route.ts:151-168`).
- **5.9 L** Reminder dedupe keyed only on `shift_id`: a reassigned or rescheduled shift gets no new reminder. `Shift.clock_in/out_reminder_sent` columns are never used.
- **5.10 L** Notification text prints raw `2026-09-07T00:00:00`; `notifyShiftUpdated` fires on no-op saves; swap approvals reuse type `SHIFT_SWAP_REQUESTED` so preference filtering is wrong.

**Orders / checklists / employees**
- **5.11 L** Deleting a shift CASCADE-deletes `DailyOrderTask` (incl. `order_status`, `order_reference`); `OrderReport`/`ComplianceSubmission` use SET NULL. Moving a shift's date leaves its order tasks on the old date; changing shift type doesn't re-sync the checklist.
- **5.12 L** N/A checklist alert never fires: code compares `'na'`, enum is `not_applicable` ✅ (`checklist/[itemId]/route.ts:185,209`).
- **5.13 L** Hard-deleting an employee unassigns all their shifts silently; the `Shift.employee_id` FK is ON DELETE CASCADE, so any other employee-delete path would wipe shift history.

## 6. Timezone inconsistencies (one root cause, many symptoms)

Correct (business TZ): shift DELETE, `delete-many`, `/manager/shifts` (`createBusinessTimestamp`).
Wrong (`new Date(naive)` or browser TZ) — for AU businesses the "has ended/started" guards are off by ~10 h:
- Shift edit "already ended" — `shift/[id]/route.ts:91-93` (published shifts editable ~10 h after end; also `>=` vs checklist's `>`)
- Swap create "started"/"2 h lead" — `shifts/swaps/route.ts:151-161`
- Swap approve cutoff — `swaps/[id]/route.ts:218-221`
- Colleague tradeable filter — `shifts/colleague/route.ts:78-83`
- `isShiftMovable` — `lib/shift-dnd.ts:87` (browser TZ)
- Roster pages: today/past/locked/week dates in browser TZ (`owner:518`, `manager:585`, create guard `owner:1335`/`manager:1501`)
- `lib/employee-roster.ts:110` treats local time as UTC → ±60 min across DST
- Leave check uses `shift_date` only → overnight shift ending on a leave day passes

## 7. Owner vs Manager roster page drift (two ~4.7k-line copies)

Intentional role differences: manager permission-gates delete/tasks and is read-only for supervisors.
Accidental drift and shared bugs:

- **7.1 H ✅ (manager only)** Overlap returns 200 `{status:'conflict'}`; the manager page ignores it, shows "Shift created/updated", and the shift silently vanishes on refetch. Owner handles it. (`manager/roster/page.tsx:944-957`, `:1111-1114`)
- **7.2 H ✅ (manager only)** Pre-save checklist sends an **array** to a route that requires a single `task_text` → always 400; tasks lost. The server also auto-attaches type templates, so fixing it naively duplicates tasks. (`manager:948`)
- **7.3 H ✅ (both)** Mobile "Publish N shifts" counts the day's drafts but publishes **and notifies the whole roster**. (`owner:3336`, `manager:3466`)
- **7.4 H ✅ (both)** Selection isn't cleared on week/period change; dialogs list only the visible shifts but bulk delete/copy send **all** selected IDs. Select 3, change week, select 1, delete → 4 deleted.
- **7.5 M (both)** After copying a period the page always jumps `offset+1`, even when the target was the current week or a custom date. It looks as if the copy failed, and undo can go to the wrong week.
- **7.6 M (manager)** "Delete Empty Roster" shows when the *filtered, visible* count is 0 — deletes a roster that isn't empty.
- **7.7 M (supervisor)** Leave markers show only the supervisor's own leave (`/leave` restricts non-managers); Copy/selection (and possibly Delete) still offered in read-only mode; task counts 401 silently; `readOnly` is false until user loads; "View Profile" links to `/manager/team`.
- **7.8 L (both)** Optimistic updates write `s.status` but UI reads `shift_status` → no optimistic effect. UI sends `shift_status` to POST which ignores it.
- **7.9 L** Manager shows raw `[category_id:…]` in instructions (owner strips it); default new-shift time differs (next hour vs 08:00); owner opens a force dialog on drag conflict, manager toasts.
- **7.10 L** Month copy mixes UTC/local getters; 31-day month copied into 30-day month spills a day. Roster hours are gross (no break field on `Shift`).

---

## 8. Shift tasks (checklists) — do they follow shift changes?

> **Status 2026-09-28: fixed in the working tree (uncommitted). Needs migration `040_shift_task_attach_source.sql`
> applied BEFORE the code is deployed** (the code writes the new `attach_source` column).
> Rule: pending template tasks follow the shift's type, date and person; ticked, hand-typed, proof-carrying and
> hand-attached tasks are kept; started shifts are left alone. One engine function, `resyncShiftTasks`
> (`lib/checklist-engine.ts`), called from shift edit/move, swap approval, leave release, all three copy routes, and
> `POST /api/shift-type-templates/apply` (offered as "Update N upcoming shifts?" after a template is assigned or
> removed). Decisions taken: keep previous ticks and show "Done by <name>" (M); ask before applying template
> changes (L). 8.5 fixed in the manual-assign route, backfilled by 040, and the clock-out gate now also reads the
> `[category_id:]` tag. 8.6 fixed. 8.7: both old duplicate functions replaced by `copyShiftTasks`.
> Also fixed on the way: 7.2 (manager pre-save checklist), 7.9 (manager shows raw `[category_id:]` tag).
> Tests: `lib/__tests__/shift-task-sync.test.ts`.
> **Hardened after review (same day):** role lookup now uses the admin client, so a custom-role or supervisor edit
> no longer strips a manager's order tasks. Migration 040 no longer guesses "created within 60s = default"
> (unclear rows are kept as `manual`). It adds `ShiftTaskOverride`, which remembers tasks a manager deleted and
> templates attached by hand, so re-sync never brings back a deleted task or loses an attachment. It also adds
> unique indexes against duplicate tasks from concurrent re-syncs. Other changes:
> - "Done by" names are read from Employee (User holds only 543 of 1,956 completers).
> - A role change or a hard employee delete re-syncs that person's upcoming shifts.
> - Dashboard refetches are debounced.
> - The manager roster tag regex is fixed.

**How it works today.** Tasks are a *snapshot* stored per `shift_id` in `ShiftChecklistItem`. Which tasks a shift
gets is decided **once, at creation**, by `copyTemplateTasksToShift` (`lib/checklist-engine.ts:58`), and depends on
three inputs: the shift's **type** (via `ShiftTypeTemplateDefault`), its **date** (weekly/fortnightly/monthly
templates) and the assigned employee's **role** (order categories restricted to manager/owner). It is called from
exactly one place, `POST /api/shift` (`app/api/shift/route.ts:266`). No other operation recomputes tasks.

Tested against live data with read-only queries on 2026-09-28.

| Operation | What happens to the shift's tasks | Correct? |
|-----------|-----------------------------------|----------|
| Edit template items (add/edit/delete task) | Synced to all draft and not-yet-ended shifts (`syncTemplateItem*`) | ✅ works |
| Live refresh on roster / My Shifts pages | Subscribed to `Shift` + `ShiftChecklistItem` realtime; tasks refresh | ✅ works |
| **Assign / remove a template for a shift type** (Checklists page) | Only changes the mapping; **existing shifts untouched** — only shifts created later get it | ❌ 8.1 |
| **Reassign shift to another employee** (edit, swap approve, pool claim) | Tasks stay; not re-filtered for the new person's role; previous person's ticks stay "done" | ❌ 8.2 |
| **Change shift type** | Old type's tasks stay, new type's tasks never arrive | ❌ 8.3 |
| **Move shift to another date** (drag / edit) | Weekly/fortnightly/monthly tasks stay on the wrong day | ❌ 8.4 |
| **Copy / duplicate / copy week** | Verbatim clone of the source shift's tasks (`duplicateChecklistsBulk`), ignoring target date, target employee, current mappings | ❌ 8.4 |
| **Manually assign template to one shift** | Order tasks created **without `order_category_id`** | ❌ 8.5 |
| Employee dashboard | Task count never refreshes; shift moved away stays visible | ❌ 8.6 |

- **8.1 H ✅ Template assignment doesn't reach existing shifts.** `POST/DELETE /api/shift-type-templates` only writes
  the mapping row. If rosters are copied a few weeks ahead, a newly assigned template doesn't show up until
  shifts are created one by one after the change, and an unassigned template keeps appearing. **Live: 57
  upcoming shift×template pairs carry a template that is no longer mapped to their shift type** (43 of them
  were added at creation, i.e. the mapping was removed after, or they were cloned forward by copy).
- **8.2 M ✅ Reassign / swap doesn't re-evaluate tasks.** `PUT /api/shift/[id]` and the swap approval only change
  `employee_id`. Manager-only order categories stay on a shift now held by a plain employee (the manual
  "assign template" route *refuses* this combination, the reassign path silently allows it). Tasks the previous
  employee ticked stay `done` under their name. **Live: 4 tasks ticked by one employee, then the shift was
  reassigned 45 min later (2026-09-03) — the new assignee sees them already done.**
- **8.3 M Shift type change never re-syncs tasks** (`copyTemplateTasksToShift` is create-only).
- **8.4 M ✅ Date-based templates end up on the wrong day.** Copy clones verbatim and drag/move doesn't recompute.
  **Live, last 30 days: weekly "Checking storage supplies" (Mondays) on 3 of 5 shifts that aren't Mondays;
  monthly "Sales report" (1st) on 3 of 4 shifts on other dates, 1 of each upcoming.** Copy also clones tasks from
  old, ended source shifts, which template-item sync deliberately doesn't update, so stale task wording carries forward.
- **8.5 M ✅ Manually assigned order tasks lose their category link.** `PUT /api/shift/[id]/checklist`
  (`route.ts:392-403`) builds order tasks without `order_category_id` (the auto path at `checklist-engine.ts:277`
  sets it). Copy then clones the unlinked tasks forward every week. **Live: 176 of 199 order tasks in the last
  60 days are unlinked (every week since 2026-08-03); 28 are upcoming.** They still work only because the clock-out
  gate falls back to matching the text `"Order <category name>"`. **Renaming an order category will block those
  employees at clock-out** ("not linked to an order category"). The gate also ignores the `[category_id:]` tag that
  the UI's "Go to Orders" link (`lib/orders/shift-link.ts`) uses, so the link works while the gate fails.
- **8.6 L ✅ Employee dashboard doesn't refresh live.** It shows each shift's task count, but it doesn't subscribe to `ShiftChecklistItem`,
  and its `Shift` UPDATE subscription is filtered on `employee_id=me`. Realtime applies that filter to the *new*
  row, so when a shift is reassigned or swapped away, the old owner's dashboard keeps it until reload
  (`app/employee/dashboard/page.tsx:33-60`). The My Shifts pages use the unfiltered invalidator and are fine.
- **8.7 L** `duplicateChecklist` (single) in `lib/checklist-engine.ts:402` is dead code (no callers), and it behaves
  differently from the bulk version that's actually used. Delete it to avoid confusion.

---

## 9. Second pass: new findings (2026-09-28)

These were found after sections 1–8 were written and are not duplicates of them. ✅ = confirmed first-hand.

**Roster screens**
- **9.1 H ✅ Unassigned shifts and shifts of inactive staff never appear on the roster.** The grid only draws rows for
  active employees; the `"unassigned"` bucket (`owner/roster/page.tsx:1495`, `manager:1712`) is never rendered.
  Leave approval *creates* such shifts and tells the manager to "reassign them from the Roster page", which isn't
  possible. The shifts stay published and counted. **Live: 23 unassigned (18 published), 16 held by inactive staff.**
- **9.2 H Roster Publish / Delete / Duplicate act on ONE roster but count the whole view.** In month view with four
  weekly rosters the button says "Publish 40 shifts" and publishes only the newest week (`currentRoster` =
  newest overlapping roster, `owner:1512`).
- **9.3 M Adding a shift in fortnight/month view stretches a roster to the whole view**, because it sends
  `roster_start/end` = view bounds. Example: a 6–12 Oct roster becomes 6–31 Oct and overlaps later rosters.
- **9.4 M Employee My Shifts flickers and reloads every minute.** "Now" is part of the query key
  (`employee/shifts/page.tsx:103-205`). Tasks briefly lock.
- **9.5 M A notification link (`?shiftId=`) keeps reopening the shift dialog**, including after "Shift Actions"
  (`employee/shifts:285-304`, `manager/shifts:353-365`).
- **9.6 M An employee can tick next week's tasks from the grid view.** `pickActiveShift` only sees the displayed
  period, and the PATCH route has no time check (`employee/shifts:226, 415`; `checklist/[itemId]:61-73`).
- **9.7 M My Shifts snaps back to the roster's period** after the user picks Monthly (`employee/shifts:309-326`).
- **9.8 M ✅ Manager/supervisor team profile "Shifts" tab** lists every shift ever, including drafts, and prints
  `shift.status`, which doesn't exist, so every row says "(undefined)"
  (`manager/team/[id]/components/employee-shifts.tsx:12,35`).
- **9.9 L Mobile "Rostered only" week totals change with the selected day. The fortnight view slides weekly and
  isn't tied to the roster cycle. Mobile day view has no leave or availability markers.**
- **9.10 L Employee picker** labels custom roles and owners "Staff" and searches the raw role, unlike the grid.
- **9.11 L More browser-timezone checks:** bulk-delete preview, copy dialog "past" check, My Shifts week, swap dialog date.
- **9.12 L** The transfer candidate list hides colleagues with an overlapping *draft*, which reveals the draft.
  `/api/shifts/me` ignores the roster `published_at` rule stated in its own comment.

**Tasks, templates and orders**
- **9.13 H ✅ Deleting a checklist template deletes every task ever created from it**, including ticked history,
  proof photos and compliance links (`checklist-templates/[id]/route.ts:228-237`). **Live: 2,363 past tasks,
  1,870 of them ticked.**
- **9.14 H Deleting an order category is a hard delete** despite its "soft delete" comment. Order reports cascade
  away and ticked "Order X" tasks are deleted (`order-categories/[id]/route.ts:179-257`).
- **9.15 M ✅ Order tasks ignore the category's order days.** `buildTemplateTasks` never reads `order_days`, while the
  order guide does. **Live: 44 of 94 order tasks in the last 30 days fell on non-order days.**
- **9.16 M ✅ Renaming an order category never renames shift tasks.** The update filters on `item_id`, which
  `ShiftChecklistItem` doesn't have, so it fails silently. It also overwrites custom template wording
  (`order-categories/[id]/route.ts:143-167`).
- **9.17 M Template-item sync edits tasks mid-shift and rewrites ticked tasks' text** (no status filter), and its
  scope ("not ended") differs from re-sync ("not started"). Changing a category's role, archive flag or a template's
  schedule doesn't re-sync upcoming shifts. `ChecklistTemplate.is_active` is ignored.
- **9.18 M The supplier cut-off reminder can never fire.** It needs `DailyOrderTask` rows, which are no longer
  created. **Live: none since 2026-09-15; 0 reminders ever sent.**
- **9.19 L "Order confirmed" messages show UTC time** ("at 00:54" for 10:54 AEST).

**Other modules**
- **9.20 M The "notify managers about shifts" switch also silences managers about their OWN shift swaps**
  (`lib/notifications.ts:79-126`).
- **9.21 M Notification links 404 or bounce for owners, supervisors and custom roles**, e.g. `/owner/shifts` and
  `/supervisor/shifts` don't exist (`notifications.ts:187-198`, `notification-bell.tsx:176-188`).
- **9.22 M Availability is only half enforced.** Available-from/to hours are never checked, and marking a day
  unavailable doesn't flag an existing published shift (**live: 2**). The availability API lets supervisors and
  custom roles edit anyone's availability, doesn't check the business, and accepts past dates.
- **9.23 M Dashboard "Next shift" includes drafts and compares local times with UTC "now". "Shifts today" counts
  drafts and the unassigned shifts the roster hides.**
- **9.24 L** Custom-role users get no shift gate on orders, then confirming fails.
- **9.25 L** There are no public-holiday markers or costing on the roster. The QLD business timezone is set to
  Sydney (an hour off from 4 Oct).
- **9.26 L** The compliance-overdue cron isn't scheduled in `pg_cron`.

---

## Verified as consistent
`/api/shifts/me` and `/api/shifts/colleague` are published-only; kiosk, `attendance/me`, order reports and daily orders use published shifts only; kiosk requires an active employee; payroll/Xero read approved timesheets only (never `Shift`); `ShiftSale` has no link to `Shift` (nothing to orphan); code status strings match DB enums.

Out of scope, noted: live `cron.job` commands embed the plaintext `CRON_SECRET` (readable by anyone with DB access to the `cron` schema). The cron schedule itself is confirmed (reminders every 5 min, timesheets every 15 min).

---

## Decisions needed

- **A. RLS (1.1):** add role-aware policies (employees: SELECT own + published; no direct writes on Shift/TimeSheet), or revoke table writes from `authenticated` and route everything through the API?
- **B. "My Shifts" permission (1.2):** split into `shifts` (own only, scoped routes `/api/shifts/*`) and remove `shifts` from every `/api/shift/*` write route? Recommended.
- **C. Leave vs `force` (3.1/3.2):** should approved leave be a hard block that `force` cannot override, and should copy/duplicate *skip* (vs refuse) leave-conflicted shifts?
- **D. Timesheets from drafts (5.1):** published-only, or keep drafts? And sum all shifts per day for split shifts?
- **E. Deactivated staff (5.2):** generate timesheets up to the deactivation date; on deactivation auto-unassign future shifts + cancel swaps?
- **F. Stale timesheets (5.3):** regenerate unapproved timesheets when a past shift changes, or flag them "roster changed"?
- **G. Swap-target FK (4.3):** change `target_shift_id` to ON DELETE SET NULL (migration), and fix roster delete to check every error / run as one RPC?
- **H. Roster status model (4.2/4.8):** derive roster status from its shifts instead of storing it, and define what `locked` means?
- **I. Timezone (§6):** one shared `businessNow()` / `isShiftStarted(shift, tz)` helper used by every guard, server and client?
- **J. UI duplication (§7):** merge owner/manager roster pages into one component with role props (removes drift permanently), or patch 7.1–7.4 in both files now?
- **K. Constraints:** add DB `CHECK (end_time > start_time)` and optionally a per-employee exclusion constraint against overlap?

- **L. Task re-sync (§8):** one `resyncShiftTasks(shiftId)` that re-evaluates template tasks after any change of
  type / date / employee / mapping / copy, touching only **pending** template-sourced items (keep done items and
  ad-hoc tasks)? Or keep snapshots and only warn "tasks may be out of date"?
- **M. Reassign/swap with ticked tasks (8.2):** reset the previous employee's ticks to pending, or keep them as history?
- **N. Order-task link (8.5):** fix the manual-assign route and backfill `order_category_id` from the `[category_id:]`
  tag (same as migration 002 pass 2) — recommended before anyone renames a category.

Suggested order if fixing: 1.1, 1.2, 1.3 → 2.1, 7.3, 7.4, 7.1 → 5.1, 5.2, 5.5, 5.6 → 3.1 → 4.1–4.3 → §6 → rest.
