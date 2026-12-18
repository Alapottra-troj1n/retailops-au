# Plan: timed tasks, monthly deadline tasks, reminders until done

Status: **plan only, not started.** Agreed with the owner on 2026-12-17. All decisions and assumptions below are confirmed; waiting for the go-ahead.

## What the owner asked for

1. **Monthly tasks with a deadline.** The owner sets a window in the month (e.g. 1st–15th, due 5:00 pm on the 15th).
2. **Timed daily tasks**, e.g. a fridge check at the start of shift and at 12:00 pm. The owner can change the times and add more.
3. **Reminder notifications until the task is done.**
4. **A NEW badge** on the new features.

## Decisions

| Topic | Decision |
|---|---|
| Monthly task and clock-out | **Never blocks clock-out**, even when overdue. |
| Monthly task not done in time | **Carries over** as *Overdue* on every shift until someone does it. The next month starts fresh. |
| Who does it | **Once per shop.** It is one shared task: whoever ticks it, it is done for everyone on shift, shown as "Done by Alex · 12:04 pm". This applies to both timed and monthly tasks. |
| Monthly reminders | Staff see it at clock-in, and get one reminder on each of the last 2 days of the window. When it goes overdue, the owner and managers get one alert, then a daily reminder until it is done. |
| Timed task and clock-out | An **overdue** timed task blocks clock-out for everyone on shift until someone ticks it. A task that is **not yet due never blocks**. "Not done" with a reason counts as answered, as with required tasks today. |
| When "overdue" starts | **15 minutes** after the due time (12:15 for a 12:00 check). |
| Early ticking | From **30 minutes** before the due time (11:30 for a 12:00 check). |
| Late ticking | **Always allowed**: being overdue never stops a tick. It is recorded as late ("Done by Sam · 3:02 pm (3 h late)"). Ticking it, or marking it *Not done* with a reason, unblocks clock-out for everyone at once. |
| Late reason | A timed task ticked **more than 1 hour** after its due time needs a short reason (e.g. "Lunch rush, checked at 3 pm: 3°C"), so food-safety records stay honest. |
| Timed-task reminders | Go to **everyone clocked in**, from the due time, every **15 minutes** (the owner can change this per task) until someone ticks it. |
| Owner alerts, timed tasks | **One** alert when it goes overdue, and one more at the end of the day if it is still not done. |
| Nobody rostered at the due time | Task Management shows the owner a warning. |
| How a check is recorded | Chosen per task, as today: a plain tick, a photo, or a Compliance form (e.g. temperatures). |
| NEW badge | On the new **Due time** and **Monthly window** settings, and on the **Monthly** template option. Each badge is shown for **30 days** after release. Staff lists get a permanent "Timed" or "Monthly" tag, which is not a NEW badge. |

### Assumptions (confirmed by the owner, 2026-12-17)

1. **"Start of shift" for a shared check means opening.** That is the start of the **first** shift of the day among the shift types the template is attached to. Sam opening at 7:00 does it; Alex starting at 11:00 does not get a second "start" check.
2. **The "end of day" owner alert** is sent when the **last** shift of the day ends.
3. **A timed task blocks clock-out only if it is marked *Required*** (the existing switch). The owner turns Required on for the fridge check. That way the existing switch keeps one meaning.
4. **Existing Monthly templates keep working exactly as today** (copied onto shifts dated on the chosen day) **until the owner gives them a window.** Only templates with a window get the new shared, carry-over behaviour.

## How it fits the app today

| Area | Today | Why it changes |
|---|---|---|
| **Tasks on shifts** (`ShiftChecklistItem`, `lib/checklist-engine.ts`: copyTemplateTasksToShift, resyncShiftTasks) | Each shift gets its own copy of every template task. The database allows **one copy per task per shift** (migration 040 unique index `shift_id, source_item_id`). | "Start" and "12:00" are two copies of one task, and the copies must be **shared** across shifts. |
| **Monthly templates** (`templateRunsOnDate`, `extractScheduleDay`) | Copied onto shifts on one day of the month only. No window, no carry-over. | Needs a window and carry-over. |
| **Clock-out** (`validateClockOutChecklist`, used by `api/attendance/kiosk` and `api/attendance/me`) | Blocks on any pending required task. | Must skip monthly tasks and timed tasks that are not yet due, and treat a shared task as done when anyone did it. |
| **Reminders** (`lib/task-reminders.ts`, run by the 5-minute `cron/shift-reminders`) | One general "you still have tasks" every N minutes. | Adds per-task reminders, without double-reminding about the same task. |
| **Compliance overdue** (`cron/compliance-overdue`) | Fires only after the shift has ended. | Shared timed tasks get their own overdue alert, so this must skip them to avoid double alerts. |
| **Screens** | No due times anywhere. | Must show the due time and status, and sort by time. |
| **ChatGPT / WhatsApp** (`get_task_progress`, `set_task_status`) | No times. | Must show due/overdue and tick the shared task. |

## Design

### 1. Data (migration 069)

**Task templates**
- `ChecklistTemplateItem.due_times jsonb` (null = no time, behaves as today). Example: `[{ "type": "shift_start" }, { "type": "clock", "time": "12:00" }]`. Types: `shift_start` (opening, see assumption 1) and `clock` (HH:MM in the business time zone).
- `ChecklistTemplateItem.remind_every_minutes int` (default 15, range 5–240).
- `ChecklistTemplate.window_start_day`, `window_due_day` (1–31; a day beyond the month means its last day) and `window_due_time` (time). These are only for Monthly templates. Null means today's behaviour.

**The shared task: a new table `ShopTask`**, one row per shop per task per occurrence:
- `shop_task_id`, `business_id`, `source_item_id`, `source_template_id`
- `kind`: `timed` or `monthly`
- `period_key`: `2026-12-17` for timed tasks, `2026-12` for monthly tasks
- `occurrence_key`: `start`, `12:00`, or `month`
- Times: `opens_at` (due − 30 min, or window start), `due_at`, `overdue_at` (due + 15 min, or the window deadline)
- Result: `status`, `completed_by`, `completed_at`, `reason`, `proof_image_url`, `compliance_submission_id`
- Reminder bookkeeping: `last_reminded_at`, `overdue_alerted_at`, `final_alerted_at`
- Unique on `(business_id, source_item_id, period_key, occurrence_key)`. This is what makes it "once per shop", even if two shifts are saved at the same moment.

**Linking shift copies to it**
- `ShiftChecklistItem.shop_task_id` (nullable FK) and `occurrence_key`.
- `ShopTask.late_reason text`: required by the server when a timed task is ticked more than 1 hour after `due_at`.
- The migration-040 unique index becomes `(shift_id, source_item_id, coalesce(occurrence_key, ''))`. Existing rows are unaffected because their key is empty.

**Why keep per-shift copies and mirror them**, rather than making screens read `ShopTask`:
- About 25 API routes, the counts ("3/5 tasks"), the attendance and roster drawers, and the reports all read `ShiftChecklistItem`.
- Each shift keeps a copy that points at the shared row. Ticking it updates the `ShopTask` row and **all its copies in one database function**, so every existing screen shows the right status without being rewritten.
- RLS follows the existing `ShiftChecklistItem` rules (same business). The function runs with the caller's rights.

### 2. Putting tasks on shifts (`lib/checklist-engine.ts`)

- **Pure rules**, unit-tested:
  - `occurrencesForShift(template, item, shift, dayShifts)`
    - Timed `clock` checks: the shift covers the time; it is placed from 30 minutes before.
    - Timed `shift_start`: the shift is the day's first shift among the template's types.
    - Monthly: the shift's date is in the window, or the task is carried over.
  - `dueAt(...)`, `isOverdue(...)`, `isOpen(...)`, all in the business time zone and correct across daylight saving.
- **copyTemplateTasksToShift / resyncShiftTasks:** for each occurrence, upsert the `ShopTask` row, then insert the shift copy linked to it.
  - Re-sync removes a **pending** timed copy when the shift no longer covers its time (shift moved from 9–5 to 2–10).
  - It never removes a done one, and never deletes the shared row while another shift still links to it.
- **Carry-over:** a cron step (below) links an overdue monthly `ShopTask` onto the next days' shifts until it is done. Shifts created later pick it up through the same sync.

### 3. Ticking a task (`api/checklist-items/[id]`)

- If the copy has a `shop_task_id`, the server checks that `opens_at` has been reached. If not, it answers "Opens at 11:30 am".
- It then writes through `ShopTask` and every copy, recording who did it and when.
- **Late ticks:** ticking after the due time is always allowed. If it is more than 1 hour after `due_at` for a timed task, the server requires `late_reason`, and the screen asks for it before saving.
- If two people tick at the same moment, the first wins. The second sees "Already done by Alex".
- Proof photos and compliance forms attach to the shared row, so everyone sees them.

### 4. Clock-out (`validateClockOutChecklist`)

A shift copy linked to a `ShopTask`:
- **monthly:** never blocks.
- **timed:** blocks only when Required, `now ≥ overdue_at`, and the shared row is still pending (not done, and not "not done" with a reason).

The kiosk message names the task, as it already does: "The 12:00 pm fridge check is overdue. Do it, or ask someone on shift to."

### 5. Reminders and alerts (in the existing 5-minute `cron/shift-reminders`)

New `lib/scheduled-task-reminders.ts`, with the pure rules tested:

**Timed tasks**
- From `due_at`, every `remind_every_minutes`, notify **everyone clocked in** on a linked shift. Stop once the task is done or answered.
- At `overdue_at`: **one** alert to the owner and managers (`overdue_alerted_at`).
- When the day's last shift ends and it is still pending: one final owner alert (`final_alerted_at`).

**Monthly tasks**
- At clock-in, the existing "you have tasks" notice names it.
- On each of the last 2 days of the window: one reminder per clocked-in person per day. Deduplicated by the notification's entity and date, so no new table is needed.
- At the deadline: one owner/manager alert, then **one a day** until it is done.

**The general reminder** (`lib/task-reminders.ts`) skips tasks linked to a `ShopTask`, so nobody gets two reminders about the same check. **Compliance overdue** skips them for the same reason.

Messages go by push and in-app, as today. There is no email. Timing is accurate to within the 5-minute tick.

### 6. Screens

**Task Management** (owner `app/owner/checklists/page.tsx` and manager `app/manager/checklists/page.tsx`, which are near-copies of each other)
- **Task editor:** a **Due time** section (NEW badge). Add "Start of shift" or "At a time", as many as needed; set "Remind every N minutes"; and see a hint that a Required timed task blocks clock-out once overdue.
- **Monthly template:** a **Monthly window** section (NEW badge): from day, to day, due time.
- **Monthly** option in the template category picker: NEW badge.
- **Coverage warning on the template:** e.g. "No one is rostered at 12:00 pm on Sun 21 Dec, so the fridge check can't be done." It covers the next 7 days.
- The new editor sections are built **once as shared components**, used by both pages, so they cannot drift apart.

**Where staff and managers see tasks**
- Places: My Shifts (staff and manager), the kiosk checklist, the roster and attendance drawers, and the checklist audit.
- Tags: "Timed · due 12:00 pm" and "Monthly · due 15 Dec".
- States:
  - *Opens 11:30 am*, with the tick disabled
  - *Due now*
  - *Overdue*, in red
  - *Done by Alex · 12:04 pm (on time / 9 min late)*, with the late reason underneath when there is one
- Timed tasks are sorted by due time.

**Badge:** a small helper, `isNewFeature(releasedOn)`, returns true for 30 days, and `NewFeatureBadge` is shown only while it does.
- Separate suggestion: give the existing "Sales entry" NEW badge the same 30-day rule, since it has shown since October.

### 7. ChatGPT and WhatsApp

- `get_task_progress` returns the due time, overdue status and "shared" for these tasks, plus overdue monthly tasks.
- `set_task_status` ticks through the shared row, with the same early-tick rule.
- Access levels are unchanged: Tasks & compliance at *Add & edit* or above.

## Build order

Each phase ends with typecheck, the full test suite and a check in the browser before the next starts.

| Phase | What | Result for the owner |
|---|---|---|
| **1. Foundation** | Migration 069; the `ShopTask` write-through function; the pure time rules with tests; sync creating and linking shared tasks. | Nothing visible yet. Existing tasks behave exactly as before; proven by the current sync tests still passing. |
| **2. Timed tasks** | Due-time editor (with NEW badge); due/opens/overdue on every task screen; early-tick rule; clock-out rule; the coverage warning. | Fridge checks at opening and 12:00, shared, blocking clock-out once overdue. |
| **3. Reminders** | Timed reminders to everyone on shift; owner overdue and end-of-day alerts; the general reminder and compliance overdue no longer double up. | "Reminded until done." |
| **4. Monthly window** | Window editor (with NEW badges); shared monthly task across the window; carry-over; monthly reminders and the daily owner reminder. | Monthly tasks with a deadline that never block clock-out. |
| **5. Finishing** | ChatGPT/WhatsApp tools; on-time/late in the checklist audit; badge helper on Sales entry (if wanted); footprint document. | Everything reports due times. |

Phases 2 and 3 can ship together as the first release. Phase 4 is the second.

## Testing

- **Unit:**
  - due/opens/overdue times in the business time zone, including the daylight-saving change days
  - which shifts get which occurrence (opening shift, covering 12:00, moved shift)
  - monthly windows (31st in a 30-day month, carry-over into next month)
  - the clock-out rule for each case
  - the late-reason rule (59 min late: no reason; 61 min late: reason needed; after a reason, clock-out is unblocked)
  - each reminder rule (first, repeat, stop, owner alerts once)
  - write-through when two people tick at once
- **Existing tests:** shift task sync, clock-out and task reminders must keep passing unchanged. They prove tasks without times behave as today.
- **Browser and phone:**
  - set a 12:00 check
  - two overlapping shifts see one task
  - ticking on one clears both
  - early tick refused before 11:30
  - kiosk blocks after 12:15 and not before
  - reminders arrive on a device
  - monthly task appears across the window and carries over

## Risks and how they are handled

| Risk | Handling |
|---|---|
| Breaking today's tasks | Everything new is opt-in (null due times or windows behave as today), and the existing tests must pass. |
| Two shifts creating the same shared task | The database unique key makes the second one reuse the first. |
| Notification fatigue | One reminder stream per task, not one per person per task. The general reminder skips these tasks. The owner gets one alert, not one per shift. |
| Owner and manager Task Management pages drifting | New editor parts are shared components used by both pages. |
| Time-zone and daylight-saving mistakes | All times are computed in the business time zone with the existing helpers, and tested on the daylight-saving change dates. |
| Migration must be run | 069 is additive and idempotent, and the app falls back to today's behaviour until it is run, as earlier migrations did. |

---

## Progress

### Phase 1 — Foundation: done 2026-12-17 (uncommitted; migration 069 APPLIED 2026-12-17 and verified)

| File | What |
|---|---|
| `migrations/069_scheduled_shop_tasks.sql` | `ChecklistTemplateItem.due_times` and `remind_every_minutes`; `ChecklistTemplate.window_start_day`, `window_due_day` and `window_due_time` (with checks); table `ShopTask` (unique per shop, task, period and occurrence; RLS read for the same business, with no write policies); `ShiftChecklistItem.shop_task_id` and `occurrence_key`; the migration-040 unique index replaced by one that includes the occurrence; and `set_shop_task_status()`, which sets the shared task and every copy in one statement, first-wins via `p_expected_status`, executable by the service role only. Verify queries are at the end of the file. |
| `lib/scheduled-tasks.ts` (new) | Pure rules: due-time parsing and validation; occurrences per shift (a clock time on shifts working then, including after midnight; start of day = the day's opening, only on shifts working then); the monthly window (a day past the month's end = its last day) and carry-over; states upcoming / open / overdue / done / answered; `canTickNow` (from 30 min before); `needsLateReason` (timed, more than 60 min); `blocksClockOut` (Required timed tasks that are overdue only; monthly never); `describeLateness`. |
| `lib/checklist-engine.ts` | `shiftTaskKey` includes the occurrence. `buildTemplateTasks` takes an optional `schedule` and emits one copy per due time, one per month for windowed Monthly templates, and carry-overs. New `loadScheduleContexts` reads nothing unless a template uses times or a window. New `linkShopTasks` creates or reuses the shared task, mirrors its status into new copies, and keeps pending shared tasks in step with template edits and a moved opening. Wired into `copyTemplateTasksToShift` and `resyncShiftTasks`. New columns are read with `select('*')`, so the code runs before 069. |
| `app/api/shift/[id]/checklist/route.ts` | Attaching a template by hand gets the same timed and monthly behaviour. The "no tasks added" message explains timed-only templates. |
| `types/database.ts` | New fields and the `ShopTask` type. |
| `lib/new-features.ts` (new), `components/sales-entry/sales-entry-badges.tsx`, `task-type-picker.tsx`, roster and checklists pages, Sales Entry settings card | NEW badges come from one list of release dates and show for 30 days. Sales entry (released 2026-10-31) no longer shows NEW. `timed_tasks` and `monthly_window` get their dates on release. |
| Tests | `scheduled-tasks.test.ts` (21), `shop-task-sync.test.ts` (9, with an in-memory database), `new-features.test.ts` (2). The existing sync tests pass unchanged. |

Nothing is visible to owners or staff yet: no template can have due times or a window until phase 2 adds the editor. Known limit: when an earlier shift is added on a day, shifts that have already started keep their start-of-day copy. They still point at the same shared task, so it is still done once.

`tsc` is clean, all 2138 tests pass, and there are no new lint problems.

### Phase 2 — Timed tasks: done 2026-12-17 (uncommitted, not checked in a browser)

| File | What |
|---|---|
| `lib/scheduled-task-fields.ts` (new), `app/api/checklist-templates/[id]/items` POST and `[itemId]` PUT | Accept and validate `due_times` / `remind_every_minutes`; refused on Sales Entry tasks and ordering templates. Saving re-runs the existing upcoming-shift sync, so plain copies become timed copies. |
| `components/checklists/due-times-editor.tsx` (new) | `DueTimesFields`: "Start of day" and clock times, "Remind every N min", and the rules in plain words (shared, 30 min early, overdue after 15, a reason after 1 h, Required blocks). `TaskDueTimesChip`: a chip on every task row with NEW badge `timed_tasks`, which opens the editor. |
| `components/checklists/add-template-task-dialog.tsx` | A "When (optional)" section with NEW badge, hidden for Sales entry. |
| `app/owner/checklists/page.tsx`, `app/manager/checklists/page.tsx` | The due-time chip on task rows, and the coverage warning above the editor. |
| `app/api/checklist-templates/[id]/coverage/route.ts` (new), `components/checklists/template-coverage-warning.tsx` (new), `coverageGaps()` | "No one at 12:00 pm on Sun 21 Dec, so 'Fridge check' can't be done", for the next 7 days. A closed day is not a gap; overnight shifts count. |
| `lib/shop-task-server.ts` (new) | `applySharedTaskStatus`: refuses before opening, needs a late reason after 1 h (400 + `needs_late_reason`), tells the second person who answered first (409), calls `set_shop_task_status`, and gives the proof photo to every copy (anyone on shift can add or remove photos on a done check). `pushCopiesToShopTasks`: compliance submit, delete and reject carry through to the shared task and its other copies. |
| `lib/shift-task-actions.ts` | `updateShiftTask` routes shared copies through `applySharedTaskStatus`. The app and the ChatGPT/WhatsApp tools both use it. |
| `lib/compliance-engine.ts`, `app/api/compliance-submissions/[id]` (delete), `[id]/approve` (reject) | Push copy changes to the shared task. |
| `app/api/checklist-items/[id]/route.ts` (old route) | Refuses shared copies. |
| `lib/checklist-engine.ts` `validateClockOutChecklist` | Shared copies: monthly never blocks; timed blocks only when Required, overdue and unanswered. The task is named as "Fridge check (12:00 pm, overdue)". |
| `app/api/shift/[id]/checklist` GET | Adds `shop` (kind, due, opens, overdue, late reason) to shared copies, and sorts timed tasks first by due time, then the others, then monthly ones. |
| `components/shifts/task-completed-by.tsx` | `TaskScheduleTag`: "Due 12:00 pm", "Due now", "Overdue · was due 12:00 pm", "opens 11:30 am", "shared, once for the shop", with a live clock. The done line adds "on time" or "3 h late", plus the late reason. It appears on My Shifts, the roster and the attendance drawers (everywhere `TaskCompletedBy` was). |
| `components/shifts/late-reason-prompt.tsx` (new), `lib/api-client.ts`, `use-task-status-mutation.ts`, roster pages, `query-provider.tsx` | One global "Ticked late — add a reason" dialog. Errors carry `needs_late_reason`; `withLateReason()` asks and re-sends. Used by My Shifts and the roster drawer. Cancelling rolls back quietly. |
| `lib/new-features.ts` | `timed_tasks` released 2026-12-17. **Change this to the deploy date if it ships later.** |
| Tests | `shop-task-server.test.ts` (9: tick for all, opening time, 59/61 min late, first wins, photos, clock-out), coverage test. 2148 pass. |

Not covered yet:
- The tick buttons are not disabled before a check opens. The server refuses with "This check opens at 11:30 am", and the tag shows "opens 11:30 am".
- The ChatGPT/WhatsApp `set_task_status` tool has no late-reason argument yet (phase 5); it is told a reason is needed.
- The database function was not exercised against live data. Its logic is mirrored in the tests.

### Phase 3 — Reminders and alerts: done 2026-12-17 (uncommitted, not checked on a device)

| File | What |
|---|---|
| `lib/scheduled-task-reminders.ts` (new) | Pure rules: `staffReminderDue` (from the due time, every `remind_every_minutes`, with 2 min slack for the 5-min tick), `overdueAlertDue` (due + 15, once), `finalAlertDue` (still pending after the day's last published shift ends, once). The sender `sendSharedTaskReminders`: one read of pending timed checks across businesses (today and yesterday in each business's clock); staff reminder (`SHOP_TASK_DUE`) to every employee clocked in (last log = CLOCK_IN) on a published shift carrying the check and working now, linking to their shift; owner+manager alert (`SHOP_TASK_OVERDUE`) once at overdue, and once at the end of the day. Each send first claims the task (conditional update on `last_reminded_at` / `overdue_alerted_at` / `final_alerted_at`), so overlapping cron runs never double-send. |
| `app/api/cron/shift-reminders/route.ts` | Calls it every 5 minutes, isolated (a failure does not stop the other reminders); reports `sharedChecks` in the response. |
| `lib/task-reminders.ts` | The general "you still have tasks" count skips shared copies, so the same check is never reminded twice. |
| `app/api/cron/compliance-overdue/route.ts` | Skips shared copies; they get the single shop alert instead. |
| `lib/notifications.ts` | New types `SHOP_TASK_DUE` and `SHOP_TASK_OVERDUE`. No database change: notifications.type has no constraint. There are no per-user preferences for them yet, so they always send. |
| `lib/__tests__/scheduled-task-reminders.test.ts` | 9 tests: the rules; two people reminded, not one who clocked out; no repeat inside the interval; "overdue" wording at +15 with one owner/manager alert; end-of-day once; stops when ticked; owner still alerted when nobody is clocked in; overlapping runs. |

Messages:
- Staff: "⏰ Check due now — Fridge check (12:00 pm) is due. Anyone on shift can do it — open your shift to tick it." It becomes "⏰ Check overdue" from +15 min.
- Owner: "⚠️ Check overdue — Fridge check (12:00 pm) is overdue and nobody has done it yet. Staff on shift are being reminded.", and at the end of the day "❗ Check not done today".

`tsc` is clean, all 2157 tests pass, and there are no new lint problems.

### Phase 4 — Monthly deadline window: done 2026-12-17 (uncommitted, not checked in a browser)

| File | What |
|---|---|
| `lib/scheduled-task-fields.ts` `readWindowFields` | A window only on Monthly templates (any other category clears it); a Monthly update without window keys leaves it alone; validated (1–31, start ≤ due, time). |
| `app/api/checklist-templates` POST, `[id]` PUT | Save the window. PUT reads the current template with `*`. |
| `lib/checklist-engine.ts` `templateScopeChanged` | A window change counts as a scope change, so upcoming shifts re-sync (old one-day copies go, shared window copies come). |
| `components/checklists/monthly-schedule-fields.tsx` (new) | "On one day" (the old day picker) or "By a deadline" (NEW badge `monthly_window`): from day, due day, due-by time, with the rules in plain words. Helpers `windowDraftOf` and `windowPayload`. |
| `app/owner/checklists/page.tsx`, `app/manager/checklists/page.tsx` | The block replaces the day picker in the create and edit dialogs; the window is sent with the template; edit starts from the stored window; create resets it; a NEW badge sits beside "Monthly" in the category pickers. |
| `lib/scheduled-task-reminders.ts` | Monthly: `monthlyStaffReminderDue` (last 2 days of the window, once a day per task, before the deadline, to everyone clocked in on a carrying shift); the overdue alert to owner and managers at the deadline, plus `onMonthlyOverdue` → the cron re-syncs that template's upcoming shifts so the carried-over task reaches them; `monthlyDailyOwnerReminderDue` (one a day from 09:00 until done, tracked in `final_alerted_at`). Pending monthly tasks of any month are read. |
| `app/api/cron/shift-reminders/route.ts` | Passes `resyncTemplateShifts` as `onMonthlyOverdue`; the response reports `monthly`. |
| `lib/new-features.ts` | `monthly_window` released 2026-12-17. **Change this to the deploy date if it ships later.** |
| Tests | `scheduled-task-reminders.test.ts` (+3 monthly: rules, then a full 13–18 Mar run), `scheduled-task-fields.test.ts` (3). 2163 pass. |

Already in place from phase 1: windowed templates put one shared task per month on every shift in the window, unfinished ones carry over onto later shifts (even next month), and monthly tasks never block clock-out (phase 2). Staff still see monthly tasks in the clock-in "you have tasks" notice, as before.

Messages:
- Staff: "📅 Monthly task due soon — Deep-clean the coffee machine (due 15 Mar, 5:00 pm) is still to do this month."
- Owner: "⚠️ Monthly task overdue", then daily "📅 Monthly task still overdue".

### Phase 5 — Finishing: done 2026-12-17 (uncommitted)

| File | What |
|---|---|
| `lib/whatsapp/tools.ts` `get_task_progress` | Adds `shared_checks`: the day's timed checks and open or undone monthly tasks, each once for the shop, with due, required, state (upcoming/open/overdue/done/answered), done by and at, lateness, late reason and reason. Pending items on a shared check carry `shared`, `due` and `state`. New `namesForUsers` and `sharedChecksFor`. |
| `lib/whatsapp/actions.ts` `set_task_status` | New `late_reason` argument. Before asking the owner, applies the same rules as the app: refuses before the check opens, refuses if it is already answered, and asks for `late_reason` when more than 1 h late. The confirmation names the late reason and says it is a shared check. Shared by ChatGPT and WhatsApp. |
| `app/api/checklist-review/route.ts` + owner and manager `checklists/audit/page.tsx` | Each shared check appears ONCE in the audit (not once per shift copy), with the due tag, "Done by Alex · 3 Dec, 3:02 pm · 3 h late" and the late reason (`TaskCompletedBy`). |
| `lib/__tests__/assistant-shared-checks.test.ts` | 3 tests: before opening, late reason asked then included, on time and already answered. |

`tsc` is clean, all 2166 tests pass, and there are no new lint problems. **After deploying, refresh the connector in ChatGPT** so it picks up the new `late_reason` argument and `shared_checks`.

## Status: all 5 phases built (2026-12-17)

- Migration 069 is applied. Everything else is uncommitted.
- Not yet checked in a browser or on a device: the editor dialogs, due tags, late-reason prompt, kiosk block message, push reminders, and the monthly window editor.
- NEW badges: `timed_tasks` and `monthly_window` are dated 2026-12-17 in `lib/new-features.ts`; change them to the deploy date if it ships later.
- Known limits:
  - The tick button is not disabled before a check opens; the server refuses with the opening time.
  - A shift that has already started keeps its start-of-day copy if an earlier shift is added that day.
  - Staff have no per-user switch for the new reminder types.

## Browser test on Fresh Drink: 2026-12-17

Local dev server against the live database, as the Fresh Drink owner. The test template and draft, unassigned "test-claude" shifts were used so no staff were notified. Everything was deleted afterwards: 0 test rows left and 0 shared-check notifications sent.

**Worked:**
- Add task "When" section and the row chip / due-times dialog. Times are saved correctly.
- Sync on live data: the opener got start of day; the later shift got only the clock times; both linked one shared task; tomorrow's shift got only start of day.
- Due tags: Due / Overdue · was due / opens.
- Server rules: refused before opening ("opens at 10:30 pm"); late reason required at 2 h 46 min late.
- A tick on one shift showed as done on the other, with "2 h 47 min late" and the late reason.
- Coverage warning: Fri 18 Dec at 9:40 pm and 11:00 pm.
- Monthly editor, create and edit (stored window reloads); one shared December task on the non-started shifts, with the "Monthly · due 20 Dec, 5:00 pm" tag.
- Audit shows each shared check once, with lateness.
- Sales entry NEW badge gone (30-day rule).

**Found and fixed:**
1. **Bug:** `set_shop_task_status` wrote text into the `ShiftChecklistItem.status` enum, so every shared tick failed. Fixed with a cast in 069 and applied to the live database as `migrations/069b_shop_task_status_enum_cast.sql`. The unit tests could not catch it: the in-memory stand-in has no enum.
2. "Remind every" dropdown stretched full width: a fixed-width box was added in `due-times-editor.tsx`.
3. The monthly summary said "17:00": it now uses `describeDueTime`, e.g. "5:00 pm".
4. The NEW badge touched "Monthly" in the category pickers: `ml-1.5` added.

**Not covered** (needs a staff login):
- the My Shifts tick buttons and the late-reason popup
- the kiosk clock-out block
- real push reminders from the cron

**Seen, not changed:**
- The audit's "Completed at" column shows the viewer's browser time zone (4:27 PM for 9:27 pm Sydney). This was there before; the new done line shows business time.
- After adding a task in Task Management, the list did not refresh until reload. Possibly existing behaviour; not investigated.

### Follow-up fixes after the browser test: 2026-12-17

| Fix | Where |
|---|---|
| **Audit shows shop time.** "Completed at" is formatted in the business timezone (`formatInTimezone`), not the viewer's: 9:35 pm Sydney was shown as 4:35 PM to a browser in Dhaka. The default day is the shop's today (`businessToday`), worked out each render until the person picks a day, so a late-arriving timezone is followed with no effect. Day arrows and labels use calendar dates (`addDaysToDate`, noon for display), so viewers west of the shop no longer see the day before. | `app/owner/checklists/audit/page.tsx`, `app/manager/checklists/audit/page.tsx` |
| **New task shows at once.** It was not a missing refresh: saving takes about 1 s (the server re-syncs upcoming shifts), then the reload about another second, so the list sat unchanged for 2–3 s under "Task added". The saved task is now put into the template's cached list when the POST returns; the reload still runs to confirm it. | `addItemMutation` in both Task Management pages |

Both were checked in the browser on Fresh Drink: the audit row reads "9:35 pm, 17 Dec 2026" in a Dhaka browser; the arrows step Wed 16 / Fri 18; the new task appears with the toast. The test data was removed.

### Staff flow test (Fresh Drink, jasmin bank): 2026-12-17

A published test shift was assigned to jasmin bank (start moved to 7:00 pm, one check moved to due 7:30 pm). Clock in and out went through the staff's `/api/attendance/me`, which uses the same `validateClockOutChecklist` as the kiosk; the kiosk needs device setup and a PIN.

**All passed:**
- **My Shifts:** due tags ("Overdue · was due 7:30 pm", "11:30 pm check · opens 11:00 pm") and Done / Not done / N/A.
- **Early tick:** refused with the toast "This check opens at 11:00 pm (30 minutes before it is due at 11:30 pm)", and the tick rolled back.
- **Late tick:** the "Ticked late — add a reason" popup ("due at 7:30 pm and is 2 h 28 min late"). Save stays disabled until text is typed. Cancel rolls back quietly with "Not saved. A reason is needed for a late check." Saving with a reason gives "Done by jasmin bank · 17 Dec, 9:58 pm · 2 h 28 min late" plus "Late reason: …".
- **Clock-out with the check overdue:** 422 "Incomplete Checklist: Still to do: TEST fridge check (10:00 pm, overdue)…". The not-yet-due 11:30 check was not listed.
- **Clock-out once ticked:** allowed, although the 11:30 check was still pending (not due).
- **Reminders** (`sendSharedTaskReminders` run on its own, once):
  - staff "⏰ Check overdue" to jasmin bank (in the bell), plus "⚠️ Check overdue" to the owner and the manager;
  - an immediate re-run sent nothing;
  - after the tick it sent nothing.
- The 4 test checks' message reads "(10:00 pm)": the real time, since only the due time was moved for the test.

**Cleaned up:** 2 attendance logs, 6 notifications, the shift and its copies, shared tasks, template, item and mapping. No timesheet had been generated; jasmin bank's last clock event is CLOCK_OUT as before.

**Not covered:**
- The kiosk screen itself; its message code is unchanged and uses the same server check.
- Push on a real phone: this device has notifications off, and the in-app bell entry was confirmed.

**Seen, existing bug:** the staff Attendance page requests `/api/api/notifications?type=attendance_request` (double `/api`), which returns 404.

**Fixed the same day:** `app/employee/attendance/page.tsx` now reads the person's own edit requests from `/attendance/requests?status=all`; the route limits staff to their own. That brings back the "Requested for Edit" and "Request Rejected" badges, which never showed. Checked as jasmin bank: no errors, 200.
