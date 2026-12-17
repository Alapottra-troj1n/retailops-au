# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Mobile-first web app, installable as a PWA (`public/manifest.json`, service worker, install prompt on the landing page). Staff use it on phones; owners and managers also use desktop. There is also a tablet/wall-mounted **visitor kiosk** surface (`/kiosk`) that runs on a shared device with no personal login.

## Users

**Primary: owner-operators of small Australian venues** — cafés, bars, and IGA-style independent supermarkets. The owner signs up, registers the business (ABN, state), pays, invites staff, and is the final approver for anything a manager cannot decide (a manager's own leave, roles, payroll, settings, billing). Owners are not on the floor all day; they check dashboards, approvals, payroll and reports.

**Managers** run the floor day to day on the same app: build and publish the roster, approve leave and shift swaps, handle timesheets and attendance, place the daily stock order, complete compliance logs and task checklists, and manage the team list. Managers are also employees (they have shifts of their own).

**Employees** (mostly casual staff) use it almost entirely on a phone, in short bursts: see their shifts, swap or hand off a shift, clock in and out, request leave with a certificate, submit availability, tick off their checklist tasks. A **supervisor** role and owner-defined **custom roles** (a permission matrix over the modules) sit between manager and employee.

**Visitors and contractors** sign in on the kiosk; they are not users of the app.

## Product Purpose

One app that covers both the workforce side of a small venue (roster, hours, leave, pay) and the operational side (daily ordering, compliance logs, opening/closing checklists, visitor register), so a small venue does not need a separate tool for each. It exists to replace spreadsheets and paper logs, reduce missed orders and missed compliance entries, and get staff paid correctly under Australian rules.

Success looks like: the roster is published and staff know their shifts; hours flow from clock-in to timesheet to pay with correct penalty rates; leave is requested with the right evidence and decided quickly; the daily order and the compliance logs get done on the day without the manager chasing anyone; the owner can see labour cost against takings.

## Positioning

**Rostering and operations in one, priced for small venues.** A rostering/attendance/leave tool that also runs the store's day (category-based order guides with min/max logic, configurable compliance log templates that replace paper, task checklists tied to the roster, a visitor kiosk) — so the venue needs nothing else. Neighbouring rostering products stop at the roster and the timesheet.

Confirmed by the owner. Australian pay handling (state-aware public holidays, Saturday/Sunday/public-holiday multipliers, leave balances, Xero payroll sync) is real capability but is a supporting claim, not the headline.

## Operating Context

- Australian businesses only: ABN validated with the ATO checksum, state chosen from the eight states/territories, public holidays synced per state, TFN/ABN on employee records, Xero as the payroll destination.
- A venue's day: roster generated from templates → shifts assigned → the assigned employee's checklist screen for that shift carries task items, order items (from the order guide) and compliance logs → completion is reviewed. Workflow documented in `Compliance_Log_Engine_Requirements.md` and `Category_Based_Product_Order_Guide_Requirements.md`.
- Ordering is category-first: staff choose an order category and see only its products; grocery and liquor start with key items only (an explicit business rule — do not try to manage every product manually). Supplier credentials must stay hidden from staff.
- Leave: some leave types require a supporting document (medical certificate); managers/owners review it before approving. Managers' own leave must be approved by an owner; nobody approves their own.
- Attendance: staff clock in and out **only on the shared kiosk**, with a per-employee PIN; there is no in-app clock button. Managers can correct entries with a reason and audit trail. Clock-out is refused while required shift tasks are unfinished, and the kiosk says why.
- End of shift, takings: the POS prints a **shift report docket** (cash and EFTPOS sales, opening float, safe drop, cash in drawer, GST, security transactions), and the clerk keeps a separate **SAFE DROP slip**. The safe drop should take out every cash sale so the drawer goes back to its **opening float**. A gap of the owner's mismatch limit or more (default $2.00, set in Settings) is a finding the owner must hear about. Where the owner adds a **Sales Entry task** to the shift, the person on it photographs the docket and slip (one photo or several), and cannot clock out until the figures are submitted.
- Docket photos are read by AI (Claude Sonnet via OpenRouter, Opus as the backup when Sonnet cannot read one). The reading is a draft: staff always check and correct the figures before submitting, and the docket's own arithmetic, not the model's confidence, decides what is flagged.
- Multi-tenant: every row is scoped to a business; owners can impersonate a staff member read-only to see what they see.
- Environment: staff on phones, often mid-shift, one-handed; managers on phone or a back-office desktop; kiosk on a shared tablet.

## Capabilities and Constraints

Modules (from `lib/permissions/modules.ts`): Dashboard, Employees, Roster, My Shifts, Availability, Attendance, Timesheets, Leave, Approvals, Payroll, Sales, Analytics, Task Management (checklists), Compliance, Visitor Log, Order Management, Orders, Audit Log (owner only), Settings (owner only: business, billing, integrations, roles).

**In real use today (confirmed):** Roster, Checklist/Task Management, Compliance, Order Guide/Orders, Attendance, Employees, Sales (shift takings and the Sales Entry task; confirmed by the owner 2026-10-31). **Not yet relied on by real users:** Payroll, Timesheets, Leave, Analytics, Xero sync, Billing — these exist and are being remediated (`REMEDIATION_PLAN.md`) but design and copy must not present them as battle-tested.

Technical constraints future work must respect:
- Next.js 15 / React 19 app router, Supabase (Postgres + Auth + Storage), TanStack Query, Tailwind v4, Radix-based `components/ui`, Stripe billing, Xero OAuth. Tests with Vitest.
- Authorisation claims live in Supabase `app_metadata`; RLS depends on them. Pages under `/owner`, `/manager`, `/supervisor`, `/employee` are gated by middleware; an owner may browse `/manager/*` pages.
- Server-rendered pages must not read the clock or browser storage during render (hydration).
- Dialogs on phones are bottom sheets (`variant="sheet"`) with shared header/body/footer.
- Owner and manager pages are frequently twin copies (roster, leave, team/employees); a change to one usually belongs on both.
- Currency AUD; dates displayed `en-AU`; business timezone drives all date logic (default Australia/Sydney).

Undecided / open: whether owners should be redirected from `/manager/*` twins to their own pages; a per-business join code UI is present but self-registration is secondary to email invitation.

## Brand Commitments

- Product name as shipped: **RetailOps AU** (renamed from "AU Payroll" on 2026-12-11; one form everywhere, no long form); the mark is a shop awning over a tick (`components/brand/logo.tsx`). The building company is Bevarlabs (repo path); the product is not branded Bevarlabs in the UI.
- Voice in the shipped UI: plain, direct, second person, Australian English (rostered, casual, takings, docket). Copy explains consequences ("Approving will reassign this shift…").
- Existing assets: PWA icons at `public/icons/icon-192x192.png` and `icon-512x512.png`; Inter served locally. No logo file beyond the icons.
- No binding aesthetic direction was given during init.

## Evidence on Hand

- Landing page (`app/page.tsx`) states **500+ businesses, 10k+ employees, 50k+ payrolls run**. The owner confirms these figures are real and may be cited. Note for future work: the connected database holds far fewer businesses, so this environment cannot demonstrate them — cite, do not screenshot.
- Landing page shows a **Business Plan at $4** (per-unit basis stated on the page). The owner did not confirm this as the current offer during init — treat as unconfirmed and check before restating it.
- No testimonials, case studies, press or customer logos exist in the repo. Do not invent any.
- Real product artefacts usable as content: module descriptions in `lib/permissions/modules.ts`; requirements documents for ordering and compliance; API reference in `API_DOCUMENTATION.md`.
- Live business data exists in the connected Supabase project (real venues and staff). It is private and must not appear in design assets.

## Product Principles

1. **The day gets done on a phone.** Every staff-facing task must be completable one-handed, mid-shift, in under a minute; anything that needs a desktop is a manager or owner task.
2. **One app, not one more app.** Operations (ordering, compliance, checklists, visitors) are first-class beside the roster, never bolted-on admin screens.
3. **Correct under Australian rules, visibly.** Penalty rates, public holidays, leave balances and evidence rules are enforced by the system and shown to the person deciding, not left to memory.
4. **Nothing decided blind.** A reviewer sees the certificate, the roster impact, the balance, and who is asking before Approve is reachable.
5. **Owners trust it because it is auditable.** Privileged changes leave a trail; impersonation is read-only; tenants are isolated.

## Accessibility & Inclusion

**Target standard: WCAG 2.2 AA** (set by the owner 2026-10-31). Future work checks text contrast (4.5:1 body, 3:1 large text and UI parts), visible keyboard focus, target size, labels and error messages against it.

Practical requirements already established: large tap targets and bottom-sheet dialogs for phone use, kiosk typography that steps down for small screens, and staff who may not be confident readers of English (short labels, icons with text).
