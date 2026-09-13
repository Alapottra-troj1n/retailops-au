# Leave Module — Notifications & Shift Conflicts

Investigation on **2026-09-10** for a team decision. Two questions were asked:

1. Do leave request / approval notifications work?
2. If a shift is published, does leave still work?

Method: read every file on the leave path (`lib/leave-logic.ts`, `app/api/leave/**`, the three leave
pages, `lib/notifications.ts`, `lib/notification-routes.ts`, the settings screens), ran the leave test
suite, and queried the live database (read-only, counts only).

---

## The two answers

**1. Leave notifications do not work — because they were never built.** Nothing is broken; the code
simply does not exist. No leave notification type is defined, no leave route emits one, and the live
`notifications` table (1,350 rows across 14 types) has never held a single leave-related row. Meanwhile
**three separate settings switches promise the feature** and do nothing.

**2. A published shift blocks the leave request outright — and so does a draft one.** The request is
refused with HTTP 409 *"Conflict detected: Employee already has N shift(s) rostered during this
period."* The employee only discovers this after pressing Submit. There is no "request anyway and let
the manager fix the roster" path. Separately, the reverse guard has a hole: a **pending** request does
not stop the employee being rostered, and approval never re-checks — so an approved leave and a
published shift can coexist on the same day with nothing flagging it.

---

## 1. Notifications — evidence

| Check | Result | Where |
|---|---|---|
| `NotificationType` union contains a leave type | **No.** 27 members; none for leave. | `lib/notifications.ts` (the `NotificationType` union) |
| Any `createNotification` / `sendEmail` / push call under `app/api/leave/` | **None.** | `grep` of `app/api/leave/**` — zero hits |
| Any leave emitter anywhere else in `app/`, `lib/`, `components/`, `hooks/` | **None.** | repo-wide grep |
| Leave pages notify anyone other than the acting user | **No** — `toast.success(...)` to self only. | `app/employee/leave/page.tsx:83`, `app/manager/leave/page.tsx:94,105`, `app/owner/leave/page.tsx:84` |
| Live `notifications` table has ever held a leave row | **No.** 14 distinct types, 0 leave. | live DB |
| Approval route notifies the employee of the decision | **No.** Writes status + audit row, moves balance, returns. | `app/api/leave/[id]/route.ts` PUT (~:100-240) |

### Three switches that promise it and do nothing

| Switch | What it says | What it does |
|---|---|---|
| **Business → "Notify Managers on Leave Requests"** (`notify_managers_leave`) | "Allow managers to receive alerts for employee leave requests." | Column exists in the live `Business` table and the toggle writes to it — but `MANAGER_TOGGLE_MAP` in `lib/notifications.ts` has **no leave entry**, so nothing ever reads it. |
| **Per-user preference "Leave Requests"** (`LEAVE_REQUESTED`) | "Notify when an employee requests leave." | `LEAVE_REQUESTED` is not in the `NotificationType` union. `/api/notifications/preferences` does not validate the type, so it silently saves a preference for an event that never fires. `components/settings/notification-settings.tsx:35` |
| **Employee profile → `leave_requests_notifications_enabled`** | (read/written by the owner employee page) | Referenced at `app/owner/employees/[id]/page.tsx:135,156,309,623`. **No column of that name exists on the live `Employee` table.** Worth a separate look — it may be silently dropped by the column-degradation logic, or it may be an error path nobody has hit. |

### It was planned

`lib/notification-routes.ts:95` carries the comment `// Leave request notifications` — above a block
that handles `EMPLOYEE_JOINED`. A leftover from work that was started and not finished.

**Assessment:** this is a *feature gap presented as a feature*. The UI implies owners and managers will
be told about leave requests and employees will be told the outcome; today the only way anyone learns
either is by opening the Leave page.

---

## 2. Shift ↔ leave — evidence

### 2a. Requesting leave when a shift exists → refused

`lib/leave-logic.ts:12-34` — `checkLeaveConflicts()`:

```ts
.from('Shift')
.eq('business_id', businessId)
.eq('employee_id', employeeId)
.gte('shift_date', startDate)
.lte('shift_date', endDate);
// ← no .eq('shift_status', 'published')
```

Called from `app/api/leave/route.ts:145-149`; any hit → **409**.

Consequences:

- **Draft shifts block too.** A manager's unpublished plan — which the employee cannot even see —
  stops the employee requesting leave, with a message that says "rostered".
- **The employee finds out only on Submit.** `app/employee/leave/page.tsx` has no awareness of shifts
  (zero references); the 409 surfaces as a red toast after the fact.
- **Fails open on a database error** — returns `[]` and the request goes through
  (`lib/leave-logic.ts:28-31`). Already recorded in `AUDIT_FINDINGS.md` §9.
- **No test exercises the rule.** The only leave suite mocks it away:
  `lib/__tests__/leave-documents.test.ts:103` → `vi.mock('@/lib/leave-logic', () => ({ checkLeaveConflicts: async () => [] }))`.

### 2b. Rostering someone who has leave → refused only if the leave is *approved*

`lib/leave-logic.ts:39-61` — `checkShiftConflictWithLeave()` filters `.eq('status', 'approved')`.
Used by `app/api/shift/route.ts:155` (create) and `app/api/shift/[id]/route.ts:154` (edit) → 409.

**Pending leave does not block rostering.** A manager can publish a shift on a day the employee has
asked off.

### 2c. The gap between them — approval never re-checks

`app/api/leave/[id]/route.ts` does not import or call `checkLeaveConflicts` (verified by grep). So:

```
1. Employee requests leave for Friday            → pending   (no shift yet: allowed)
2. Manager publishes Friday roster incl. them     → allowed   (leave is only pending)
3. Manager approves the leave                     → allowed   (no re-check)
4. Result: approved leave AND a published shift on Friday. Nothing flags it.
   The shift stays on the roster; the timesheet engine will record them Absent.
```

This is reachable today with normal use — it does not need a race, only the ordinary sequence
"ask for leave, then get rostered, then get approved".

---

## 3. What does work (so it is not re-done)

Verified in code and covered by the 18 passing tests in `lib/__tests__/leave-documents.test.ts`:

- Nobody can approve their own leave; a manager's or owner's leave needs an owner
  (`app/api/leave/[id]/route.ts` ~:132-139).
- Re-sending the same status is a no-op (stops double balance moves).
- Approval moves `pending_hours` only; `taken_hours` moves once, in payroll.
- Document rule enforced server-side; certificate access is a 10-minute signed URL.
- Paid leave cannot be deleted; deleting approved leave releases its pending hours.
- Every status change writes an `AuditLog` row.

---

## 4. Live data context

| | |
|---|---|
| Leave requests ever | **1** (approved) |
| Leave notifications ever | **0** |
| Shifts | 591 published, 36 draft |

The module has barely been used by real staff, which is consistent with `PRODUCT.md` listing Leave as
"not yet relied on by real users". That also means the gaps above have not yet cost anyone anything —
they will the first time a venue leans on it.

---

## 5. Decisions needed

### D1 — Build leave notifications? (recommend: yes)

All the infrastructure exists (`createNotification`, push, per-user preferences, the manager toggle
map, deep-link routing). The work is additive:

- three types: `LEAVE_REQUESTED`, `LEAVE_APPROVED`, `LEAVE_REJECTED`
- `POST /api/leave` → notify owners, plus managers gated by the existing `notify_managers_leave`
- `PUT /api/leave/[id]` → notify the employee of the outcome (with the rejection reason)
- one `MANAGER_TOGGLE_MAP` entry, two `notification-routes.ts` entries
- tests for each

Effort: small. It also makes the three dead switches true instead of removing them.

### D2 — What should happen when leave is requested over an existing shift? (needs a product call)

| Option | Behaviour | Fits |
|---|---|---|
| **A. Block on published only** | Draft shifts no longer block (they are the manager's private plan). Keep the hard 409 for published. Show the conflict in the form *before* Submit. | Smallest change; still a hard wall |
| **B. Allow, and show the reviewer the impact** | Request always goes through. The conflicting shifts are attached to it, and the approval screen says *"Approving will leave N shift(s) on [dates] uncovered."* Approve then unassigns or flags them. | `PRODUCT.md` principle 4, *"Nothing decided blind"*, and its own copy example *"Approving will reassign this shift…"* |
| **C. Leave as is** | Any shift, draft or published, blocks. | Zero work; the current confusing behaviour |

Recommendation: **B**, because it puts the decision with the person who can act on it (the manager
owns the roster; the employee cannot fix a conflict they cannot see). If B is too large for now, **A**
is a safe interim.

### D3 — Close the pending-leave race (recommend: yes, whichever D2 is chosen)

Re-run the conflict check at approval time in `PUT /api/leave/[id]`. Under option A: refuse the
approval and say why. Under option B: show the impact and unassign/flag on approve. Either way the
current silent coexistence goes away.

Also worth deciding: should **pending** leave warn (not block) when rostering? A one-line change to
`checkShiftConflictWithLeave` plus a warning in the roster UI.

### D4 — The three dead switches

Follows D1. If notifications are built, they become real. If not, remove them — a toggle that does
nothing is worse than no toggle. The `leave_requests_notifications_enabled` column reference needs its
own look regardless (see §1).

### D5 — Test the rule instead of mocking it

Whatever D2 decides, `checkLeaveConflicts` and `checkShiftConflictWithLeave` should get their own
tests, including the fail-open case.

---

## 6. Decisions taken — implemented 2026-09-10

The owner chose **D1, D2 option B, D3, D4, D5**. All five are built; 934 tests pass (49 files),
including 24 new ones for this work.

| Decision | What was built | Where |
|---|---|---|
| **D1 — notifications** | Three new types. `LEAVE_REQUESTED` → owners, plus managers subject to the business "Notify Managers on Leave Requests" toggle (now wired into `MANAGER_TOGGLE_MAP`). A manager's or owner's own request goes to **owners only**, since only an owner may decide it; the person who filed it is never notified. `LEAVE_APPROVED` / `LEAVE_REJECTED` → the employee, with the rejection reason when given; a request cancelled *for* someone by a manager also tells them. Nobody without a login is notified, and a notification failure never fails the request. | `lib/notifications.ts`, `lib/notification-routes.ts`, `app/api/leave/route.ts` (POST), `app/api/leave/[id]/route.ts` (PUT) |
| **D2 — policy B** | Being rostered no longer refuses a leave request (the 409 is gone, for drafts and published alike). The conflicting shifts are returned with the request and the employee is told they are rostered. `GET /api/leave` attaches `conflicting_shifts` to every **pending** request for owners/managers in **one** batched Shift read, so the reviewer sees the roster impact on the card before touching Approve. | `lib/leave-logic.ts` (`attachShiftConflicts`, `conflictLookupBounds`), `app/api/leave/route.ts` (GET, POST), `components/leave/shift-conflicts.tsx`, both leave pages |
| **D3 — approval re-checks** | Approving re-reads the roster. If shifts exist, the caller must send `acknowledge_shift_conflicts: true`; otherwise a **409** comes back carrying the shifts and the sentence *"Approving will leave N rostered shifts uncovered on …"*. With acknowledgement, the shifts are set `employee_id = null` (released to the roster as unassigned) **before** the leave row is marked approved — a failure part-way leaves a pending request with freed shifts, visible and retryable, never an approved absence with the person still rostered. Each released shift gets its own `AuditLog` row. The UI shows the shifts in a confirmation ("Approve and release shifts") before sending the acknowledgement, and handles a stale list by reopening that dialog on the 409. | `app/api/leave/[id]/route.ts`, `app/manager/leave/page.tsx`, `app/owner/leave/page.tsx` |
| **D4 — dead switches** | `notify_managers_leave` and the per-user "Leave Requests" preference are now real (see D1). The five phantom `*_notifications_enabled` fields on the owner employee page — form state for columns that do not exist and an API allowlist that dropped them — were removed, together with the `isOnlyNotifications` branch that depended on them. | `lib/notifications.ts`, `app/owner/employees/[id]/page.tsx` |
| **D5 — tests** | `checkLeaveConflicts` / `checkShiftConflictWithLeave` now **throw** on a failed read (they used to return `[]`, i.e. "no conflict"); the three callers answer **503** *"Could not check the roster right now"*. Both rules, the batching helpers, the notification recipients and wording, the acknowledgement gate, the release-before-approve ordering, and the failure paths are covered in `lib/__tests__/leave-logic.test.ts` (9) and `lib/__tests__/leave-notify.test.ts` (15). The old `leave-documents.test.ts` no longer mocks the rule away wholesale — only the roster read. | `lib/leave-logic.ts`, `app/api/shift/route.ts`, `app/api/shift/[id]/route.ts`, tests |

**Follow-ups from the first walkthrough (same day):**
- `shift_date` is a `timestamp without time zone`, so rows arrive as `2026-09-07T00:00:00`. The first cut
  split that on `-` ("Rostered on Invalid Date") and, worse, compared it raw against the leave's
  `YYYY-MM-DD` end date — which dropped the last day of every range from the card. Normalised at the source
  (`shiftDateKey`) and pinned by tests.
- The roster's refusal read *"approved leave (undefined)"* — the shift routes read `.leave_type` off a
  bare `LeaveRequest` row. The check now joins `LeaveType(name)` and `describeLeaveBlock()` says *"on
  approved Annual Leave on 8 Sep 2026 (7 Sep – 9 Sep 2026). Cancel the leave first, or roster someone else."*
- **Approved leave is now marked on the roster grid** (`components/roster/leave-marker.tsx`, both twins):
  an "On leave · Annual Leave" chip in the cell, the cell tinted, drag-drop and click-to-add refused with
  the same message the API gives, and the add-shift dialog checks it before submitting. Live-updates on
  `LeaveRequest` changes. Approved leave only.
- The approval confirmation is a bottom-sheet dialog matching the page's other dialogs (who · leave type ·
  dates, each shift with day, time and Draft/Published, and what approving does), replacing the generic
  centred modal.

**Still open, deliberately (not decided):** whether a *pending* request should warn when someone is
rostered over it. Today only approved leave blocks a shift (`checkShiftConflictWithLeave`), which is
unchanged. Under policy B this is now a much smaller gap — the reviewer sees the shift and releases it
on approval — but a roster-side "they have asked for this day off" hint would close it entirely.

**Not verified in a browser.** The pages typecheck and the routes are covered by tests; the confirmation
dialog and the card note have not been clicked through against a running app.

## 7. Verification — 2026-09-12

Asked: *is the leave module working as expected?* Three sources of evidence.

### 7a. Automated — 943 tests across 50 files pass

Leave-specific: `leave-logic` (12), `leave-notify` (15), `leave-documents` (18), `leave-dates` (6) — 51 tests
covering the request rules, the document rule, deletion and balance release, the roster conflict rules,
fail-closed behaviour, the acknowledgement gate, release-before-approve ordering, notification
recipients and wording, deep-link routing, and the date-shape defects found on 10 Sep. Payroll's
consumption of approved leave is covered in `payroll-engine.test.ts` (8B.1–8B.10). `tsc` clean.

### 7b. Real use — the 10 Sep run, read back from the live database

The owner requested and approved an 11–12 Sep leave on 10 Sep, with two draft shifts on those days.
Every step left the row it should have:

| Step | Evidence |
|---|---|
| Request created | `LeaveRequest` row, status `pending`, 11–12 Sep, `paid_in_payroll_id` null |
| Reviewers told | 2 × `LEAVE_REQUESTED` notifications, 2 s after the insert |
| Shifts released before approval | 2 × `AuditLog` rows *"Released from roster: leave request … approved"* at 15:12:56–57; both `Shift` rows now `employee_id = null`, still `draft` |
| Leave approved | `AuditLog` *"Leave request approved"* at 15:12:58 — **after** the releases, as designed |
| Employee told | 1 × `LEAVE_APPROVED` at 15:13:00 |
| Balance moved | `LeaveBalance` 2026: `pending_hours 16`, `taken_hours 0` — approval reserves, payroll takes |
| Nothing left rostered | 0 shifts for that employee inside the leave range |

A second request (13 Sep, pending) produced 2 × `LEAVE_REQUESTED` with no roster clause — correct, no
shift that day.

**Two blemishes in that data, both from before the same-day fixes:**
- The three notification messages contain *"rostered on Invalid Date, Invalid Date"* — written at 15:11
  and 15:13, before the `shift_date` timestamp-shape fix. The code is fixed; the stored text is not. A
  one-off correction is proposed below.
- The 11–12 Sep request is stored as **16h**. It is a Friday–Saturday, so the corrected form estimate
  would have said 8h; the balance reserved 16. Hours are the requester's figure and editable — but this
  row's value came from the bug, and payroll will pay what is stored.

### 7c. Code trace — every surface that decides leave

Approve/reject is called from **five** places, not two: the owner and manager Leave pages, the
**Approvals hub** (list *and* calendar, through one `approveItem`), and the leave tab on each of the owner
and manager **employee profile** pages. On 12 Sep the last three still sent a bare `approved` with no
acknowledgement — so on a rostered request the API's gate would answer 409 and those screens would show
a raw error with no way through. The safety rail held; the door did not exist. All three now use the same
`ApproveOverShiftsDialog`, read the same `conflicting_shifts` the list already returns, and handle a stale
list the same way. There is now one decision component and one API contract behind every Approve.

Also traced and sound: `DELETE /api/leave/[id]` (own-pending only, refuses paid leave, releases pending
hours, removes the file); `GET …/document` (10-minute signed link, reviewer-or-owner only);
`/api/leave/balances` (owner-only PATCH); `/api/leave/types` (owner-only writes, back-fills zeroed balances).

### 7d. What "working as expected" does and does not mean here

**Works, with evidence:** request → notify reviewers → review with roster impact in view → acknowledge →
release shifts → approve → notify employee → balance reserved → roster marks the days → rostering over
approved leave refused with a named reason → payroll pays from the approved request once.

**Not verified by me:** no browser walkthrough was driven by me (the pages typecheck and lint at HEAD
parity; the flow above is your own run read back from the database). The roster marker, the approval
sheet, and the three newly-wired surfaces are unseen.

**Known limits (not defects):**
- `total_hours` is free-typed with only `> 0` enforced. A 24h single-day request is accepted (one exists,
  pending, for 13 Sep).
- A **pending** request does not warn on the roster. Still the open decision from §6.
- No leave carry-over (`max_carry_over` stored, never read) and no accrual on the leave itself — both
  recorded in `AUDIT_FINDINGS.md` and out of this scope.
- A custom role with `leave:read` but not owner/manager sees only their own requests in the list and no
  `conflicting_shifts` — pre-existing behaviour, unchanged.

### Follow-ups applied 2026-09-12 (owner approved)

- **Data correction — done.** The three notification rows for request `2c3ad061…` had
  `'Invalid Date, Invalid Date'` replaced with `'11 Sep, 12 Sep'` (2 × `LEAVE_REQUESTED`, 1 × `LEAVE_APPROVED`;
  row count confirmed before and after). No other rows were touched.
- **Hours cap — added.** `POST /api/leave` now refuses `total_hours` above 24 × calendar days in the
  range: *"Total hours cannot exceed 48 for 2 days of leave"* / *"…exceed 24 for a single day of leave"*.
  Anything below that stays the requester's figure. `calendarDays` / `maxLeaveHours` live in
  `lib/leave-dates.ts`; covered in `leave-dates.test.ts` and `leave-documents.test.ts`.
- The existing 24h single-day request (13 Sep, pending) predates the cap and is unchanged.

## Not in scope of this report

Leave balances, accrual, payroll pricing of leave, and Xero handling of leave were reviewed in the
2026-09-09 codebase analysis and are recorded in `AUDIT_FINDINGS.md`. Nothing there changes the
answers above.
