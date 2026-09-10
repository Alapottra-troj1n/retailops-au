# Remediation Plan — Live Modules

Scope: the six modules currently used by real users — **Roster, Checklist, Compliance, Order Guide, Attendance, Employee**.
Payroll / Timesheets / Leave / Analytics / Xero / Billing are out of scope except where noted in Phase 6.

Each task carries: **What → Where → Why → Verify**. Do not batch tasks across phases; each phase ends in a
deployable, verifiable state.

> **See also `AUDIT_FINDINGS.md`** — open, untriaged findings from the 2026-09-09 codebase analysis.
> That file is *not* scoped to the six live modules (it includes Payroll, Billing, Xero and cron), and
> nothing in it has been fixed. This file remains the record of completed work.

---

## ✅ Batch 17 — Phase 9: finish the timesheet MODULE (NOT COMMITTED)

`pnpm test` → **313 tests, 15 files, all passing** (294 → 313). Typecheck clean.
No migration — every column needed already existed.

Batches 14–16 fixed the timesheet **engine**. This one fixes the module around it: who may change
what, and whether the record a person reads is complete. Reviewed purely as a *timesheet* — a
record of hours — with pay set aside.

### 🚨 9.1 — the edit route wrote whatever the client sent

`app/api/timesheets/[id]/route.ts` did `const updates = { ...body }`. Every field in the request
body was written, so an owner or manager could set:

| Field | Effect |
|---|---|
| `employee_id` | **Reassign someone's hours to a different person** |
| `business_id` | **Move the record to another tenant** |
| `approved_by` / `approved_at` | Forge who signed it off |
| `gross_pay` / `hourly_rate` | Rewrite pay directly, bypassing the engine |

The `.update()` was also filtered on `timesheet_id` alone — ownership was checked on the preceding
fetch, making it check-then-act.

Now an **allowlist**: `actual_start`, `actual_end`, `actual_hours`, `break_hours`,
`overtime_hours`, `status`, `notes`. Everything else is dropped. `business_id` is on the write
itself. Correcting a mis-clock is why the route exists; changing whose hours they are is not.

### 🚨 9.2 — approval did not lock anything

The route carried `// TODO: If attached to an approved Payroll, prevent edits (Locked state)` and
never implemented it, so an approved timesheet could be edited freely afterwards.

Phase 7 stopped **regeneration** overwriting an approved timesheet, which left the front door
locked and the side door open.

- Editing an approved timesheet → **409**
- Returning it to `pending` → **owner only**, and clears `approved_by` / `approved_at` rather than
  leaving a stale approver on an editable record
- Editing then works normally

### 9.3 — an approved leave day was a blank row

`onLeave` was computed purely to stop the day being skipped, then ignored — `processDay` returned
`null`. Anyone on approved leave had **nothing at all** on the one record they check to see the
week is accounted for.

Leave days now emit a row: `flags: 'On Leave'`, notes naming the leave type.

> **Zero hours and zero pay, deliberately.** Leave is paid by the payroll engine from
> `LeaveRequest`, never from a timesheet. Giving this row hours would pay the same leave twice.
> Pinned by test, along with the rule that a day actually worked overrides the leave row.

### 9.4 — the list silently truncated

`app/api/timesheets/route.ts` was unpaginated. The 90-day default across 14 staff is ~1,260 rows
against PostgREST's 1000-row cap, so the oldest records vanished while the list looked complete.
Now uses `fetchAllRows` from `lib/supabase-paginate.ts`, and a read failure surfaces instead of
returning an empty list.

### 9.5 — "Overtime" renamed to "Over Rostered Hours"

`overtime_hours` is `actual − rostered` — variance from what the manager planned, **not** hours
beyond an ordinary-hours threshold, and it is paid at ordinary rates. Calling it overtime invites
reading it as an award entitlement it is not. Column name unchanged; only the flag wording.

### 📌 Tests were verified against the pre-fix code

The route tests were written *after* the fix, inverting this codebase's test-first rule, so they
were run against `HEAD`'s version of both routes to confirm they were not vacuously passing:
**11 of 16 failed**. Every defect above is therefore real and reproduced, not inferred.

That check exists because Batch 6's timezone tests passed against broken code — their fixtures
used a trailing `Z` that production never writes.

---

## ✅ Batch 16 — Close-out: live schema check, migrations 007 + 008 (RUN)

`pnpm test` → **294 tests, 14 files, all passing** (285 → 294). Typecheck clean.
Production build not verified here — `next build` fails fetching Inter from Google Fonts with no
network. **Re-run before deploying.**

The Supabase MCP server was reconnected, project-scoped to `hihvehilmlloienmnxqh`, and the live
schema checked. Two defects surfaced that **could not be found by reading the application code**,
because they exist only in the database.

### 🚨 16.1 — payroll could only ever run ONCE per employee

```
payrollline_employee_id_key  UNIQUE (employee_id)
```

On `employee_id` **alone**, not `(payroll_id, employee_id)`. An employee could appear in exactly
one payroll line for all time; the second pay run for the same person failed with a unique
violation.

**It had already fired.** Production held a payroll for **10–23 June 2026**, `status: 'paid'`,
`total_gross: 0`, with **zero lines** — a pay run marked paid containing nobody, unnoticed for two
months. That is the orphan-payroll failure 8B.5 fixed in code, with its cause in the schema.

**Migration 007 applied**, verified: old constraint gone, `payrollline_payroll_employee_unique`
present. `PayrollLine` held 0 rows, so nothing to back-fill.

### 16.2 — leave payment is now idempotent

**Migration 008 applied.** `LeaveRequest.paid_in_payroll_id`, `ON DELETE SET NULL`, indexed.

The engine filters `.is('paid_in_payroll_id', null)` and stamps settled requests **after** the
lines commit. Deleting a payroll now *releases* its leave for repayment rather than leaving it
payable twice — correct in both directions. Four tests, including one pinning the ordering:
stamping before the lines land would strand leave against a payroll that then rolled back.

> **📌 `Payroll.payroll_id` is `character varying`, not uuid.** The first draft of 008 used uuid
> and was rejected with `42804: incompatible types`. It failed atomically — no column, no index —
> so the file was corrected in place; the "never edit a migration once it may have been run" rule
> from 004 applies to migrations that **ran**, and this one did not.
>
> Several id columns here are varchar despite `types/database.ts` declaring `string`:
> `employee_id` throughout, `payroll_id`. **Check the live type before writing any foreign key.**

### 16.3 — a missing pay rate is flagged, not silently paid as $0

`resolveRateForDate` flagged `Rate Outside Effective Range` when rate history existed but did not
cover the date, and said **nothing** when there was no rate at all — the timesheet simply read
$0.00, indistinguishable from a genuinely unpaid day. My gap from Phase 7.

Not hypothetical. Measured in production:

| | |
|---|---|
| Active employees | **14** |
| With a pay rate on file | **2** |
| Timesheets with `hourly_rate = 0` | **50 of 55** |

`ResolvedRate` gained a third state, `missing`. Both engines surface it — the timesheet flags
`No Pay Rate Set`, the payroll breakdown carries `rate_missing`. Kept distinct from
`Rate Outside Effective Range`: one means "set this person's pay", the other "extend the effective
range".

### 📌 Live data confirming Phase 7 and 8

| Flag | Count of 55 |
|---|---|
| `Absent` | **29** |
| `Early Clock-in` | **17** |
| `Forgot Clock-out` | **0** |

17 `Early Clock-in` out of 26 non-absent timesheets — the roster-timezone bug in the data. And
**zero** `Forgot Clock-out` across 55 records is the strongest confirmation of 7.2: that branch was
unreachable, so those shifts were filed as `Absent` instead. Much of the 29 is that bug, not
absence.

---

## ✅ Batch 15 — Phase 8: Timesheet pricing + Payroll engine (NOT COMMITTED)

`pnpm test` → **279 tests, 14 files, all passing** (266 → 279). Typecheck clean.

**Held uncommitted at the user's request** — Phases 7 and 8 will be committed and pushed
together once all fixes are done.

New shared modules, so the two engines cannot drift apart on the things that decide pay:

| Module | Why shared |
|---|---|
| `lib/supabase-paginate.ts` | The 1000-row cap bites in both engines, and truncation is an underpayment in both |
| `lib/rate-history.ts` | Two copies of pay-rate resolution drift, and the drift shows up as a wrong payslip |

### Part A — the timesheet engine priced a day as one block

`actualHours * rate * multiplier`, with the multiplier taken from the day the shift
**started**. Three consequences, all of which under-pay the employee.

| # | Defect | Effect |
|---|---|---|
| 8.1 | **No midnight splitting** | Sat 22:00 → Sun 06:00 paid entirely at Saturday rates: **$300 instead of $345** on an 8-hour shift |
| 8.2 | **Evening window could not wrap past midnight** | `min(endHour, evEnd) - max(startHour, evStart)` on a 22:00→02:00 window gives a negative overlap, clamped to 0. Evening loading was lost on exactly the shifts that earn it: **$180 instead of $220** |
| 8.3 | **Unworked gaps were paid** | Pay was `finalEnd - finalStart`. Clock out at noon, back at 15:00 without logging a break, and those three hours were paid |

Pay is now computed from **paid intervals**: the sessions actually worked, with logged breaks
cut out of them rather than subtracted as a lump. Each interval is split at every business-local
midnight it crosses, and each portion is priced by its own day's rate type and its own share of
the evening window.

### 8.4 — the evening rate was a pay CUT on penalty days

Decided and implemented. The evening rate replaced the day-multiplied rate outright. With a
$30 base and a $40 evening rate:

| Shift | Ordinary | Evening | Was paid |
|---|---|---|---|
| Weekday evening | $30 | $40 | **$40** ✅ |
| Sunday evening | $45 | $40 | **$40** ❌ |
| Public holiday evening | $75 | $40 | **$40** ❌ |

Working a public holiday **evening** paid 47% less than working that same public holiday in
the afternoon. The premium rate penalised precisely the least desirable shifts, which cannot
have been the intent — so this is treated as a defect, not a policy change.

Now `max(evening_rate, hourly_rate x day_multiplier)`. Nobody is worse off than before, and
the perverse case is gone. This also matches how modern awards handle competing penalties: the
higher applies, they do not stack.

> **Rejected alternative:** multiplying them (`$40 x 1.5 = $60`) compounds two loadings, which
> awards generally do not do, and materially raises the employer's cost. That *would* be
> inventing pay policy.

### Part B — the payroll engine

13 characterisation tests, **12 of which failed** against the previous code.

| # | Defect | Effect |
|---|---|---|
| 8B.1 | Read `Employee.weekday_rate` — **a column that does not exist** (it lives on `EmployeeRateHistory`). Query errored, error never checked, rate fell back to 0 | **Every paid leave hour was worth $0** |
| 8B.2 | Leave filtered by **containment**: `.gte('start_date', periodStart).lte('end_date', periodEnd)` | Leave crossing a fortnight boundary was dropped from **both** periods and never paid |
| 8B.3 | `taken_hours` never incremented — the comment said *"in Part 7 we update the taken_hours"* and Part 7 accrues instead | The same leave was payable **every period, forever** |
| 8B.4 | `if (remaining >= total_hours)` — all or nothing | 30 hours requested against 25 accrued paid **$0**, with no line, no flag, no message. Now pays the available balance and records `unpaid_hours` |
| 8B.5 | Header inserted first; failed line insert only `console.error`'d | A payroll showing a dollar total with **zero employees in it**. Now a compensating rollback deletes the header and throws |
| 8B.6 | Timesheet and leave reads unpaginated | Whole employees dropped from the pay run past row 1000 |
| 8B.7 | Accrual not idempotent; `last_accrual_at` existed and was unused | Delete a payroll and regenerate → **accrued twice**. Now stamped with the period end and skipped on re-run |
| 8B.8 | Accrual year came from `new Date().getFullYear()` | December's payroll generated in January accrued into the wrong year, where the next lookup would never find it. Now the period's year |
| 8B.9 | Balance year via `new Date(start_date).getFullYear()` | Shifts the year for a 1 January date on a host behind UTC. Now parsed off the string |
| 8B.10 | Route's `if (!result) return 404` | Unreachable — the engine returns or throws. Replaced with an explicit empty-payroll message, `409` on duplicate period, and date validation |

### 📌 SCOPE DECIDED — tax is permanently out of scope, and there is no Phase 9

Confirmed by the user. **None of the following will be built**, now or later:

> PAYG withholding · superannuation · YTD accumulators · allowances · leave loading ·
> payslips · STP Phase 2 · ATO reporting · annual tax-table maintenance

The payroll module records **GROSS** figures against a period. Tax, super and reporting are
handled by whoever runs the actual pay run. The architecture stays as it is; this batch is
**bug fixes only**.

#### Two changes were reverted for exceeding that scope

Both were made on the assumption a Phase 9 was coming. It is not, so the justification is gone
and the original behaviour is restored:

| Reverted | Why it was wrong to keep |
|---|---|
| `net_pay: null` | Net equals gross **by design** — there is nothing to subtract. Pinned by test so the equality reads as a decision, not an oversight |
| `PUT /api/payroll/[id]` blocking `status: 'paid'` | Marking a payroll paid records a payment made **outside** this system. That is a legitimate bookkeeping action and blocking it obstructs the existing workflow |

#### 8B.11 — the payroll screen claimed tax had been deducted

`app/owner/payroll/page.tsx` displayed **"Net"** alongside **"Gross"** in four places, both
reading the same number, because `total_net` always equals `total_gross`. A reader seeing
"Gross: $12,450 · Net: $12,450" concludes tax was calculated and came to zero.

The duplicate is **removed** rather than relabelled — two identical figures under different
headings is noise even once the wrong one is corrected. The list, card and table views now show
gross only, and the "Net" table column is gone.

### 8B.12 — N+1 queries in the accrual and balance loops

Leave balances were fetched one at a time inside the per-employee loop, and **again** inside
the accrual loop — up to two sequential round trips per employee per leave type. At 100
employees and 3 leave types that is ~600 queries in series.

The accrual half is the dangerous one: it runs **after** the payroll lines are committed, so a
serverless timeout leaves a finished payroll with accrual half applied.

| | Before | After |
|---|---|---|
| Balance reads | 1 per employee per leave type, twice over | **1 paginated read** |
| Accrual writes | 1 per balance | **1 insert + 1 upsert** |

Pinned by a test asserting the query count does not scale with employees × leave types.

### 📌 Rollback: compensating, deliberately — an RPC was considered and rejected

PostgREST offers no transaction, so a failed line insert deletes the header afterwards.

**Why not a Postgres RPC:**
1. **The orphan is now cosmetic.** The header is written with `total_gross = 0`, lines are
   inserted, and only then is the total set — so a failure leaves a **$0 draft**, visibly
   incomplete rather than a plausible payroll. That is materially different from the original
   defect.
2. **It needs two consecutive failures** (insert fails, then cleanup fails), which in practice
   means the database is unreachable — where an RPC call would also have failed.
3. **It would cost the test harness.** All 284 tests mock the Supabase client. Moving payroll
   assembly into plpgsql puts it beyond everything we have, which is a bad trade on a module
   that just had ten defects found by tests.

Revisit only if an orphan is actually observed in production.

### ⚠️ Leave payment is NOT yet idempotent — the real residual risk

Deductions are applied after the lines commit, and a failed deduction leaves the pay correct
but the balance untouched. More importantly, **deleting a payroll and regenerating it pays the
same leave again** — structurally the same hole as the double-accrual bug fixed in 8B.7.

Done now: `leave_request_id` is recorded in the breakdown, so every leave payment is traceable
to its request.

**Owed:** a paid-marker on `LeaveRequest` (or a `LeavePayment` link table), making leave
payment idempotent the way accrual now is. **Bundle with the end-of-phase migrations.**
Deleting a payroll should also reverse its deductions.

### 📌 Open scope question — award interpretation

These fixes make the engine calculate **its own model** correctly. That model is
`hours x rate x day multiplier` with an evening overlay. It is **not an award interpreter**:
no overtime premium (overtime is measured as variance from the roster and paid at ordinary
rates), no casual loading, no minimum engagement, no allowances, no break-compliance rules.

Recorded because "the payroll module works" must not be read as "the payroll module is
award-compliant". See the conversation for the recommendation to keep timesheets in-house and
integrate PAYG/super/STP rather than build them.

---

## ✅ Batch 14 — Phase 7: Timesheets (NOT COMMITTED)

`pnpm test` → **260 tests, 13 files, all passing** (245 → 260). Typecheck clean.
Production build not verified in this environment — `next build` fails fetching Inter from
Google Fonts with no network. Unrelated to the change; re-run before deploying.

**Scope decision:** Timesheets and Payroll move into scope. PAYG withholding and
superannuation will be built **in-house** (user's decision) — that is Phase 9, and it is a
separate body of work from these correctness fixes.

### 🚨 7.1 — roster times were read in the server's timezone

The one that pays people wrong. `app/owner/roster/page.tsx:2233` writes shift times as a
**naive business-local string** with no offset:

```ts
start_time: `${selectedDate}T${formattedStart}:00`      // "2026-08-06T07:00:00"
```

`parseFullTime` fed that to `new Date()`, which reads a naive string in the **server's**
zone. On a UTC host an 07:00 Sydney roster start became `07:00Z` — ten hours from the
`21:00Z` instant the employee actually clocked in. Everything that compared the two broke:

| Consequence | Detail |
|---|---|
| Grace period never fired | The ±5 min snap-to-roster was always ~600 min out |
| Every shift mis-flagged | An on-time shift and a 30-min-late one both produced `Early Clock-in, Early Clock-out`. The flags carried no information at all |
| Auto-filled clock-out ten hours wrong | `finalEnd = rosterEnd` on a forgotten clock-out |

`parseRosterTime` now routes naive values through `createBusinessTimestamp`. Values carrying
an explicit offset or `Z` are already absolute and are passed through untouched — the roster
copy routes rebuild `start_time` from stored values, so such rows exist.

> **Why Batch 6 missed this.** The Phase 4 timezone pass fixed the *attendance* side and its
> tests used `start_time: '2026-08-05T21:00:00Z'`. Production never writes a `Z`. The fixture
> was wrong, so the tests passed against broken code. The Phase 7 tests use the real format.

### 🚨 7.2 — forgetting to clock out recorded ABSENT and $0

`firstIn` was derived from **completed** in/out segments only:

```ts
const firstIn = segments.length > 0 ? segments[0].in : null;
```

A dangling `CLOCK_IN` produced no segment, so `firstIn` stayed null and the day fell through
to the `!firstIn && shift` branch — an **Absent** timesheet on zero hours. The
`'Forgot Clock-out'` and `'Auto-filled Clock-out'` handling below it was **unreachable
whenever a shift existed**. `firstIn` now falls back to the unpaired clock-in.

### 7.3 — `rostered_start` / `rostered_end` disagreed between branches

My own error from Batch 6: I converted the ABSENT branch to business-local and left the
worked branch on `.toTimeString()`. Same column, two formats, depending on whether the
employee turned up. Both now use `toLocalTime`.

### 7.4 — every read was capped at 1000 rows

Same PostgREST cap found during the order-guide preflight, but here it costs money. Two weeks
× 30 staff × 4 events/day ≈ 1,680 attendance events — the last 680 vanished, taking clock-outs
with them. A missing clock-out reads as an unfinished shift, so the failure mode is
**underpayment that nothing reports**. New `fetchAllRows()` paginates all five fetches.

The same fix was needed in the route's own approved-timesheet guard: 92 days across a full
roster exceeds 1000 rows, and a truncated list leaves the approvals it omitted unprotected.

### 7.5 — read failures were indistinguishable from "no data"

None of the five fetches checked `error`. A failed read produced a **short but entirely
plausible payroll**. `fetchAllRows` throws; the route surfaces the message rather than a bare
500.

### 7.6 — leave days

`onLeave` is computed and keeps the day from being skipped, but `processDay` has no leave
branch and returns null. Pinned by test as **current behaviour**: leave is paid by the payroll
engine from `LeaveRequest`, not via a timesheet row. If a leave branch is ever added here,
that test must be revisited or leave will be paid twice.

### 7.7 — the pay rate was arbitrary after any pay rise

`employee.EmployeeRateHistory?.[0]` with no ordering clause. The rate is now resolved by
`effective_from` / `effective_to` against the day being generated, so backdated regeneration
pays the historic rate. A date no row covers falls back to the earliest rate and flags
`Rate Outside Effective Range` rather than paying zero.

### 🚨 7.8 — regenerating timesheets destroyed manager approvals

`app/api/timesheets/generate` upserted every column including `status`, `approved_by` and
`approved_at`, which the engine emits as `'pending'`/null. Any re-run silently discarded
approvals and the record showed as awaiting approval again, with no trace of who had signed
it off. The original code raised this exact question in a comment and then did it anyway:

```ts
// Logic: if it's already approved, maybe we don't overwrite?
```

Approved timesheets are a payroll input and an employment record. They are now excluded from
the upsert and **reported back in the response**, so a manager who genuinely needs one rebuilt
can unapprove it deliberately.

Also added: `YYYY-MM-DD` validation, a start ≤ end check, and a 92-day span cap.

### 7.9 — employee filter

`.filter('employee_id', 'neq', 'null')` compared a uuid column against the literal string
`'null'`. Replaced with a conditional `.eq()` applied only when an employee was actually
requested.

> **⚠️ Not verified — `TimeSheet` unique index.** The upsert targets
> `onConflict: 'employee_id,date'`, which requires a matching unique index. Pre-existing and
> unchanged by this batch, but confirm it exists before relying on regeneration.

---

## ✅ Batch 13 — Visitor + compliance UI refinements (SHIPPED, migrations 004–006 RUN)

`pnpm test` → **227 tests, 12 files, all passing.** Typecheck clean, production build clean.

### 🐛 Stacked-dialog bug — Void opened two dialogs at once

Clicking **Void** on a visitor row opened the *detail* dialog on top of the void prompt, which
is why the void prompt appeared blurred out behind an unwanted view modal.

`DataTable` puts its `onClick` on the `<tr>` (`components/ui/data-table.tsx:371`), so a click
on any button inside a cell bubbles to the row handler and fires `onRowClick` as well. Fixed
with `e.stopPropagation()` on the row action buttons, commented as load-bearing so it is not
removed later. The same guard was applied pre-emptively to the compliance reports **Delete**
button, which acquired the identical hazard the moment its row became clickable.

### Visitor log

- **Recorded by now shows the role** (Owner / Manager / Supervisor / Employee).
  `hydrateUserNames` returns `{ name, role }` and resolves role exactly as `getAuthUser()`
  does: a `"User"` row's own role wins, and an account with no `"User"` row is an `employee`.
  Anything looser would display a role in the register different from the one the app enforced.
- **24-hour clock everywhere** (`hour12: false`) in the list and detail views.
- **The arrival time INPUT is now `components/ui/time-field.tsx`, not `<input type="time">`.**
  First pass only changed the display formats and missed this, so the form still showed an
  AM/PM picker. That control renders in the **browser's** locale — an en-US machine gets AM/PM
  regardless of the app, and it cannot be forced from HTML, CSS or `lang` (Chrome ignores
  `lang` here). `TimeField` is a masked text input: digits in, colon inserted automatically,
  always `HH:mm`. Typing is positional the way people abbreviate — `9`→09:00, `14`→14:00,
  `143`→14:30, `1430`→14:30 — normalised on blur so it never fights mid-keystroke, and clamped
  (`25`→23:00, `:75`→:59). Seven tests, because a wrong rule here files a visit at the wrong
  time silently instead of failing loudly.
- **Phone is digits-only** — `type="tel"` + `inputMode="numeric"`, with non-digits stripped on
  input. Deliberately **not** `type="number"`: that renders the spinner stepper, accepts
  `e`/`+`/`-`, and drops the leading zero, turning `0412 345 678` into `412345678`.
- **Arrival time is searchable.** One box now covers name, company, time and date.

### Compliance

- **Print Report removed** from the reports panel. The `print:hidden` classes stay — browser
  Ctrl+P still produces a sensible page, and removing them would only degrade it.
- **Rows open a detail dialog** (`components/compliance/compliance-report-detail-dialog.tsx`):
  readings with out-of-range rows flagged, corrective action, manager sign-off and signatures.
  No extra fetch — `GET /compliance-reports` already embeds all of it.

### 📌 Migration 006 — `arrived_time`

Searching by arrival time needs the business-local time to exist as data. `arrived_at` is UTC
and Postgres does not know a business's timezone, so it cannot convert in a `WHERE` clause —
the same constraint that put `visit_date` on this table, resolved the same way.

`arrived_time text` (`HH:mm`, business-local) is written by the engine via
`getTimeInTimezone()` and kept in step with `arrived_at` on update. The search matches it with
a prefix `like`, never `arrived_at` — a local-time term against a UTC column finds the wrong
visits for every business outside UTC, which is all of them. `parseTimeSearch` normalises
`14:30`, `9:05` and a bare `14` (whole hour), and rejects impossible clock values so ordinary
words still fall through to the name/company search.

The search **branches** rather than OR-ing everything into one expression: time → `.like()` on
`arrived_time`, date → `.eq()` on `visit_date`, otherwise → `.or()` on name/company. The first
attempt built a single `.or()` string containing the time, which puts a bare `:` inside an
expression PostgREST parses structurally. Branching keeps the colon in a normal filter where
the client escapes it, and is better behaviour anyway — a time term is never also a company
name, so OR-ing them only adds noise.

The backfill computes the same value in SQL by joining `"Business".timezone`, with
`COALESCE(..., 'Australia/Sydney')` mirroring `FALLBACK_TIMEZONE`.

**✅ 006 RUN against production.** `arrived_time` and its index exist, and the backfill has run,
so arrival-time search is live and saving a visitor works again — the engine was writing a
column that did not yet exist, which failed every save until this landed.

Worth re-reading STEP 4's output if it was not checked at the time: `missing_time` should be
`0`. A non-zero count means rows the backfill could not resolve a timezone for, and those rows
will never match a time search — they are not broken, just invisible to that one filter.

---

## ✅ Batch 12 — Compliance route merge + navigation cleanup (SHIPPED)

`pnpm test` → **212 tests, 12 files, all passing.** Typecheck clean, production build clean.
Redirects verified against a running production server (see below).

UI consolidation, no schema change.

### What moved

Ten page files became four. `/{role}/compliance-templates`, `/{role}/compliance-approvals` and
`/{role}/compliance-reports` are now one tabbed route at **`/{role}/compliance`**
(`?tab=logs|approvals|reports`), following the `ApprovalsHub` pattern already in the repo.

| New | Replaces |
|---|---|
| `components/compliance/compliance-hub.tsx` | — (tabs + URL sync) |
| `components/compliance/panels/{templates,approvals,reports}-panel.tsx` | the six role-duplicated pages |
| `components/compliance/template-editor.tsx` | four create/edit pages |
| `app/{owner,manager}/compliance/**` | `app/{owner,manager}/compliance-{templates,approvals,reports}/**` |

### 📌 Decisions taken

1. **The old URLs redirect; they are not simply deleted.** `lib/compliance-engine.ts` writes
   `link_url` into the Notification table, so rows **already in the database** point at
   `/manager/compliance-approvals`. `notification-bell.tsx` and `resolvePushUrl()` rewrite only
   the leading role segment at click time, so without redirects every historic compliance
   notification would 404. Rules live in `next.config.ts`; verified live:
   ```
   /owner/compliance-approvals            -> 307 /owner/compliance?tab=approvals
   /owner/compliance-templates            -> 307 /owner/compliance?tab=logs
   /owner/compliance-reports              -> 307 /owner/compliance?tab=reports
   /manager/compliance-approvals          -> 307 /manager/compliance?tab=approvals
   /owner/compliance-templates/create     -> 307 /owner/compliance/templates/create
   /owner/compliance-templates/:id/edit   -> 307 /owner/compliance/templates/:id/edit
   ```
   `permanent: false` (307) on purpose — a 308 is cached indefinitely by browsers and is
   painful to undo.
2. **New `link_url` keeps the `/manager/` prefix** (`/manager/compliance?tab=approvals`). The
   click-time rewrite swaps only the role segment and leaves the query string alone, so the
   path must stay valid under both `/owner` and `/manager`.
3. **The reports Signatures column divergence is preserved, not resolved.** The owner page had
   a Signatures column the manager page lacked — a real behavioural difference, not just
   drift. `ReportsPanel` gates it on `showSignatures = role === "owner"`. Turning it on for
   managers would newly expose signature images to a role that could not see them before;
   turning it off would remove a column owners use. **Worth a product decision.**
4. **The approvals panel now uses the shared `<SignaturePad>`** instead of its own inline
   canvas, which also fixes the missing `devicePixelRatio` scaling (blurry, offset strokes on
   tablets). Two hand-rolled signature canvases remain: `components/compliance/form-runner.tsx`
   is still on its own copy.
5. The manager approvals page carried three typo'd Tailwind classes (`slate-355`, `slate-455`)
   that silently no-opped. The merge takes the owner copy, so both roles get the intended
   styling.

### Navigation

- **Settings removed from the sidebar and mobile "More" drawer** — it lives in the profile
  dropdown. ⚠️ That dropdown entry was **owner-only** (`topnav.tsx:191`) and its handler only
  navigated for owners, so removing the sidebar entry as-is would have left managers with no
  route to `/manager/settings`. `canOpenSettings` now covers owner + manager.
- **Every nav item has a distinct icon within its list.** The icon is the only thing visible
  when the sidebar is collapsed, so duplicates were indistinguishable. Fixed: Audit Log
  `ShieldCheck` → `ScrollText` (was identical to Approvals); Compliance Reports/Analytics both
  `BarChart3` resolved by the merge.
- **Employees can now reach the visitor log.** New `app/employee/visitor-log/page.tsx` plus nav
  entries; `GET`/`POST /api/visitor-logs`, `GET /api/visitor-logs/[id]` and
  `POST /api/upload/visitor-signature` accept `employee`. PATCH stays Owner/Manager and DELETE
  stays Owner — employees sign visitors in, they do not correct or retract records. Note
  employees see the **whole** business register, not only rows they created.

### 🐛 Follow-up fix — employees could not save a visitor at all

Opening the route to employees exposed two defects in the visitor log, both introduced above.

1. **`VisitorLog.recorded_by` had a foreign key to `"User"(user_id)`.** A plain employee has
   **no `"User"` row** — `lib/auth.ts:174-186` resolves such accounts to role `'employee'` via
   `"Employee".user_id`, and `authUser.user_id` is the Supabase auth uid. So every
   employee-recorded visit failed the FK with `23503`, surfacing as the deliberately generic
   *"Could not save the visitor record."* No single table contains every actor, which is
   exactly why `ComplianceSubmission.user_id` carries no FK either. **The column is now plain
   `uuid NULL`.** `voided_by` keeps its FK — voiding is owner-only and owners always have a
   `"User"` row; the column comment records that this holds only while that stays true.
2. **`hydrateUserNames` queried only `"User"`,** so even once the insert succeeded every
   employee-recorded visit would show a dash. It now queries `"User"` **and** `"Employee"` and
   merges, mirroring `app/api/compliance-reports/route.ts:72-84`. Five regression tests added
   (212 → 217).

Also: `recordVisit`'s failure log now includes the Postgres `code`/`details`/`hint`. The
user-facing message stays generic, but diagnosing this took a stack trace paste because the
log carried only `error.message` — `23503` in the log would have named the cause immediately.

### 🐛 Follow-up fix 2 — saving WITH a signature failed

A second report: saving a visitor **with** a signature failed while saving without one worked.

**Root cause was process, not code.** Migration 004 was **edited in place** when the induction
feature was cut, rather than superseded. Any database built from the first draft still carries
that draft's constraints — including:

```sql
visitor_log_signature_ack_chk CHECK (
    induction_acknowledged
    OR (visitor_signature_url IS NULL AND induction_method = 'staff_attested'))
```

The application no longer sends `induction_acknowledged`, so it defaults to `false`. Attach a
signature and neither branch holds → `23514`. Without a signature the second branch passes,
which is exactly why the failure looked signature-specific.

**`migrations/005_visitor_log_reconcile.sql` / `005_RUN.sql`** reconciles any 004-variant:
drops the cut feature's seven columns, four constraints, index and the two `"Business"`
columns; drops the `recorded_by` FK; restores `visitor_log_signature_chk` in its final form.
Fully idempotent — a no-op against a database built from the corrected 004. STEP 6 is a
self-rolling-back smoke test proving a signed visit inserts.

**📌 Lesson: never edit a migration in place once it may have been run.** Both of these bug
reports trace back to that single decision. The correction belongs in a new numbered file, so
the file on disk and the deployed schema can never silently disagree.

**✅ 005 RUN against production.** STEP 5 verification returned exactly the expected row:

```json
{ "induction_columns": 0, "business_induction_cols": 0, "recorded_by_fk": 0,
  "voided_by_fk": 1, "signature_chk": 1, "stale_checks": 0 }
```

`stale_checks: 0` confirms `visitor_log_signature_ack_chk` is gone — that was the constraint
rejecting every signed visit. `recorded_by_fk: 0` confirms the employee-save fix landed in the
same pass, and `voided_by_fk: 1` confirms the owner-only FK was correctly left alone.

STEP 6's smoke test then inserted a **signed** visit successfully —
`{ "visitor_name": "MIGRATION SMOKE TEST", "has_signature": true }` — the exact statement that
failed with `23514` beforehand. The block's `ROLLBACK` discarded the test row.

---

## ✅ Batch 11 — Visitor Log (SHIPPED, migrations 004 + 005 RUN)

`pnpm test` → **212 tests, 12 files, all passing** (162 → 212, +50). Typecheck clean, production build clean.

New feature, not a remediation: a venue sign-in register for non-employees — contractors,
delivery drivers, auditors, reps, guests — with the visitor's signature attached to each
visit. Nothing in the system recorded this before; there was no visitor entity at all.

| What | Where |
|---|---|
| `"VisitorLog"` table | `migrations/004_visitor_log.sql`, `migrations/004_RUN.sql` |
| Types, enums, Insert type | `types/database.ts` |
| Engine (client injected, errors propagate) | `lib/visitor-engine.ts` |
| Pure helpers shared by route + form | `lib/visitor-utils.ts` |
| List / create / read / correct / void | `app/api/visitor-logs/**` |
| Signature upload | `app/api/upload/visitor-signature/route.ts` |
| Reusable canvas signature pad | `components/ui/signature-pad.tsx` |
| Required-field marker | `components/ui/required-mark.tsx` |
| UI | `components/visitor/*`, `app/{owner,manager}/visitor-log/page.tsx` |
| Tests | `lib/__tests__/visitor-{engine,utils}.test.ts` |

### 📌 Decisions taken

1. **Its own table, not `AuditLog`.** Batch 10 established that rule the hard way. `logAudit`
   is still called alongside, best-effort, which is what it is designed for.
2. **The signature is the only evidence this register carries.** An earlier iteration stored a
   WHS induction acknowledgement with a hashed snapshot of the rules text; that was cut on the
   product owner's instruction. Whatever a venue shows or reads to a visitor now happens
   outside this system — which is the honest position, since a stored tick-box would have
   asserted something the software could not observe.
3. **Signature is optional.** Staff still record a visitor who could not or would not sign. An
   unsigned row is an honest record; a forced signature is not. The list and detail views show
   signed/not signed plainly, and `visitor_log_signature_chk` enforces that a signature URL and
   the time it was given travel together.
4. **Signature upload is fatal, unlike the compliance form's.** `form-runner.tsx` warns and
   continues when a signature upload fails; here that would save a record claiming a signature
   it does not have, so the save aborts instead.
5. **Soft void, owner-only, reason mandatory.** A register that can be silently erased is not a
   register. Managers create records; only an owner retracts one.
6. **`visit_date` is a denormalised business-local `date`.** The server is UTC and Australia is
   +8..+11, so a 22:00 Brisbane arrival is the next UTC day. Tests pin this under `TZ=UTC`.
7. **`departed_at` reserved, unread and unwritten.** Sign-out is out of scope for v1; the
   column means adding it later is a UI change, not another production migration.
8. **No new storage bucket.** Visitor signatures reuse `compliance-signature` under a
   `visitor/{business_id}/` prefix — no Supabase-dashboard step blocks the deploy, and the
   prefix keeps non-employee personal data separately deletable.
9. **The required-field `*` turns from red to normal once the field has a value**
   (`components/ui/required-mark.tsx`). An asterisk that stays red after you have answered
   trains people to ignore it, which is exactly when you need them to spot the one they
   missed. New shared component — worth adopting in the other forms.

### ▶ Remaining for this batch

- **Run `migrations/004_RUN.sql`.** Nothing reads the table until it exists; the app deploys
  safely either way, but the feature is inert until then. Its STEP 4 is *supposed* to fail —
  see `migrations/README.md`.
- **Follow-up, not done here:** `components/compliance/form-runner.tsx` still carries its own
  inline signature canvas. It should move to `components/ui/signature-pad.tsx` (which also
  fixes a real defect the inline version has — the canvas was not scaled by
  `devicePixelRatio`, so strokes render blurry and offset on the tablets people actually sign
  on). Left alone deliberately: it is a working compliance flow with no component test
  coverage, and rewiring it is unrelated risk in this change.
- **Pre-existing issue noticed, not fixed:** `app/api/employees/route.ts:77` interpolates raw
  user input into a PostgREST `.or()` filter string. The visitor log avoids this via
  `sanitiseSearchTerm`; the employees route deserves the same treatment.

---

## ✅ Batch 9 — Migration 002 + task 3.3 (SHIPPED, migration RUN)

`pnpm test` → **161 tests, 10 files, all passing.** Typecheck clean.

**Migration 002 was run against production.** Verification returned exactly the predicted numbers:

```
ordering_tasks           97
now_linked               76
still_unlinked           21     <- known historical residue
unlinked_on_live_shifts   0     <- the deciding number
```

### Preflight results (measured, no longer assumed)

| Check | Result |
|---|---|
| `AuditLog.after_value` | **jsonb** — 001 works as written; fast path live |
| All key ids | **uuid** — no type changes needed in any migration |
| Businesses | **7** — genuinely multi-tenant |
| Custom-named ordering tasks | **0** — no hidden blind spot |
| Duplicate active category names | **0** |
| Employees via the open join endpoint | **0** — hole was never exploited |
| `ChecklistTemplateItem.order_category_id` | **0 of 63** populated — 002's pass 1 is a no-op |
| `DailyOrderTask` with `shift_id` | **3 of 53** — confirms 3.4 |

> **7 businesses reframes earlier findings.** The compliance cross-tenant IDORs were exploitable across
> seven real tenants, not a hypothetical future. The old join route's `Business … limit(1)` sent every
> self-registration to whichever business sorted first. And the `>1 business` guard means
> **self-registration is already hard-disabled** regardless of `EMPLOYEE_JOIN_CODE`.

### 3.3 — code now resolves by foreign key

| Change | File |
|---|---|
| `order_category_id` stamped on new ordering tasks | `copyTemplateTasksToShift` |
| Carried through roster copies (both template and ad-hoc paths) | `duplicateChecklistsBulk` |
| Category resolved by FK, name matching only as legacy fallback | `verifyOrderingTaskCompleteness` |
| Item found by FK, name lookup only as legacy fallback | `autoUpdateChecklistStatus` |
| `order_category_id` added to the type + Insert type | `types/database.ts` |
| Field passed through at all 4 call sites | `shift/[id]/checklist/[itemId]`, `checklist-items/[id]` |

**The fail-open returns are now closed.** An ordering task whose category cannot be resolved returns
`allowed: false` with an actionable message, where it previously returned `allowed: true` — the silent
bypass. Same for an unloadable shift.

> **Deliberate trade-off:** the FK is `ON DELETE SET NULL`, so deleting a category nulls it on live
> checklist items, which now blocks those staff. That is the correct direction for a food-safety-adjacent
> gate, the message names the real cause, and managers can always record clock-out manually. Watch for it
> if a category is ever deleted mid-roster.

9 new tests cover FK resolution, the custom-named case that used to bypass the gate entirely, fail-closed
on an unresolvable category, and both legacy fallbacks.

---

## ✅ Batch 10 — Migration 001 + order-report rewrite (SHIPPED, migration RUN)

`pnpm test` → **162 tests passing.** Typecheck clean. Migration 001 applied to production.

Step 4 verification: `source_reports 24 / migrated 24 / with_shift 23 / without_shift 1 /
orphaned_skipped 0`. The 28→24 is not loss — 28 raw AuditLog rows deduplicated to 24 distinct
(business, category, date, shift) tuples; four were repeat confirmations. `DISTINCT ON` kept the latest
of each, matching the existing "any matching report confirms it" semantics.

| Change | Detail |
|---|---|
| `OrderReport` table created | RLS enabled, policy an exact copy of `AuditLog`'s |
| `fetchOrderReports` reads the real table | Returns `{ category_id, order_date, shift_id }` |
| JSONB fallback **deleted** | `order_date` / `shift_id` are real indexed columns — no uncertain accessor left to guard |
| Order confirmation write is **FATAL** | `app/api/order-reports/route.ts` |
| `logAudit` demoted to a genuine audit trail | Best-effort is correct for that role |

**This is the `lib/audit.ts:45` fix.** The only record previously went through `logAudit`, which logs its
error and continues. A failed write told the employee "confirmed" while nothing was stored — so the
checklist task never completed and they were blocked at clock-out with nothing explaining why. The write
now fails the request with a message stating plainly that nothing was recorded.

> **Self-correction during this batch.** STEP 2 created two *partial* unique indexes. PostgREST cannot use
> a partial index as an upsert conflict target, so re-confirming an order would have failed with "no unique
> or exclusion constraint matching the ON CONFLICT specification". STEP 5 replaced them with a single
> `NULLS NOT DISTINCT` index, which enforces the same thing. Verified present in production.

### 📌 Decision — shift-less order confirmations

**A report with `shift_id` NULL satisfies no shift.** Confirmed by the user; keep the strict behaviour.
An order must be confirmed against the shift it belongs to in order to clear that shift's checklist task.

**Consequence, and it is reachable.** There is exactly one confirmation path,
`app/employee/orders/[categoryId]/page.tsx`, and it takes the shift from the URL:

```ts
const shiftIdParam = searchParams.get("shift_id") || "";   // :38
shiftId: shiftIdParam || undefined,                        // :236
```

Reach that screen without `?shift_id=` — bookmark, shared link, back-navigation, a deep link that dropped
the param — and the confirmation is stored with `shift_id: null`. The employee sees success, then at
clock-out is told *"you still have pending items in Today's Orders"*. True, and baffling from where they
are standing. Likely the origin of the one shift-less report in the data.

### ✅ Resolved — shift linkage is now enforced by role

Business rule, per the user: **an order must be linked to a shift, except when placed by an owner —
owners do not clock in or out.**

`app/api/order-reports/route.ts` now rejects a confirmation with no `shift_id` from any non-owner.

**Why an owner exemption cannot strand anyone.** Categories with `responsible_role = 'owner'` never reach
an employee's checklist — `copyTemplateTasksToShift` filters them at creation
(`checklist-engine.ts:216-225`):

```ts
if (respRole === 'owner'   && empRole !== 'owner') continue;
if (respRole === 'manager' && empRole !== 'owner' && empRole !== 'manager') continue;
```

So there is no employee task for an owner's shift-less order to fail to satisfy. The strict "NULL satisfies
no shift" rule and the owner exemption are consistent, not in tension — which is why no change to the gate
itself was needed.

The failure mode this closes: an employee or manager reaching the ordering screen without `?shift_id=`
recorded an unattached report, saw success, and was then told at clock-out that the order was still
pending. They now get a clear error at confirmation time instead.

### ✅ Amended — resolve the shift rather than refuse outright

The rule is unchanged and was reconfirmed by the user: **employees and managers must order against a
shift; only an owner may order without one.** What changed is the handling of a missing `?shift_id=`.

Refusing on a missing URL parameter conflated two different situations. Three live entry points reach
the ordering screen without the parameter even when the person *is* on shift:

| Entry point | Link |
|---|---|
| Order-cutoff push notification | `lib/order-guide-engine.ts:380` → `/employee/orders` |
| Notification route helper | `lib/notification-routes.ts:94` → `/employee/orders` |
| "Open Checklist" tile | `app/manager/order-guide/page.tsx:190` → `/manager/orders` |

`app/employee/orders/page.tsx:302` forwards `shift_id` only when its own URL already carries one, so
from any of these the parameter is absent all the way to the confirm button. Staff would count a full
order and be rejected at the last step — daily, since the cutoff notification is the main prompt to order.

`resolveShiftForOrder()` now looks the shift up server-side using the same
`resolveActiveOrClosestShift` the attendance routes use (`attendance/me:160-167`), so the shift chosen
at confirmation is the shift the clock-out gate will search for. Refusal is now reserved for its actual
meaning — **no published shift on that date**.

Two defects surfaced while making the change:

1. **The report and the checklist tick disagreed.** The route already re-derived a shift further down, at
   step 3, taking `shifts[0]` of an unordered query with no `shift_status` filter — while the report
   itself had been written with `shift_id NULL`. The task was ticked on a guessed shift no report
   matched. Both now use the one resolved id.
2. **Drafts could be stranded.** With a shift now always present for non-owners, the `DailyOrderTask`
   cleanup would have matched only shift-scoped rows and left the unscoped ones behind (migration 003
   is still deferred, so most rows have `shift_id NULL`). The delete now covers both.

The checklist lookup also moved from `task_text = 'Order ' + categoryName` to the `order_category_id`
foreign key, with the name match kept only as the legacy fallback — consistent with batch 3.3.

### ✅ Resolved — the reads left behind by the OrderReport move

`d7a49ef` moved the order-confirmation **write** to the `OrderReport` table and demoted `logAudit` to a
best-effort audit trail. Two **reads** were not moved with it, so the screens were being fed by the write
that is allowed to fail while the clock-out gate read the authoritative one. A dropped audit row would have
shown "not finalized" for an order the gate already counted as done — the same split-brain the migration
existed to end.

| Read | Was | Now |
|---|---|---|
| `app/api/daily-orders/route.ts:293` — the finalized badge on the ordering screens | `AuditLog` scan, filtered in memory | `OrderReport`, filtered by the database |
| `app/api/order-reports/route.ts:20` — the owner's Reports history | `AuditLog` scan | `OrderReport`, category name joined live |

Shift semantics are unchanged — a report matches only the exact shift it was confirmed against. The unique
index on `(business_id, category_id, order_date, shift_id)` means at most one row per category, so the
sort-and-take-latest the AuditLog version needed is gone. History is continuous because migration 001
backfilled the 24 pre-existing reports.

### ✅ Resolved — ordering notifications pointed at a route that does not exist

`notifyOrderStatus` built `/orders?shift_id=…` whenever it knew the shift. There is no `/orders` route —
the screen is mounted per role at `/employee/orders`, `/manager/orders`, `/owner/orders`. Every ordering
notification that carried a shift was a 404, and that is **every ordering notification an employee ever
receives**: the clock-in reminder and the blocked-clock-out reminder both pass one.

The role-only fallbacks below it were correct but unreachable whenever a shift was known. The role now
picks the base path and the shift rides as a query parameter on it.

Not cosmetic: the shift in that link is what the confirmation binds the `OrderReport` to, which is what
clears the employee's checklist task at clock-out.

---

## ⚠ Unverified — cron scheduling lives outside this repository

There is no `vercel.json` and no cron configuration anywhere in the tree. The route comments say
"external cron trigger or Supabase pg_cron". So whether the five cron jobs actually run — and where their
`CRON_SECRET` is configured — cannot be established from the codebase. **Confirm before deploying**, since
`lib/cron-auth.ts` now fails closed: a missing secret turns every job into a 503.

| Job | Route |
|---|---|
| Timesheet generation | `app/api/cron/generate-timesheets` |
| Order cut-off reminder | `app/api/cron/order-cutoff-reminder` |
| Holiday sync | `app/api/cron/sync-holidays` |
| Proof cleanup (deletes files) | `app/api/cron/cleanup-proofs` |

---

## ▶ RESUME HERE — remaining work

Everything substantive is done. What is left:

| Item | Notes |
|---|---|
| Migration 003 — shift-scoped `DailyOrderTask` | Written, not run. Tidiness only; a redundant second gate. `53` tasks, `3` with a shift |
| Per-business join codes | Replaces the `EMPLOYEE_JOIN_CODE` stopgap. Needed before self-registration could be re-enabled — currently hard-disabled by the >1 business guard (there are 7) |
| Timesheet regeneration overwrites approvals | `app/api/timesheets/generate` — deferred with the timesheet module, which is not live |
| Payroll defects (rate lookup, leave overlap, `taken_hours`, no PAYG/super) | Deferred: module not in production |

---

## ▶ Superseded resume note — migration 001

**Everything through Batch 9 is committed and pushed to `jasmin`** (`1458e9a`).
`pnpm test` → 161 tests passing. Migration 002 is applied in production.

### Next action (user)
Run **`migrations/001_RUN.sql`** — steps 1–4, one block at a time, in the Supabase SQL Editor.
Paste back the Step 4 verification. Expected: `source_reports 28 / migrated 28 / with_shift 27 /
without_shift 1 / orphaned_skipped 0`.

### Then (agent)
1. `lib/order-guide-engine.ts :: fetchOrderReports` — read `OrderReport` instead of `AuditLog`.
   Return a normalised `{ category_id, order_date, shift_id }` and update the three consumers
   (`validateOrderCompletion`, `verifyOrderingTaskCompleteness`, `autoUpdateChecklistStatus`).
2. `app/api/order-reports/route.ts` — write to `OrderReport` and make that write **fatal**. Keep the
   `logAudit` call as a genuine audit trail (best-effort is fine for that).
   This is what fixes `lib/audit.ts:45`: today a failed confirmation reports success to the UI while no
   record exists, so the checklist never completes and the employee is blocked with no visible cause.
3. Preserve the shift matching semantics exactly — a report with `shift_id` NULL currently matches no
   shift. **Open question for the user:** should a shift-less confirmation satisfy any shift that day?
   Do not change this silently.
4. Tests, typecheck, commit.

### 0.5 RLS — ANSWERED
RLS is **enabled and enforcing** on every table checked. The anon key sees 0 rows across 12 tables
(including `Business`, which has 7). Policy shape, identical on `AuditLog` / `DailyOrderTask` /
`OrderCategory`:

```sql
FOR ALL TO authenticated
USING (business_id = get_user_business_id())
WITH CHECK (business_id = get_user_business_id())
```

> **Severity correction.** This lowers the severity of the compliance **read** IDOR (1.1) reported in
> Batch 1 — that route used the user-scoped client, so RLS would have filtered a cross-business read
> anyway. The fix remains correct as defence in depth, but it was overstated.
> The **write** IDOR (1.2) stands exactly as reported: it ran through `createAdminClient()`, which
> bypasses RLS. **Admin-client paths are where the real risk lives**; RLS backstops the rest.
> This also means the ~130 hand-written tenant checks are less urgent than previously implied.

---

## ▶ Earlier resume note (superseded)

The Supabase MCP server is connected in **read-only** mode
(`project-ref=hihvehilmlloienmnxqh`). Restarting registers its tools.

**Say: _"run the preflight"_** and the next session should:

1. Run Q1–Q6 from `migrations/000b_run_this_one_block.sql` directly against the database.
2. Adjust `migrations/001`, `002`, `003` to the real schema — every type in them is an **assumption**
   (`uuid` throughout, `after_value` = `jsonb`) that has never been verified.
3. Report `live_exposure` from Q5 — **the deciding number**:
   - `0` → no manual data fixing. Run `002`, then the code change.
   - `> 0` → those tasks need a category assigned by hand *first*.

**Recommended migration order — 002 → 001 → 003**, which differs from `migrations/README.md`:

| | Migration | Value |
|---|---|---|
| 1st | **002** — category foreign key | Closes the real bypass. 21 of 96 ordering tasks unguarded today |
| 2nd | **001** — `OrderReport` table | Durability + speed. Nothing broken now, but log pruning would break it |
| 3rd | **003** — shift scoping | Tidiness only. Redundant second gate. Skippable |

**Read-only is deliberate.** `Employee` holds TFNs, bank BSB/account numbers and DOBs — never `SELECT *`
from it, and never select those columns. The preflight queries touch none of them. Migrations `001`–`003`
should still be executed by the user, not the agent: each wraps in a transaction and ends with a
verification `SELECT` before `COMMIT` so the numbers can be checked and rolled back.

### Open user actions
- Leave `EMPLOYEE_JOIN_CODE` **unset** — self-registration stays off (decided; the invite-by-email path is
  unaffected and safer).
- Audit `Employee` for `role_title = 'New Member'` — the signature of accounts created through the
  previously-open join endpoint.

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

### ✅ Batch 4 — Phase 2 complete (shipped)

`pnpm test` → **127 tests, 7 files, all passing.** Typecheck clean.

| Task | Change |
|---|---|
| 2.1 | Removed `.eq('is_active', true)` from `autoUpdateChecklistStatus`. **The feature now runs for the first time.** Added a one-directional demotion guard: promotes to `done` freely, but never demotes an item with a non-null `completed_by`. |
| 2.2 | `autoUpdateChecklistStatus` returns `ChecklistStatusResult` instead of swallowing. The four sync functions (`duplicateChecklist`, `syncTemplateItem{Insert,Update,Delete}`) now rethrow. |
| 2.3 | New `lib/__tests__/checklist-engine.test.ts` (10 tests) covering the query shape, both promotion paths, both demotion paths, and both failure paths. |

**Why `completed_by` is the auto-vs-manual marker:** manual completion always stamps it
(`app/api/shift/[id]/checklist/[itemId]/route.ts:93,122`) and clearing a task back to `pending` nulls it,
so a non-null value means a person marked the task done and only a person should undo it.
`autoUpdateChecklistStatus` deliberately leaves `completed_by` null when it completes a task.

**Call-site handling — the sync functions now throw, so callers were updated:**

| Call site | Handling | Why |
|---|---|---|
| `checklist-templates/[id]/items` POST + PUT | catch → success **with warning message** | Template row already committed; a 500 would misreport a successful write |
| `checklist-templates/[id]/items/[itemId]` PATCH | catch → success with warning | Same |
| `checklist-templates/[id]/items/[itemId]` DELETE | **allowed to throw** | Sync runs *before* the delete, so failing is correct fail-closed ordering |
| 4 × `daily-orders*` | check `.ok`, log; draft route also warns the user | Primary write already committed |

**Incidental finding:** `duplicateChecklist` (`lib/checklist-engine.ts:374`) has **no callers** —
`duplicateChecklistsBulk` has its own implementation. Dead code; candidate for deletion.

### ✅ Batch 5 — Phase 3, code-only half (shipped)

`pnpm test` → **134 tests, 8 files, all passing.** Typecheck clean.

| Task | Change |
|---|---|
| 3.6 | Filter injection closed. `item_id`s are UUID-validated on entry and the DELETE filter no longer hand-builds a quoted string. `date` is format-validated too. |
| 3.5 | `validateOrderCompletion` **fails closed**. New `systemError` flag distinguishes "check failed" from "work outstanding"; the kiosk route returns 503 with a manager-escalation message instead of reporting phantom pending tasks. |
| 3.2 *(partial)* | Date filtering pushed into SQL at all three `AuditLog` call sites via `after_value->>date`. The clock-out path no longer loads a business's entire order history into memory on every clock-out. |

New `lib/__tests__/order-guide-engine.test.ts` (7 tests) covering the gate's pass/block paths and both
fail-closed paths.

> **⚠️ VERIFY BEFORE DEPLOY — `after_value->>date`**
> This JSONB accessor is untested against the live schema, and it now sits behind a **fail-closed** gate.
> If `AuditLog.after_value` is not `jsonb` (or the accessor is rejected), the query errors → the gate blocks
> → **every employee is stopped from clocking out.**
> Run this against production before shipping:
> ```sql
> SELECT record_id FROM "AuditLog"
> WHERE table_name = 'OrderReport' AND after_value->>'date' = '2026-08-06' LIMIT 1;
> ```
> If `after_value` is `text` rather than `jsonb`, revert the three `.eq('after_value->>date', …)` filters
> and keep the in-memory filtering until 3.1 lands.
> Also consider: `CREATE INDEX ON "AuditLog" ((after_value->>'date')) WHERE table_name = 'OrderReport';`

**Deliberately deferred — the fail-open early returns in `verifyOrderingTaskCompleteness`**
(`checklist-engine.ts:1093,1101,1113`) still return `{ allowed: true }` when the shift, the parsed category
name, or the category lookup comes back empty. These are **blocked on 3.3**: until the checklist item carries
a real `order_category_id`, tightening them would block legitimate tasks whose text does not start with
`"Order "`. Fix them in the same change as 3.3.

### ✅ Batch 6 — deploy-risk removal + Phase 4 (shipped)

`pnpm test` → **141 tests, 9 files, all passing.** Typecheck clean.

| Task | Change |
|---|---|
| **Deploy blocker removed** | New `fetchOrderReports()` in `order-guide-engine.ts`. Tries the SQL JSONB date filter; if the database rejects it, falls back to fetching and filtering in memory. All three call sites use it. **Batch 5 is now safe to deploy without verifying preflight section A.** |
| 4.2 | Timesheet day boundaries now use `getDateInTimezone`; times written via `getTimeInTimezone` instead of `.toTimeString()`; evening-rate overlap uses business-local hours; date iterators use UTC accessors so they cannot drift on a non-UTC host. |
| 4.3 | `getShiftChecklistProgress` no longer produces `NaN` from an unexpected status value. |

New `lib/__tests__/timesheet-engine.test.ts` (5 tests). Each is a genuine regression test — all five fail
against the pre-fix code. Plus 2 new fallback tests in `order-guide-engine.test.ts`.

**Why the fallback rather than the manual check:** the JSONB accessor was unverified and sat behind a
FAIL-CLOSED gate — if `after_value` were not `jsonb`, every employee in the business would have been blocked
from clocking out. With migrations deferred, relying on a deferred manual check was the wrong dependency.
The code now degrades to the slower-but-correct path and logs a warning instead.

> Preflight section A is still worth running — the fast path is materially cheaper — but it is **no longer
> a deploy blocker**.

### ✅ Batch 7 — Phase 5 (shipped)

`pnpm test` → **141 tests, 9 files, all passing.** Typecheck clean.

#### 🚨 5.2 — CRITICAL: unauthenticated self-registration into a live business

`POST /api/employees/join` accepted **any** non-empty `join_code` and created an **active** employee account.

- The code carried a `// 1. Validate Join Code` comment above a query that **never referenced `join_code`** —
  it just did `Business … .limit(1).single()`.
- Codes from `/api/employees/invite` were never persisted either
  (*"Real implementation would save this to the DB"*, `invite/route.ts:40`), so there was nothing to check against.
- **No auth guard.** `proxy.ts`/middleware only protects the `/owner` `/manager` `/supervisor` `/employee`
  **page** routes — `/api/employees/join` is not covered.
- Records were created `status: 'active'` immediately.

**Impact:** any anonymous caller could POST arbitrary JSON and receive a working login with employee access
to rosters, attendance, colleagues' shift data, ordering and compliance records. In a multi-tenant
deployment every self-registration also landed in whichever business sorted first — the wrong tenant.

**Fix (stopgap, no migration):**
- `join_code` validated against `EMPLOYEE_JOIN_CODE`, constant-time compared, **failing closed when unset**
- refuses to guess the tenant when more than one `Business` row exists
- `/api/employees/invite` now returns the *configured* code instead of an unstored `Math.random()` value

> **⚠️ ACTION REQUIRED:** self-registration now returns **503 until `EMPLOYEE_JOIN_CODE` is set**. Either set
> it (and share that code with staff) or leave it unset and invite staff by email. Rotating the env var
> revokes the old code.
>
> **Proper fix, still owed:** a per-business `join_code` column with an expiry. Deployment-wide secrets do
> not work once you have more than one tenant — which is why the multi-business case refuses outright
> rather than degrading quietly.

#### 5.1 — cached privilege invalidation

`getAuthUser()` serves `role` / `business_id` / `can_order_liquor` from auth metadata to avoid a DB
round-trip, and that cache had no invalidation path. Existing `updateUserById` calls only synced **email**.

- New `syncUserMetadata(userId)` in `lib/auth.ts` — re-reads authoritative rows via the admin client and
  merges them into auth metadata. Handles demotion out of the `User` table back to plain employee.
- Wired into `PATCH /api/employees/[id]` whenever `role` or `can_order_liquor` changes.
- Failure is surfaced in the response message rather than swallowed: the privilege change is already
  committed, so the operator needs to know the user keeps old access until it is rewritten.

#### Audit sweep

Checked every mutating API route for a missing auth guard. `employees/join` was the only real gap;
`profile`, `checkout`, `stripe/*`, `kiosk/authorize` and `onboarding/complete` all authenticate via
`supabase.auth.getUser()` directly rather than `requireRole`.

### ✅ Batch 8 — Phase 6 (shipped) — **all code-only work is now complete**

`pnpm test` → **152 tests, 10 files, all passing.** Typecheck clean.

| Task | Change |
|---|---|
| 6.3 | **DST bug fixed.** `createBusinessTimestamp` now measures the UTC offset twice — once at the naive instant, then again at the candidate — and corrects when they differ. That is exactly the DST-boundary case. `BUG(6.3)` test inverted; 3 further boundary tests added. |
| 6.4 | `ShiftType` widened to `'morning' \| 'day' \| 'afternoon' \| 'evening' \| 'night'`. `getShiftTypeFromTime` returns `'day'`/`'night'` and the live roster pages write them, so the **type** was wrong, not the runtime. The test now asserts every half-hour of the day maps inside the union. |
| 6.1 | New `lib/__tests__/checklist-copy.test.ts` (8 tests) for `copyTemplateTasksToShift` — the origin of every ordering task. |
| 6.2 | Reference pattern recorded below. |

**Why 6.1 targets `copyTemplateTasksToShift`:** it is the head of the ordering enforcement chain.

```
copyTemplateTasksToShift  → task created is_required: true, status: 'pending'
validateClockOutChecklist → blocks clock-out while any required task is pending
verifyOrderingTaskCompleteness → gates marking it done without an order report
```

If the `is_required` / `pending` defaults ever regress, ordering enforcement stops silently — no error,
no alert, just staff clocking out with nothing ordered. Those two properties are now pinned by test, along
with the role restrictions (owner/manager-only categories) and the `[category_id:…]` marker that
migration 002's backfill depends on.

#### 6.2 — reference pattern for tenant scoping

`app/api/rosters/copy-shifts/route.ts` is the canonical example: every query carries
`.eq('business_id', authUser.business_id)`. Measure new routes against it. Where an id arrives from the
request body or params, use `assertBelongsToBusiness` / `assertAllBelongToBusiness` from `lib/tenant.ts`
**before** it reaches an admin client. The compliance IDORs in Batch 1 are what happens otherwise.

---

## Remaining work

Everything that can be done without touching the database is **complete**. What is left:

| Item | Blocker |
|---|---|
| 3.1 / 3.2 — `OrderReport` table + rewrite reads | migration `001` |
| 3.3 — `order_category_id` FK + tighten fail-open returns | migration `002` |
| 3.4 — shift-scoped order tasks | migration `003` |
| Per-business join codes (replaces the `EMPLOYEE_JOIN_CODE` stopgap) | new migration |
| 0.5 — document RLS posture per table | needs database access |
| `lib/audit.ts:45` swallows its error — order confirmations can silently fail to record | best fixed alongside `001` |

### ⏭️ Remaining Phase 3 — DEFERRED TO LAST (needs database migrations)

| | Task | Migration |
|---|---|---|
| 3.1 | Create `OrderReport` table + backfill from `AuditLog` | new table |
| 3.2 | Rewrite the 3 call sites against it | — |
| 3.3 | Add `order_category_id` to `ShiftChecklistItem`, populate in `copyTemplateTasksToShift`, join on it (+ tighten the fail-open returns above) | new column |
| 3.4 | Stamp real `shift_id` in `generateDailyOrderTasks`; backfill existing `shift_id IS NULL` rows; revisit the `(business_id, item_id, order_date)` unique constraint, which will collide once two shifts a day cover one item | data + constraint |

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

### 3.4 Fix the inconsistent clock-out gate — **DECIDED: shift-scoped** · ⬇️ PRIORITY LOWERED
> **Correction.** An earlier reading of this called `validateOrderCompletion` the ordering gate and
> concluded enforcement was absent. It is not. Ordering tasks are created as `is_required: true` /
> `pending` (`checklist-engine.ts:250`), so `validateClockOutChecklist` blocks clock-out until the task is
> ticked, and ticking it runs `verifyOrderingTaskCompleteness`, which demands an OrderReport.
> **Employees who have not ordered are already blocked today.**
>
> `validateOrderCompletion` is a redundant second gate. Fixing it is consistency work, not a safety fix —
> and it will NOT produce a wave of newly-blocked staff. The real bypass is the task-text matching that
> **3.3** fixes; see the correction section in `migrations/README.md`.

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
