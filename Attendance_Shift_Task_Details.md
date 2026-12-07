# Attendance drawer — view order and sales entry details from the shift checklist

Built 2026-12-06. Uncommitted. Not checked in the browser.

## The ask
In the attendance details (the right-hand drawer opened from a row on Attendance), the
Shift Checklist should let the owner/manager open the details of an **order checklist**
task and a **sales entry** task.

## What was there before
- **Sales entry** tasks already showed `SalesEntryCompact` (who, status, total, clerks,
  mismatch) with **View details**, which opens the full entry (`SalesEntrySummary`,
  approve / reject). It opens above the drawer (dialog `z-100` > drawer `z-55`). Unchanged.
- **Order** tasks showed only the task text and a Done/Pending badge. There was no way to see
  what was ordered. Only the roster's Edit Shift checklist had "View submitted order →".

## What changed
| File | Change |
|---|---|
| `components/order-guide/order-report-detail-dialog.tsx` | New export `findOrderReportForTask(reports, item)`: matches a task to its order by `order_category_id`, or by the name "Order <category>" for pre-002 rows (same rule as the roster's inline `orderReportForTask`). |
| `components/order-guide/order-task-compact.tsx` | **New.** The order counterpart of `SalesEntryCompact`: who placed it, the reference, "N of M products ordered", the time placed, and **View details**. Shows "Order not placed from this shift" when there is no report. Shows nothing if the reports can't be read. |
| `app/owner/attendance/page.tsx` and `app/manager/attendance/page.tsx` (supervisor re-uses the manager page) | Fetch `GET /api/order-reports?shift_id=<active shift>` (`retry: false`). Order task rows show `OrderTaskCompact`. **View details** opens `OrderReportDetailDialog` (products, quantities, proof photo, search). Orders placed from the shift that no order task accounts for appear under the checklist in `ShiftOrdersPanel`. |

## Access
`/api/order-reports` needs Order Guide read (owner, manager). A supervisor, or anyone
without that permission, gets an error. The order rows then show no order line, and
"not placed" is not shown by mistake.

## Not done / gaps
- Not checked in a browser (owner, manager, supervisor) or on a phone.
- ~~Compliance-log tasks have no view in the drawer~~ — done in round 2 below.
- The roster still has its own inline `orderReportForTask`. It could switch to the shared helper.
- Verification: `tsc --noEmit` passes. ESLint: the new components are clean, and the pages add no new rule types (existing `any` style).

---

## Round 2 — 2026-12-06: manual orders, compliance logs, "Done outside the checklist"

### The ask
Show manual orders (placed by an employee with no task), and do the same for sales entries
and compliance logs, in the attendance details.

### Findings (how the data links to a shift)
- **Manual orders** (`manual: true` in the OrderReport payload) are always saved against the
  employee's own shift (`/api/order-reports` POST requires a shift for staff). So
  `GET /api/order-reports?shift_id=` already returns them.
- **Sales entries:** staff can only enter sales through a Sales Entry task. `POST /api/sales`
  and `/api/sales/shifts` are owner-only, and those owner rows carry no shift or employee.
  So an employee never has a sales entry without a task. The task row's `SalesEntryCompact`
  covers it.
- **Compliance logs** link to a task by `ShiftChecklistItem.compliance_submission_id`. A log can
  carry `shift_id`. Manual logs (migration 047) and logs filled in from the app often have
  **no shift**, only `user_id` and `submitted_at`.

### What changed
| File | Change |
|---|---|
| `app/api/compliance-reports/route.ts` | New `?for_shift=<shift_id>`: logs with that `shift_id`, **or** shift-less logs by the rostered employee's `user_id` within the shift's business-local day (`createBusinessTimestamp` midnight to next midnight). Unknown shift → empty list. Falls back to `shift_id` only when the employee has no user. |
| `components/compliance/compliance-log-compact.tsx` | **New.** Card: who, status, out-of-range count, readings, time, "Entered by hand by …" for manual logs, and **View details** (opens `ComplianceReportDetailDialog`). Optional `title`/`badge` for standalone use. "Log not submitted yet" when there is no log. Shows nothing if the logs can't be read. |
| `components/order-guide/order-task-compact.tsx` | Optional `title` and `badge` props. |
| `components/order-guide/order-report-detail-dialog.tsx` | `OrderReportRow.manual?: boolean` (the API already sent it). |
| Owner + manager attendance pages | Compliance task rows show `ComplianceLogCompact`. New **Done outside the checklist** section under the checklist: orders no task covers (badge **Manual order** or **No task**) and compliance logs no task covers (badge **Manual entry** or **No task**), each with View details. It replaced the folded `ShiftOrdersPanel` from round 1. N/A tasks show no "not submitted/placed" chip. |

### Gaps
- `for_shift` was **not run against the live database**. A read-only check with the service key
  was blocked, so the PostgREST `or(... and(...))` filter is untested on real data.
- An overnight shift only picks up shift-less logs from the shift's start date (the business day).
- Not checked in a browser.

---

## Round 3 — 2026-12-06: manual and task order for the SAME category on one shift

### Report from testing
Test store, one shift. The employee placed a **manual** Fruit and Veg order. The admin then added a
Fruit and Veg order task to the shift, and the employee completed it. The order report page showed
two orders. The drawer showed one "fruit and veg order" card under *Done outside the checklist*,
and its details were the task order's items. It was unclear which order was the manual one.

### Causes found in code
1. **Matching by category alone.** `findOrderReportForTask` took the first report of the task's
   category, manual or not, so a manual and a task order of the same category could land on the wrong rows.
2. **One order per category per shift per day.** `OrderReport` has the unique index
   `order_report_unique_scoped (business_id, category_id, order_date, shift_id) NULLS NOT DISTINCT`
   (001_RUN step 5), and POST upserts on it. A task order confirmed on the same shift and date as an
   earlier manual order of the same category **overwrites** it: items, `confirmed_at`, and
   `payload.manual`. Two rows can only exist if the `order_date` or `shift_id` differ. **Not checked
   against the live rows** (read-only SQL was blocked twice).

### Changed
- `findOrderReportForTask`: never matches a manual report; newest first. The roster (owner and manager)
  now uses it too, in place of its inline copy.
- Labels: the task-row order card shows **Task order**; outside cards show **Manual order** or
  **Placed without a task**; the order details window shows the same label beside its title
  (`kindLabel` prop; falls back to "Manual order" when `report.manual`). The card shows the order date.
- Section help text: "Orders and logs placed on this shift without a task — e.g. a manual order placed
  before the task was added."

### Open
- Whether to keep both orders when the same category is ordered by hand and then through a task.
  This needs a migration (e.g. an `is_manual` column in the unique key) and a change to the POST upsert.
  Waiting on the user.

---

## Round 4 — 2026-12-06: the SQL result, and the user's layout decision

### What the data showed (user ran the read-only SQL)
- The test shift `1a2c5b10…` had **one** OrderReport: "fruit and veg", 40 items, `manual` = null,
  11:10 UTC. The manual order and the later task order were the same category, shift and date, so the
  task confirmation **overwrote** the manual row (`order_report_unique_scoped` + upsert). The manual
  items are no longer in OrderReport; AuditLog keeps a copy of each confirmation.
- The second order on the report page was a different shift's Fruit and Veg order (`d3e5060c…`).
- The drawer listed the single order outside the checklist because the admin's task could not be
  linked to it: only `item_type = 'order'` rows were matched. A plain task typed as "Order fruit and veg"
  is treated as an order task by the order screen (`isOrderTask`) and is ticked by name on confirmation.

### User's decision
Show clearly which orders came from the shift checklist task and which were placed manually. Use two
places, and show the manual section **only when the employee actually placed a manual order**.

### Changed
- `isOrderTaskItem(item)` (new, in `order-report-detail-dialog.tsx`): `item_type 'order'`, a category
  link, the `[category_id:]` tag, or text "Order X" / "X order". Sales and compliance item types are never order tasks.
- `findOrderReportForTask`: link → tag → name (normalised; strips the "order" prefix or suffix). Never
  returns a manual order; picks the newest.
- Attendance drawer (owner + manager):
  - Every order-type task row (including plain "Order …" tasks) shows its order card with **Task order**.
  - A non-manual order whose task row can't be found is listed at the end of the Shift Checklist, still labelled **Task order**.
  - **Manually ordered** section: only `payload.manual === true` orders; hidden when there are none.
  - **Compliance logs without a task** section: hidden when empty; badges **Manual entry** / **From the app**.
  - The "Done outside the checklist" section is gone.
- Test: `lib/__tests__/order-task-match.test.ts` (7 tests, pass).

### Still open
- A later task order still overwrites a same-category manual order on the same shift and day. Keeping
  both needs a migration (e.g. `is_manual` in the unique key). Not decided by the user.
- Not checked in a browser.

---

## Round 5 — 2026-12-06: keep manual and task orders separate (user said yes)

### Rule
At most **one task order and one manual order** per category, per shift, per day. A task order no
longer replaces a manual order of the same category, and re-confirming the same kind still updates its own row.

### Database — migration 067, in two steps
- `migrations/067_order_report_manual_separate.sql` (**step A**, safe any time): `OrderReport.is_manual`
  is a GENERATED column (`coalesce(payload->>'manual' = 'true', false)`), so no writer has to set it,
  old code included. It also adds the unique index `order_report_unique_kind (business_id, category_id,
  order_date, shift_id, is_manual) NULLS NOT DISTINCT`. The old index stays.
- `migrations/067b_order_report_drop_old_unique.sql` (**step B**, only after deploying this code):
  drops `order_report_unique_scoped`. The previous code upserts on the 4 columns, so if step B runs
  while that code is live, every order confirmation fails (42P10).
- **Status: NOT RUN.** Applying via Supabase MCP was blocked; the user has to run it.

### Code
| File | Change |
|---|---|
| `app/api/order-reports/route.ts` POST | Upsert on `business_id,category_id,order_date,shift_id,is_manual`. On 42P10 / 42703 / PGRST204 (067 not run) or 23505 (step B not run), retries with the old 4-column key, so the old replace behaviour applies until both steps run. |
| `lib/order-guide-engine.ts` `fetchOrderReports` | Selects `manual:payload->manual` and drops manual rows. All callers (clock-out gate, task tick, task re-sync) are about the assigned task, so an earlier manual order never clears a task added later. |
| `app/api/daily-orders/route.ts` GET | The ordering screen loads only the record of the kind being placed: manual screen → manual record, task screen → task record. |
| Unchanged on purpose | Cutoff reminder (any order today counts), category-delete history check, staff order history, `/api/daily-orders/manual` (shows who ordered today, information only). |

### Tests
`lib/__tests__/order-manual-separate.test.ts`: 5 tests (gate ignores manual; 5-column key; fallback
before 067; fallback before step B; real failure surfaces). Full suite: 110 files, 2070 tests pass.

### Not verified
Not run against the database (migration not applied) and not checked in a browser. The existing test
shift's manual order was already replaced before this change and cannot be recovered from OrderReport.
AuditLog has the earlier confirmation payload.

### Migration status (2026-12-06, run by the user in the SQL editor)
- 067 step A: **run**.
- 067b step B: run, then **reverted** by the user recreating `order_report_unique_scoped`, because this
  code is not deployed (uncommitted) and the live code needs that index.
- Now: both indexes exist. The live app works as before. The new code falls back to the old behaviour on
  23505, so a same-category task order still replaces a manual order.
- **To finish:** deploy this code, then run `067b_order_report_drop_old_unique.sql` again.

---

## Round 6 — 2026-12-06: shift details (roster Edit Shift) + why the manual order still disappears

- User retest: the manual order showed under "Manually ordered". After the task order was placed it
  disappeared. **Expected in the current DB state**: the old index `order_report_unique_scoped` is back
  (067b reverted), so the database cannot hold two rows, and the new code falls back (23505) to
  replacing. Fixed only by deploying this code and then re-running 067b.
- Roster Edit Shift (owner + manager): the `ShiftOrdersPanel` rows carry a **Manual order** / **Task order**
  label (task orders first); the folded strip shows "N manual" and "(manual)" after names; the order
  details window shows the label; plain "Order …" tasks get "View submitted order →" (`isOrderTaskItem`).
- 2026-12-06 (later): the user ran 067b again **before deploying** (the user will commit and deploy;
  asked me not to commit). Until the deploy, the live app's order confirmations fail (old 4-column
  upsert, 42P10). Fix: deploy, or recreate `order_report_unique_scoped` until then.

### Flow test (2026-12-06)
`lib/__tests__/order-manual-task-flow.test.ts`, 7 tests, pass. Runs the real POST/GET `/api/order-reports`,
`fetchOrderReports` and `findOrderReportForTask` against an in-memory DB that enforces the OrderReport
unique indexes like Postgres (42P10 when no index matches, 23505 on another index) and computes
`is_manual` from the payload. Scenario: manual fruit-and-veg order → admin adds the task → task order.
- After 067b: both rows are kept with their own items; the task is ticked; the shift view puts the
  task order on the task (also for a plain "Order fruit and veg" task) and the manual order in its own
  list; the gate counts only the task order; re-placing updates rather than adds.
- Control, before 067b (old index present): the task order replaces the manual one, reproducing the
  user's earlier observation, so the test does catch the bug.
- **Not a browser e2e and not against the real DB.** The repo has no Playwright/Cypress, and local dev
  uses the production DB.
Full suite: 111 files, 2077 tests pass.

### Confirmed by the user (2026-12-06)
The user tested manually on the test store: manual and task orders show separately in the attendance
details and the shift details. Still uncommitted; the user commits and deploys. Until the deploy, the
live app's order confirmations fail (067b already run).

### Deployed (2026-12-07)
- Between 067b being run (2026-12-06) and the merge, live order confirmations failed with "Could not save the
  order confirmation" (old 4-column upsert, 42P10). Reported by a Genesis Prime employee.
- Fixed by merging PR #203 (23ddbd4, contains b88451b). Vercel production deploy succeeded 2026-12-07 03:52 UTC.
  Both 067 and 067b are run, so manual and task orders are separate in production.
- Orders that failed in that window were not saved, so staff must place them again.
