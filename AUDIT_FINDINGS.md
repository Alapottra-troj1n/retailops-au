# Audit Findings — open, untriaged

Found by a full-codebase analysis on **2026-09-09**. Nothing here has been fixed, and nothing here
has been triaged or accepted by the team yet — this is a to-do list, not a record of work done.
For the ledger of *completed* remediation work see `REMEDIATION_PLAN.md`.

Same convention as the remediation plan: **What → Where → Why → Verify**.

Each finding carries how strongly it is established:

- **Confirmed** — read in the source (and, where stated, checked against the live database).
- **Reported** — surfaced by analysis, consistent with the code read, but not independently re-derived.

Scope note: `REMEDIATION_PLAN.md` deliberately covers only the six live modules. This file is not
scoped that way — it includes Payroll, Billing, Xero and cron findings.

---

## 🚨 1 — The attendance kiosk has no PIN (Confirmed, incl. live DB)

**What.** `PRODUCT.md` states staff "clock in/out with a per-employee kiosk PIN". No PIN exists
anywhere in the system. Identity at the kiosk is an employee number alone, and the route
auto-expands a bare 4-digit entry (`/^\d{4}$/` → `ACME0001`). Anyone standing at the shared tablet
can clock any colleague in or out.

**Where.** `app/api/attendance/kiosk/route.ts` — the docstring at :24 documents `"pin": "1234"` in
the request body; `pin` appears **only in that comment**. `validateRequiredFields(body, ['employee_id'])`
at :48 does not even require it, and the destructure at :51 takes only `employee_id` and `device_info`.

**Why it matters.** Attendance is the input to timesheets, which are the input to pay. An
unauthenticated clock-in is a payable hour. It also undermines the kiosk as an attendance record
for any dispute.

**Verify.** Four independent checks, all negative:
- no `pin` read in `app/api/attendance/kiosk/route.ts` (only the two comment lines);
- no `pin` field in `types/database.ts`;
- no PIN input anywhere under `app/kiosk`;
- live database — `information_schema.columns` for `public.Employee` matching `%pin%`/`%passcode%`/`%code%`
  returns only `postcode`.

**Decision needed.** Either implement a PIN (needs a migration + hashing + the kiosk UI), or correct
`PRODUCT.md` and any customer-facing copy so it stops claiming a control that does not exist.

---

## 🚨 2 — Kiosk device tokens are signed with a publicly-readable key (Confirmed)

**What.** The kiosk device JWT falls back to signing with the Supabase **anon key** — a value shipped
to every browser — and then to a hardcoded literal:

```ts
// lib/kiosk-auth.ts:4
const secretKey = process.env.KIOSK_SECRET_KEY
    || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY   // public
    || 'default-insecure-key';                     // hardcoded
```

`KIOSK_SECRET_KEY` is **not set** in `.env.local`, so the fallback is live in this environment.

**Where.** `lib/kiosk-auth.ts:4-13`. Tokens are HS256, carry `{business_id}` as their only claim, and
`.setExpirationTime('10y')`.

**Why it matters.** The token is the sole authenticator for `POST /api/attendance/kiosk`, which runs on
`createAdminClient()` with RLS bypassed and takes its tenant **from the token payload**. Anyone able to
read the public anon key can mint a valid kiosk token for **any** `business_id`. Combined with finding 1,
that is unauthenticated cross-tenant attendance writes.

**Verify.** `lib/kiosk-auth.ts:4`; variable names in `.env.local` (no `KIOSK_SECRET_KEY`);
`app/api/attendance/kiosk/route.ts:32,42-45,86-88`.

**Fix sketch.** Require `KIOSK_SECRET_KEY` and fail closed when absent (the pattern `lib/cron-auth.ts`
already uses — missing secret → 503, never a bypass). Shorten the expiry and add device revocation.

---

## 🚨 3 — The nightly timesheet cron can silently overwrite manager approvals (Confirmed)

**What.** `/api/timesheets/generate` carefully refuses to touch approved timesheets — it builds a
paginated `employee|date` lock set that **fails closed** on a read error. This was the fix logged as
`🚨 7.8 — regenerating timesheets destroyed manager approvals`. The cron route implements none of it.

**Where.** `app/api/cron/generate-timesheets/route.ts:44-46`:

```ts
const { error } = await supabase
    .from('TimeSheet')
    .upsert(timesheets, { onConflict: 'employee_id,date' });
```

No approved-status filter, no lock set. Compare `app/api/timesheets/generate` (the guarded path).

**Why it matters.** The upsert rewrites `status`, `approved_by` and `approved_at`. A timesheet approved
for yesterday can be regenerated overnight back to `pending`, discarding the approval — reopening
exactly the defect Phase 7 closed, through the door nobody re-checked.

**Secondary defect in the same route.** "Yesterday" is derived from `new Date().toISOString()` (:28-30),
i.e. **UTC**, and applied to every business regardless of its timezone. Every other date-sensitive path
in this codebase resolves the business timezone first (`lib/timezone-utils.ts`); this one does not.

**Verify.** Read both routes side by side. Also note `if (!error) totalGenerated += …` at :48 — a failed
write is counted as nothing rather than reported, so the job reports success either way.

---

## 🚨 4 — Impersonation is never audited as *stopped* (Confirmed)

**What.** Every impersonation session is written to the audit log as started and **never** as ended.
The `logAudit` call in the stop route is unreachable code.

**Where.** `app/api/impersonate/stop/route.ts:19` calls `requireRole('owner')` while the impersonation
cookie is still set — it is not cleared until :27.

**Why it is always unreachable.** `getAuthUser()` deliberately returns the *target* user whenever that
cookie is present (`lib/auth.ts:147-181`). And `app/api/impersonate/start/route.ts:83-103` can only ever
produce a `targetRole` of `manager`, `supervisor`, `custom` or `employee` — anything else returns
403 `'Cannot impersonate this role'` at :100. So the target is **never** an owner,
`requireRole('owner')` **always** returns null, the handler always takes the 401 branch at :20-24,
and the `logAudit` at :30-45 never runs.

**Why it matters.** Impersonation ends correctly and the client never notices (`use-exit-impersonation`
redirects in a `finally`), so this is invisible in use. But it breaks the audit trail in a product whose
stated principle is *"Owners trust it because it is auditable"* — sessions appear permanently open.

**Fix sketch.** Resolve the *real* user rather than the effective one, the way `lib/auth.ts:153` does
(`readAuthClaims` on `supabase.auth.getUser()`), then audit and clear.

**Related, worth deciding on separately.** While impersonating, `lib/supabase/server.ts:60-93` makes every
`createClient()` return a Proxy over the **admin** client with `.auth` swapped back. RLS is off for the
whole session; only the proxy-level write guard and hand-written `business_id` filters remain. Migration
030's header already calls this out as *"impersonation is not a faithful preview of a custom role."*

---

## ⚠ 5 — No cron schedule exists in the repository (Confirmed absent / Reported cadence)

**What.** Six scheduled jobs exist under `app/api/cron/`. There is **no `vercel.json`** anywhere and no
cron configuration in `next.config.ts`. Cadences survive only as prose in route doc-comments
("runs every 30 minutes", "suggested cadence: hourly").

**Where.** `app/api/cron/{generate-timesheets, sync-holidays, shift-reminders, order-cutoff-reminder,
compliance-overdue, cleanup-proofs}`.

**Why it matters.** Nothing in the repo proves these run at all, and `REMEDIATION_PLAN.md` already
concedes *"⚠ Unverified — cron scheduling lives outside this repository."* Two of them are load-bearing
for correctness: `sync-holidays` feeds the public-holiday table that decides the 2.5× multiplier, and a
missing row there is a silent ~60% underpayment for everyone who worked the day.

**Also.** Method mismatch — Vercel Cron issues `GET`, but `order-cutoff-reminder`, `compliance-overdue`
and `cleanup-proofs` export **POST only**. If they are wired to Vercel Cron they are not running.

**Verify.** Confirm the actual trigger (Vercel dashboard / `pg_cron` / external pinger) and record it in
the repo. Then check `PublicHoliday` has rows for the current and next year for **every** business.

---

## ⚠ 6 — Billing is fully wired but unconditionally ungated (Confirmed)

**What.** Subscription enforcement is bypassed for every authenticated owner/manager.

**Where.** `app/owner/SubscriptionGuard.tsx:66-70`:

```ts
// --- SUBSCRIPTION CHECK FUNCTIONALITIES DISABLED INDEFINITELY ---
if (isMounted) setStatus('active');
return;
/* ...~80 lines of subscription + 10-day-trial logic, commented out... */
```

`const TRIAL_DAYS = 10;` is commented out at :7.

**Why it matters.** The Stripe webhook writes the `Subscriptions` table and **nothing reads it**. Whether
this is intentional (free while onboarding early venues) or drift, it should be a recorded decision rather
than a commented-out block, because the surrounding states (`subscription_expired`, `trial_expired`) are
still rendered and imply a control that is off.

**Related billing findings (Reported).** `app/api/checkout/route.ts` is a dead duplicate of
`/api/stripe/checkout` that omits `metadata.business_id`, so its webhook events would be silently dropped;
the webhook handles only four subscription events and no `invoice.payment_failed`; it swallows errors and
always returns 200, so Stripe never retries a failed upsert; `lib/subscription.ts` is a 0-byte file.

---

## ⚠ 7 — Liquor ordering restriction keys on a substring of the category name (Reported)

**What.** The control that stops staff ordering liquor is `categoryName.toLowerCase().includes('liquor')`
plus `User.can_order_liquor`. Renaming "Liquor Key Items" to "Bottle Shop" or "Cellar" silently removes
the restriction — no error, no warning.

**Where.** `app/api/daily-orders/route.ts:389`, and re-applied in
`app/api/cron/order-cutoff-reminder/route.ts:211`.

**Why it matters.** It is a licensing control implemented as a string match, and it fails open on a rename
an owner is free to make from the UI.

**Fix sketch.** A typed `is_restricted` / `requires_liquor_permission` flag on `OrderCategory`, backfilled
from the current name match.

---

## ⚠ 8 — Xero sync would underpay anyone with an evening rate (Reported)

**What.** `EmployeeRateHistory.evening_rate` has no corresponding `Rate_types` enum member, so evening
hours are pushed to Xero at the day's ordinary rate.

**Where.** Documented in `lib/xero.ts` (sync-employees header comment, ~:42-48).
`MAPPABLE_RATE_TYPES` is `['weekday','saturday','sunday','public Holiday']` (`lib/xero.ts:24-29`) — the
Postgres enum has no `evening` member either (`types/database.ts:32-39`).

**Why it matters.** Locally the evening loading is paid (`priceIntervals` applies
`max(evening_rate, dayRate)`); through Xero it is not. The two paths disagree about the same hours, and
the disagreement is in the direction of underpayment.

**Note.** Low urgency *today* — `XeroTimesheetSync` has 0 rows, so no payroll has been pushed yet. It
becomes urgent the moment the Xero path is used for real.

---

## 📋 9 — Smaller items (Reported)

| Item | Where | Note |
|---|---|---|
| No security headers at all | `next.config.ts` | No CSP, HSTS, X-Frame-Options. `headers()` is not defined. |
| Xero tokens stored in plaintext | `XeroConfig` table | Access + refresh tokens, unencrypted columns. |
| `XeroClient` is a cross-tenant singleton | `lib/xero.ts:74-114` | Module-level instance whose token set is mutated per request; also a fixed non-random OAuth `state`. |
| Duplicate POST disconnect handler | `app/api/xero/status/route.ts:41-58` | Shadows the real `/api/xero/disconnect`. |
| `app/api/payroller/*` | — | Two empty directories; referenced only by `lib/permissions/modules.ts:182`. |
| `reactStrictMode: false` | `next.config.ts:36` | Disables React 19's double-render safety net app-wide (reason given: dnd breaks in dev). |
| Misspelled live columns | schema | `Business.labour_theshold_max` (missing `r`), `EmployeeRateHistory.created_bv`. |
| `lib/tenant.ts` has 2 adopters | — | ~50 route files use the admin client with hand-written `business_id` filters instead. |
| 28 route files gate on bare `getAuthUser()` | — | No module check; a `custom` role reaches them by being authenticated. |
| Debug logging in a hot path | `lib/attendance-grouper.ts:96` | `console.log('[GROUPER] …')` per employee, per call. |
| ~~`checkLeaveConflicts` fails open~~ **Fixed 2026-09-10** | `lib/leave-logic.ts` | Both leave/shift checks now throw on a failed read and callers answer 503. Matching draft shifts is now *intentional* under leave policy B (see `LEAVE_REPORT.md` §6) — the reviewer sees them and releases them on approval. |
| Half-applied shift swap reachable | `app/api/shifts/swaps/[id]` | The second shift's update failing is only `console.error`'d. |

---

## ✅ Not a defect — confirmed intentional

Recorded so they are not "fixed" by mistake later:

- **`PayrollLine.net_pay` equals gross.** PAYG and superannuation are deliberately out of scope; tax is
  Xero's job. `lib/payroll-engine.ts:315-331` states it, and `migrations/010` says the migration adds no
  tax calculation. **But** the same comment instructs: *"Anything DISPLAYING this figure must label it
  gross."* → **worth a check that the payroll UI actually does.**
- **No overtime multiplier.** "Overtime" here is `actual − rostered`, relabelled `'Over Rostered Hours'`,
  paid at ordinary rates. There is no ordinary-hours threshold by design.
- **Sales reconciliation is checked in app code, not as DB constraints.** Deliberate — see the `ShiftSale`
  table comment: a mismatch should surface as a warning on a real row, not a rejected insert.
- **Compliance template `frequency` / `shift_type` were dropped** (migrations 032/033) as a duplicate of
  the schedule Task Management already owns.
