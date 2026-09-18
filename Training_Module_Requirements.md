# Training Module — Developer Requirements (Feature Specification)

Status: **proposal, not yet built.** Written 2026-09-17 against the codebase as of commit `0eab0f8`.
Companion to `Compliance_Log_Engine_Requirements.md` and `Category_Based_Product_Order_Guide_Requirements.md`,
and written so it can be implemented the way those modules were — one module-registry entry, twin
owner/manager pages over a shared hub component, additive migrations, service-role API routes scoped by
`business_id`.

## 1. Objective

Give a venue one place to **assign, deliver and prove** staff training — inductions, food safety, WHS,
RSA refreshers, equipment sign-offs — instead of a folder of PDFs and a spreadsheet of who has read what.

A manager builds a course (a document, a video link, or written instructions, optionally with a short
quiz), assigns it to people or to everyone in a role, and sees a matrix of who has completed it and when
it lapses. An employee opens it on their phone, reads or watches, answers the quiz, ticks the
acknowledgement, signs, and is done in a few minutes. The completion is a **record** — snapshot of the
course, score, signature, timestamp — that survives edits to the course and can be shown to an auditor.

This follows product principle 5 in `PRODUCT.md`: *owners trust it because it is auditable*. Training
completion is evidence, so it gets a real table, never `AuditLog`.

## 2. Scope and assumptions

The request was "a new training module". These are the interpretations this spec makes; change them
before build if they are wrong.

| Assumption | Why |
|---|---|
| Training is **assigned to staff and completed by staff**, not scheduled on the roster. | Compliance logs are done *on a shift*; training is done *once per period* per person. Rostering it would force a shift onto something that happens on the bus home. |
| v1 content is **a document upload, an external/video link, or rich text** — not an in-app video player or SCORM. | Small venues have a PDF and a YouTube link. Anything more is a different product. |
| A course can carry an **optional multiple-choice quiz** with a pass mark. | Enough to prove comprehension for food-safety and WHS inductions; no free-text marking. |
| A completion can **expire** (`valid_for_days`) and be **re-assigned automatically**. | RSA/food-safety refreshers are periodic. Expiry is what makes a training register useful to an auditor. |
| Attaching a course to a **shift checklist item** is Phase 2 (§12). | It is the natural next step and the checklist engine already has an item-type slot for it, but v1 is useful without it. |
| Existing `Certificate` records (`types/database.ts` → `Certificate`, `/api/upload/certificate`) stay as they are. | Certificates are externally-issued documents; training completions are internally-issued. Linking them is Phase 2 (§12). |

Out of scope for v1: SCORM/LMS import, in-app video hosting, free-text quiz marking, training cost /
paid-time tracking, a public training catalogue.

## 3. What already exists (touchpoints)

Nothing in the system is "training" today (`grep -ri training` hits only pay-rate fields and the Xero
sync). The module will be assembled from pieces that already exist:

| Need | Existing piece | Where |
|---|---|---|
| Module permissions, nav, page gate, API gate | Module registry | `lib/permissions/modules.ts` → `MODULES`, `MODULES_BY_GROUP` |
| Sidebar / mobile nav grouping | Nav registry | `lib/nav/groups.ts` → `NAV`, `CUSTOM_GROUPS` |
| Route authz (built-in and custom roles) | `requirePermission(mod, need, ...roles)` | `lib/permissions/index.ts` |
| Tenant isolation on service-role client | `assertBelongsToBusiness`, `assertAllBelongToBusiness` | `lib/tenant.ts` |
| Response envelope, required-field check | `successResponse`, `errorResponse`, `validateRequiredFields` | `lib/api-helpers.ts` |
| Signature capture | `SignaturePad` component; `compliance-signature` bucket | `components/ui/signature-pad.tsx`, `lib/storage.ts` |
| File uploads | `uploadBuffer(bucket, …)`; `StorageBucket` union | `lib/storage.ts` |
| Business-local dates | `getDateInTimezone`, `getBusinessTimezone` | `lib/timezone-utils.ts`, `lib/auth.ts` |
| Notifications + push + email | `createNotification`, `NotificationType` | `lib/notifications.ts` |
| Notification deep links | `getNotificationRoute` | `lib/notification-routes.ts` |
| Owner/manager notification toggles | `components/settings/notification-settings.tsx` | (+ `Business.notify_managers_*`, migration 035) |
| Cron jobs | `assertCronRequest` | `lib/cron-auth.ts`, `app/api/cron/*` |
| Audit trail (best-effort) | `logAudit` | `lib/audit.ts` |
| Hub pattern (one component, thin per-role pages, `?tab=` in URL) | `ComplianceHub` | `components/compliance/compliance-hub.tsx` |
| Employee-facing shared view with role prop | `VisitorLogView` | `components/visitor/visitor-log-view.tsx` |
| Client permission flags for buttons | `useModulePermissions(mod)` | `hooks/use-permissions.ts` |
| Checklist item types (`task` / `order` / `compliance_log`) | `ChecklistTemplateItem.item_type` | `types/database.ts:598`, `lib/checklist-engine.ts` |

## 4. End-to-end flow

```mermaid
graph TD
    MB[Manager builds course] --> CT[TrainingCourse]
    CT --> AS[Assign: to people / to a role / auto on join]
    AS --> TA[TrainingAssignment  due_date]
    TA --> N1[TRAINING_ASSIGNED notification]
    TA --> EP[Employee: /employee/training]
    EP --> CV[Content viewer  doc / link / text]
    CV --> QZ{Quiz?}
    QZ -->|pass| ACK[Acknowledge + sign]
    QZ -->|fail| RETRY[Retry  attempts logged]
    QZ -->|no quiz| ACK
    ACK --> TR[TrainingRecord  snapshot, score, signature]
    TR --> N2[TRAINING_COMPLETED to owner/manager]
    TR --> MX[Manager: matrix + reports]
    TR --> EXP{valid_for_days?}
    EXP -->|30 days before| N3[TRAINING_DUE_SOON  cron]
    EXP -->|lapsed| RA[Cron re-assigns  TRAINING_EXPIRED]
    RA --> TA
```

## 5. Screens

### 5.1 Owner and manager — `/owner/training`, `/manager/training`

One `TrainingHub` component (`components/training/training-hub.tsx`) with a `role` prop and two thin
page shells, exactly as `ComplianceHub` is done. The active tab lives in `?tab=` so notifications can
deep-link to it.

| Tab | Purpose |
|---|---|
| **Courses** (`?tab=courses`) | List active courses (archived behind a toggle). Create / edit / archive. Shows per-course completion count `12 / 18 staff`. |
| **Matrix** (`?tab=matrix`) | Employees × courses grid. Each cell is a status chip: not assigned · assigned · overdue · completed (with expiry date) · expired · waived. Tap a cell to assign, waive, or open the record. This is the screen an auditor is shown. |
| **Records** (`?tab=records`) | Filterable list of `TrainingRecord`s (employee, course, date range, status). Row opens a detail dialog: snapshot of the course, quiz answers, signature image. CSV export. |

**Course editor** — `/owner/training/courses/create`, `/owner/training/courses/[id]/edit` (and `/manager/…`
twins), matching `app/{role}/compliance/templates/…`. Fields in §6.1. Quiz builder is a simple list of
questions, each with 2–6 options and one correct answer.

**Assign dialog** — from the Courses tab or a Matrix cell. Choose *specific people* (multi-select from
`/api/employees`), or *everyone with role X*, or *everyone*. Sets a due date (defaults to
`today + course.due_within_days`). Fans out to one `TrainingAssignment` per person; people who already
hold an open assignment for that course are skipped and reported back ("3 already assigned").

Dialogs on phones are bottom sheets (`variant="sheet"`), per `PRODUCT.md`.

### 5.2 Employee — `/employee/training`

A shared `TrainingMyView` component rendered by `app/employee/training/page.tsx` **and** by
`app/manager/training/mine/page.tsx` (managers are employees too and get assigned inductions;
`My Shifts` follows the same personal-scope split in `lib/nav/groups.ts`).

* **To do** — assigned courses sorted by due date; overdue ones first, badged. Each row: title, category,
  estimated minutes, due date.
* **Done** — completed courses with completion date and, if it expires, the expiry date and a
  "renew" chip 30 days out.
* **Course runner** — full-screen on phone:
  1. Content: PDF/image opens in a new tab (or inline `<iframe>` for PDF), external link opens in a new
     tab, rich text renders inline. A "I have read / watched this" checkbox is enabled only after the
     content has been opened.
  2. Quiz (if any): one question per screen, answers locked in on Submit, score shown. On fail, allow
     retry; every attempt is stored.
  3. Acknowledgement text (course-defined, e.g. "I understand the allergen handling procedure") with a
     checkbox, and a `SignaturePad` if `requires_signature`.
  4. Submit → success state → back to the list.

One-handed, under a few minutes, no desktop needed — product principle 1.

### 5.3 Dashboard surfacing (small, optional in v1)

* Employee dashboard (`app/employee/dashboard/page.tsx`): a `MetricCard` "Training due" when count > 0,
  linking to `/employee/training`.
* Owner/manager dashboard: "Overdue training" count. Skip if `/api/dashboard` changes are not wanted
  in the first cut.

## 6. Data model

Three tables. Names follow the existing PascalCase quoted style (`"VisitorLog"`, `"ComplianceLogTemplate"`).
All ids `uuid DEFAULT gen_random_uuid()`, all rows carry `business_id` with `ON DELETE CASCADE`, all
enums are `CHECK` constraints, all tables get the standard RLS policy (§6.5).

### 6.1 `TrainingCourse`

| Column | Type | Notes |
|---|---|---|
| `course_id` | uuid PK | |
| `business_id` | uuid NOT NULL FK `Business` | |
| `title` | text NOT NULL | |
| `description` | text | Shown to staff above the content |
| `category` | text NOT NULL DEFAULT `'general'` | CHECK IN (`induction`,`food_safety`,`whs`,`rsa`,`customer_service`,`equipment`,`general`) |
| `content_type` | text NOT NULL | CHECK IN (`document`,`link`,`text`) |
| `content_url` | text | Public URL for `document` (Supabase) or `link` |
| `content_path` | text | Storage path for `document`, kept for deletion (same reason as `VisitorLog.visitor_signature_path`) |
| `content_text` | text | For `text` |
| `estimated_minutes` | int | Display only |
| `acknowledgement_text` | text NOT NULL DEFAULT `'I have completed this training and understand its contents.'` | |
| `requires_signature` | boolean NOT NULL DEFAULT false | |
| `quiz_json` | jsonb | `[{ id, question, options: string[], correct_index }]`. NULL = no quiz |
| `pass_mark` | int | 0–100. Required when `quiz_json` is set (CHECK) |
| `due_within_days` | int NOT NULL DEFAULT 14 | Default due date offset when assigning |
| `valid_for_days` | int | NULL = never expires |
| `assign_to_new_staff` | boolean NOT NULL DEFAULT false | Auto-assign when an employee joins |
| `version` | int NOT NULL DEFAULT 1 | Bumped on every edit to content/quiz; stamped into records |
| `is_active` | boolean NOT NULL DEFAULT true | Inactive = cannot be newly assigned; open assignments continue |
| `is_archived` | boolean NOT NULL DEFAULT false | Soft delete. Records are preserved |
| `created_by` | uuid FK `User` ON DELETE SET NULL | Owner/manager/custom roles all have a `User` row |
| `created_at`, `updated_at` | timestamptz | |

CHECK: exactly one of `content_url` / `content_text` is set according to `content_type`.

### 6.2 `TrainingAssignment`

| Column | Type | Notes |
|---|---|---|
| `assignment_id` | uuid PK | |
| `business_id` | uuid NOT NULL FK `Business` | |
| `course_id` | uuid NOT NULL FK `TrainingCourse` ON DELETE CASCADE | |
| `employee_id` | uuid NOT NULL FK `Employee` ON DELETE CASCADE | Matches how `Certificate` is cleaned up on employee delete (`app/api/employees/[id]/route.ts:754`) |
| `assigned_by` | uuid | **No FK** — may be a cron (NULL) or a user |
| `assigned_at` | timestamptz NOT NULL DEFAULT now() | |
| `due_date` | date NOT NULL | Business-local calendar date, computed in the engine via `getDateInTimezone` — never in SQL (see the comment on `VisitorLog.visit_date`) |
| `status` | text NOT NULL DEFAULT `'assigned'` | CHECK IN (`assigned`,`completed`,`expired`,`waived`). **`overdue` is derived** (`status='assigned' AND due_date < today`), not stored, so the cron never has to flip rows |
| `completed_record_id` | uuid FK `TrainingRecord` | Set when completed |
| `expires_on` | date | `completed_date + valid_for_days`; NULL if never |
| `waived_by`, `waived_at`, `waive_reason` | uuid / timestamptz / text | CHECK: `status <> 'waived' OR (waived_at IS NOT NULL AND waive_reason IS NOT NULL)` |
| `source` | text NOT NULL DEFAULT `'manual'` | CHECK IN (`manual`,`role_fanout`,`new_staff`,`renewal`) |
| `created_at`, `updated_at` | timestamptz | |

Partial unique index: **one open assignment per person per course** —
`UNIQUE (course_id, employee_id) WHERE status = 'assigned'`. Renewals create a new row once the previous
one is `expired`, so history is kept.

### 6.3 `TrainingRecord` — the evidence

| Column | Type | Notes |
|---|---|---|
| `record_id` | uuid PK | |
| `business_id` | uuid NOT NULL FK `Business` | |
| `assignment_id` | uuid NOT NULL FK `TrainingAssignment` | |
| `course_id`, `employee_id` | uuid NOT NULL | Denormalised for reporting; FK to course with `ON DELETE RESTRICT` — a course with records can be archived, not deleted |
| `course_version` | int NOT NULL | From `TrainingCourse.version` at completion |
| `course_snapshot_json` | jsonb NOT NULL | `{ title, category, content_type, content_url, acknowledgement_text, quiz_json, pass_mark }` — what the person actually saw |
| `completed_at` | timestamptz NOT NULL DEFAULT now() | |
| `completed_date` | date NOT NULL | Business-local, engine-written |
| `acknowledged` | boolean NOT NULL | Must be true to insert (CHECK) |
| `quiz_score` | int | Percentage; NULL when no quiz |
| `quiz_passed` | boolean | |
| `quiz_attempts_json` | jsonb | `[{ attempted_at, answers: number[], score }]` — every attempt, not just the passing one |
| `signature_url`, `signature_path`, `signed_at` | text / text / timestamptz | CHECK `(signature_url IS NULL) = (signed_at IS NULL)`, copied from `visitor_log_signature_chk` |
| `completed_by` | uuid | Auth uid. **No FK** — plain employees have no `User` row (see `VisitorLog.recorded_by`) |
| `created_at` | timestamptz | |

Records are **never updated or deleted** by the application. A wrong completion is handled by waiving /
re-assigning, and the record stays.

### 6.4 Indexes

```
training_course_business_idx        (business_id, is_archived, is_active)
training_assignment_employee_idx    (business_id, employee_id, status, due_date)
training_assignment_course_idx      (business_id, course_id, status)
training_assignment_expiry_idx      (business_id, expires_on) WHERE status = 'completed'
training_record_employee_idx        (business_id, employee_id, completed_at DESC)
training_record_course_idx          (business_id, course_id, completed_at DESC)
```

### 6.5 RLS

Same policy shape as every tenant table since 004:

```sql
ALTER TABLE "TrainingCourse" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Business Isolation for TrainingCourse" ON "TrainingCourse";
CREATE POLICY "Business Isolation for TrainingCourse" ON "TrainingCourse"
    FOR ALL TO authenticated
    USING (business_id = get_user_business_id())
    WITH CHECK (business_id = get_user_business_id());
```

Repeated for the other two tables. As `migrations/README.md` notes, the app reads through
`createAdminClient()` (RLS bypassed), so the load-bearing guard is `.eq('business_id', …)` in every
handler plus `assertBelongsToBusiness` for every id that arrives from the client.

### 6.6 Migration

`migrations/038_training_module.sql`, written in the house style (WHY / SAFETY / verification `SELECT`
before `COMMIT` / commented ROLLBACK at the foot, per `035` and `004`). Purely additive: three new tables,
no backfill source, so the verification step checks structure and expects 0 rows.

A second file, `039_checklist_training_item.sql`, is Phase 2 (§12) and must **not** ship with 038.

### 6.7 Storage

* New bucket **`training-materials`** — add to the `StorageBucket` union in `lib/storage.ts` and create it
  in the Supabase dashboard *before* deploy (the union is a type, not a provisioning step). Folder prefix
  `{business_id}/`. Max 25 MB, types `application/pdf`, `image/*`.
* Signatures reuse **`compliance-signature`** under `training/{business_id}/` — no new bucket, same as
  visitor signatures.

## 7. Permissions and navigation

### 7.1 Module registry — the one required change

Add a key to `ModuleKey` and an entry to `MODULES` in `lib/permissions/modules.ts`:

```ts
training: {
    label: 'Training',
    description: 'Courses, inductions and who has completed them.',
    icon: 'GraduationCap',   // must be distinct within every role's nav list — see lib/nav/groups.ts
    paths: ['/manager/training', '/owner/training'],   // /manager first: custom roles land there
    api: ['/api/training-courses', '/api/training-assignments', '/api/training-records'],
    aliases: ['induction', 'course', 'courses', 'onboarding', 'rsa', 'food safety', 'whs'],
    requires: ['employees'],  // the assign dialog and matrix read /api/employees
},
```

and place it in `MODULES_BY_GROUP.operations` after `compliance`. That single entry drives the role
matrix on `/owner/settings/roles`, the middleware page gate (`lib/supabase/middleware.ts` →
`moduleForPath`), the custom-role vanity URLs (`/head-chef/training`), and `requirePermission()`.

`/employee/training` is **not** listed in `paths` — employee routes are gated by prefix
(`isEmployeeRoute && role === 'employee'`), the same way `/employee/visitor-log` is handled today.

`lib/__tests__/custom-roles.test.ts` iterates `MODULE_KEYS` and checks every `requires` target exists
and is grantable; the entry above passes. Run `npm test` after the change.

### 7.2 Nav

`lib/nav/groups.ts`:

* **owner** and **manager** — add `m('training', 'Training', '/{role}/training')` to the existing
  `compliance` group (labelled *Operations*). Group icons must stay distinct from their children's:
  the group is `ClipboardCheck`, the child is `GraduationCap`. ✔
* **manager** — the personal-scope page: add `hiddenChild('training', 'My Training', '/manager/training/mine')`
  under `my_shifts` so it highlights and is searchable without a second row.
* **employee** — a solo entry `entry('training', 'Training', 'GraduationCap', [m('training', 'Training', '/employee/training')])`
  placed after Worklog.
* **`CUSTOM_GROUPS`** — add `{ key: 'training', label: 'Training' }` to the `compliance` group members.
* **supervisor** — none; supervisors have no operations pages today.

`lib/__tests__/nav-mobile-bar.test.ts` pins the mobile five-slot bar; check it still passes.

### 7.3 Who can do what

| Action | Owner | Manager | Employee | Custom role |
|---|---|---|---|---|
| Create / edit / archive course | ✔ | ✔ | ✘ | `training: write` (archive needs `delete`) |
| Assign / waive | ✔ | ✔ | ✘ | `training: edit`+ |
| View matrix / records / export | ✔ | ✔ | ✘ | `training: read` |
| View own assignments, complete a course | ✔ | ✔ | ✔ (own only) | ✔ (own only — no module gate; it is their own record) |

Route guard is `requirePermission('training', need, 'owner', 'manager')` for the management surface and
`requirePermission('training', 'read', 'owner', 'manager', 'employee')` **plus an `employee_id` ownership
check** for `/me` and complete. Client-side, `useModulePermissions('training')` hides buttons for custom
roles; built-in roles keep the table above by `role` branch (see the `isCustomRole` note in
`hooks/use-permissions.ts`).

## 8. API

All routes: `createAdminClient()`, scoped by `authUser.business_id`, `successResponse` / `errorResponse`
envelope, `validateRequiredFields` on POST bodies, `logAudit` on every mutation. Doc-comment each handler
in the `API_DOCUMENTATION.md` style (`Access:` line, body shape) and add the entries to that file.

### `app/api/training-courses/route.ts`

* `GET` — list. Query: `show_archived`, `is_active`, `category`. Returns courses with
  `stats: { assigned, completed, overdue }`. Access: Owner, Manager.
* `POST` — create. Body: §6.1 fields. Validates `content_type` ↔ content fields, quiz shape, `pass_mark`
  present when quiz set. Access: Owner, Manager.

### `app/api/training-courses/[id]/route.ts`

* `GET` — one course with stats.
* `PATCH` — edit. If `content_*`, `quiz_json`, `pass_mark` or `acknowledgement_text` change, bump
  `version`. Open assignments are unaffected; completions already made keep their snapshot.
* `DELETE` — **archives** (`is_archived = true`), never a hard delete: records reference it. Needs
  `'delete'`.

### `app/api/training-courses/[id]/assign/route.ts`

* `POST` — body `{ employee_ids?: string[], role?: EmployeeRole | 'all', due_date?: 'YYYY-MM-DD' }`.
  Every `employee_id` passes `assertAllBelongToBusiness`. Skips people with an open assignment. Sends
  `TRAINING_ASSIGNED` to each assignee. Returns `{ created: n, skipped: n }`.

### `app/api/training-assignments/route.ts`

* `GET` — the matrix / list. Query: `employee_id`, `course_id`, `status` (`assigned|overdue|completed|expired|waived|all`),
  `paginate`, `page`, `limit`. `overdue` is computed against the business-local today.
* `POST /api/training-assignments/[id]/waive` — body `{ reason }` (required). Owner, Manager.

### `app/api/training-records/route.ts`

* `GET` — records list with filters + `format=csv` (same approach as order/compliance reports).
  Access: Owner, Manager.
* `POST` — **complete a course.** Body:
  ```json
  { "assignment_id": "uuid", "acknowledged": true,
    "quiz_answers": [1, 0, 3],
    "signature_data_url": "data:image/png;base64,…" }
  ```
  Access: Employee (own), Manager, Owner (own). Steps, in the engine (§9):
  1. Load assignment; `403` unless `assignment.employee_id === authUser.employee_id`.
  2. `409` unless `status === 'assigned'`.
  3. If the course has a quiz, score it; store the attempt; if below `pass_mark` return
     `200 { passed: false, score }` and **do not** create a record.
  4. `400` if `acknowledged !== true`; `400` if `requires_signature` and no signature.
  5. Upload signature → `compliance-signature`, `training/{business_id}/`.
  6. Insert `TrainingRecord` (snapshot, business-local `completed_date`), then update the assignment
     to `completed` with `completed_record_id` and `expires_on`. Supabase JS has no transaction — on a
     failed assignment update, delete the record just written (mirror `rollbackSubmission` in
     `lib/compliance-engine.ts`).
  7. `TRAINING_COMPLETED` to owners (+ managers per business toggle).

### `app/api/training-records/me/route.ts`

* `GET` — the caller's own assignments joined to their course (content included) and records.
  Access: any authenticated user with an `employee_id`.

### `app/api/upload/training-material/route.ts`

* `POST` multipart — `file`, optional `course_id`. Validates size/type, `uploadBuffer('training-materials', …)`,
  returns `{ url, path }`. Access: Owner, Manager. Modelled on `app/api/upload/certificate/route.ts`.

### `app/api/cron/training-reminders/route.ts`

* Secured by `assertCronRequest`. Run hourly and let the per-business timezone filter decide what
  "today" is (same shape as `compliance-overdue`).
  1. **Due soon** — `assigned` with `due_date` in 3 days → `TRAINING_DUE_SOON` to the employee.
  2. **Overdue** — `assigned` with `due_date < today` → `TRAINING_OVERDUE` to owners/managers, once per
     day per assignment (use a lookback window, not a flag — same reasoning as `compliance-overdue`).
  3. **Expiring** — `completed` with `expires_on` in 30 days → `TRAINING_DUE_SOON` to the employee.
  4. **Expired** — `completed` with `expires_on < today` → set `expired`, insert a fresh `assigned` row
     with `source = 'renewal'`, notify `TRAINING_EXPIRED`.

  ⚠ `AUDIT_FINDINGS.md` §5: no cron schedule lives in this repo and Vercel Cron issues `GET` while the
  newer routes export `POST` only. **Export both `GET` and `POST`** from this route, and record the
  actual trigger in `migrations/README.md` or wherever the schedule is finally documented.

### Auto-assign on join

Where `EMPLOYEE_JOINED` is emitted (employee creation / invite acceptance), call
`assignNewStaffCourses(employeeId, businessId)` from the engine: every active course with
`assign_to_new_staff = true` gets an assignment with `source = 'new_staff'`.

## 9. Engine — `lib/training-engine.ts`

Pure, testable functions with the Supabase client injected, matching `lib/visitor-engine.ts` and
`lib/compliance-engine.ts`:

| Function | Responsibility |
|---|---|
| `scoreQuiz(quiz, answers) → { score, passed, correct: boolean[] }` | Pure. `pass_mark` comparison; rejects malformed answer arrays. |
| `computeDueDate(today, course, override?)` | Business-local date maths. |
| `computeExpiry(completedDate, course)` | NULL when `valid_for_days` is NULL. |
| `deriveStatus(assignment, today)` | Turns stored `assigned` into displayed `overdue` when late. Single source of truth for the chip colours. |
| `assignCourse(courseId, employeeIds, opts, supabase)` | Fan-out, dedupe against open assignments, notifications. |
| `completeAssignment(input, supabase)` | Steps 1–7 in §8, with compensating rollback. |
| `assignNewStaffCourses(employeeId, businessId, supabase)` | §8 auto-assign. |
| `buildMatrix(employees, assignments, today)` | Shapes the Matrix tab payload. |
| `hydrateUserNames(...)` | Reuse the visitor-engine helper or lift it into a shared util. |

Tests in `lib/__tests__/training-engine.test.ts`, using the chainable fake-client approach from
`visitor-engine.test.ts`. `vitest.config.ts` pins `TZ=UTC`; assert that a 23:00 Sydney completion gets
the Sydney `completed_date`, not the UTC one.

Validation constants (`MAX_LENGTHS`, category/content-type lists) in `lib/training-utils.ts`, shared by
the API and the form, as `visitor-utils.ts` does.

## 10. Types

`types/database.ts` — add `TrainingCourse`, `TrainingAssignment`, `TrainingRecord` interfaces and their
`*Insert` types; add `TrainingCategory`, `TrainingContentType`, `TrainingAssignmentStatus` unions next to
the other enums. `ModuleKey` stays in `lib/permissions/modules.ts`.

`lib/notifications.ts` — extend `NotificationType`:

```ts
// ---- Training ----
| 'TRAINING_ASSIGNED'    // to the employee when a course is assigned (manual, role fan-out, join, renewal)
| 'TRAINING_DUE_SOON'    // to the employee 3 days before due, and 30 days before a completion expires
| 'TRAINING_OVERDUE'     // to owners (+ managers per toggle) when an assignment passes its due date
| 'TRAINING_COMPLETED'   // to owners (+ managers per toggle) when a record is written
| 'TRAINING_EXPIRED'     // to the employee when a completion lapses and is re-assigned
```

`lib/notification-routes.ts` — employee-side types route to `/employee/training`; manager/owner types
to `/{role}/training?tab=matrix`. Custom roles are already coerced to `manager` at the top of
`getNotificationRoute`.

`components/settings/notification-settings.tsx` — one entry, "Training", covering `TRAINING_COMPLETED`
and `TRAINING_OVERDUE`. A manager-level toggle (`Business.notify_managers_training`) is optional; if
added it is one more column in the style of migration 035.

## 11. Components and pages

```
components/training/
  training-hub.tsx              role-prop hub, ?tab=courses|matrix|records
  panels/courses-panel.tsx
  panels/matrix-panel.tsx
  panels/records-panel.tsx
  course-editor.tsx             create/edit form (react-hook-form), quiz builder inside
  quiz-builder.tsx
  assign-dialog.tsx             variant="sheet" on phones
  training-record-dialog.tsx    snapshot + answers + signature image
  training-my-view.tsx          employee "To do / Done"
  course-runner.tsx             content → quiz → acknowledge → sign → submit

app/owner/training/page.tsx                       <TrainingHub role="owner" />  (in Suspense — hub reads useSearchParams)
app/owner/training/courses/create/page.tsx
app/owner/training/courses/[id]/edit/page.tsx
app/manager/training/…                            twins of the three above
app/manager/training/mine/page.tsx                <TrainingMyView role="manager" />
app/employee/training/page.tsx                    <TrainingMyView role="employee" />
```

Rules to keep:

* Owner and manager pages are twins — every change lands on both (`PRODUCT.md`).
* No `Date.now()` / `localStorage` during render; use `useClientNow` / `useBusinessTimezone`.
* Dates displayed `en-AU`; due/expiry maths on the server in business timezone.
* React Query keys: `["training-courses"]`, `["training-assignments", filters]`, `["training-me"]`;
  invalidate `["training-me"]` after completion and `["training-assignments"]` after assign/waive.
* Icons from `lucide-react`; the module icon is registered by name in `MODULES` and resolved in
  `components/layout/module-icons.tsx` — add `GraduationCap` there.

## 12. Phase 2 — deliberately not in v1

1. **Checklist item type `training`.** Extend `ChecklistTemplateItem.item_type` /
   `ShiftChecklistItem.item_type` to `'task' | 'order' | 'compliance_log' | 'training'` with a
   `training_course_id` column (migration 039). `copyTemplateTasksToShift` snapshots it exactly as it
   does `compliance_template_id` (eight sites in `lib/checklist-engine.ts` — grep `compliance_template_id`).
   The employee shift screen (`app/employee/shifts/page.tsx:1526`) opens the course runner the way it
   opens `FormRunner`; the item completes when a `TrainingRecord` exists. Clock-out is then blocked by
   the existing required-pending-item gate for free. Manager checklist builder
   (`app/manager/checklists/page.tsx:2127`) gains a "Training course" option.
2. **Certificate link.** A course flagged `issues_certificate` writes a `Certificate` row
   (`certificate_type: 'other'`, `file_url` = a generated PDF or the record URL) on completion, so it
   appears on the employee profile with the RSA/first-aid documents and shares their expiry badge
   (`app/owner/employees/[id]/page.tsx:778`).
3. **Roster gate.** Warn on the roster when someone is rostered onto a shift type that requires a
   course they have not completed (e.g. no RSA → no bar shift). Needs a course ↔ shift-type mapping.
4. **Dashboard widgets** if skipped from v1 (§5.3).

## 13. Files to create / modify

**Create**

* `migrations/038_training_module.sql`
* `lib/training-engine.ts`, `lib/training-utils.ts`, `lib/__tests__/training-engine.test.ts`
* `app/api/training-courses/route.ts`, `[id]/route.ts`, `[id]/assign/route.ts`
* `app/api/training-assignments/route.ts`, `[id]/waive/route.ts`
* `app/api/training-records/route.ts`, `me/route.ts`
* `app/api/upload/training-material/route.ts`
* `app/api/cron/training-reminders/route.ts`
* `components/training/*` (§11)
* `app/owner/training/**`, `app/manager/training/**`, `app/employee/training/page.tsx`

**Modify**

* `lib/permissions/modules.ts` — `ModuleKey`, `MODULES.training`, `MODULES_BY_GROUP.operations`
* `lib/nav/groups.ts` — owner, manager, employee `NAV`; `CUSTOM_GROUPS`
* `components/layout/module-icons.tsx` — register `GraduationCap`
* `types/database.ts` — three interfaces + enums + insert types
* `lib/storage.ts` — `'training-materials'` in `StorageBucket`
* `lib/notifications.ts`, `lib/notification-routes.ts`, `components/settings/notification-settings.tsx`
* The employee-join path that emits `EMPLOYEE_JOINED` — call `assignNewStaffCourses`
* `API_DOCUMENTATION.md` — new endpoints
* `PRODUCT.md` — add Training to the module list under *Capabilities and Constraints*

## 14. Rollout order

1. Create the `training-materials` bucket in the Supabase dashboard.
2. Run `038_training_module.sql` — additive, nothing reads it yet, safe ahead of deploy. Read the
   verification `SELECT` before `COMMIT`.
3. Deploy the application changes.
4. Wire `POST|GET /api/cron/training-reminders` into whatever runs the other five cron routes, and
   write down where that is (`AUDIT_FINDINGS.md` §5 is still open).
5. Phase 2 migration `039` only after the checklist UI that uses it is ready — never before.

## 15. Test plan

* **Unit (Vitest)** — `scoreQuiz` (all correct, boundary at pass mark, malformed answers),
  `computeDueDate` / `computeExpiry` across a DST boundary in `Australia/Sydney`, `deriveStatus`
  (assigned vs overdue vs expired), `assignCourse` dedupe, `completeAssignment` rollback on assignment
  update failure, `assignNewStaffCourses` only picks active + flagged courses. Every fake-client
  assertion checks `business_id` was in the filter — these routes use the service-role client.
* **Route tests** — `403` completing someone else's assignment; `409` completing twice; custom role
  with `training: read` gets `401` on `POST /api/training-courses`; custom role with `training: edit`
  gets `401` on `DELETE`.
* **Registry tests** — `custom-roles.test.ts` and `nav-mobile-bar.test.ts` green after the registry edit.
* **Manual (phone)** — complete a course one-handed end to end, including a signature; confirm the
  record's snapshot survives editing the course afterwards; confirm an owner sees the matrix cell flip.

## 16. Open questions for the owner

1. Should managers' own training be approved by an owner (as managers' leave is), or is self-completion
   with a signature enough?
2. Is a 3-day "due soon" and 30-day "expiring" reminder the right cadence?
3. Do you want to see quiz *answers* in the record dialog, or only the score? (Answers are stored either
   way.)
4. Is `assign_to_new_staff` enough for inductions, or do you also want "assign to everyone with role X
   *automatically when the role changes*"?
