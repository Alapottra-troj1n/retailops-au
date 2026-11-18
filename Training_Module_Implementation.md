# Training & SOP Hub — Implementation Record

**Source of truth:** `igatraing.pdf` (Training & SOP Hub Requirements v1.0, 22 June 2026).
`Training_Module_Brief.md` is the older, larger idea and is **not** being built. `Training_Module_Requirements.md` was deleted.

**Status (2026-11-05):** backend (2026-10-31) **and UI (2026-11-05)** built.
**Migration 050 has been run on Supabase** (user confirmed 2026-11-05).
**Tested live by the user on 2026-11-05 — no issues found.**

**Update (2026-11-05, later):** all of the PDF's "Future Enhancements" (§13), plus required training on shifts (§6), are now built. See "Enhancements (migration 055)" below.
> ⚠️ **Migration `055_training_enhancements.sql` has NOT been run on Supabase.** Until it is: training pages still load and staff can still complete training, but saving an item or pack fails, and the reminder cron's training part fails, logs the error and carries on.

---

## Files

| File | What it is |
|---|---|
| `migrations/050_training_hub.sql` | 5 tables + RLS. Additive, idempotent. Rollback in its header. |
| `lib/training-rules.ts` | Pure, browser-safe: types, constants, validation, link → embed URL, role matching, status. |
| `lib/training-engine.ts` | Database helpers (re-exports the rules). |
| `lib/__tests__/training-rules.test.ts` | Unit tests for the rules. |
| `lib/permissions/modules.ts` | Added module `training` (Operations group). |
| `app/api/training/**` | 13 handlers across 9 route files — see below. |
| `components/training/*` | The UI — see "UI" below. |
| `app/{owner,manager,supervisor}/training/page.tsx` | `<TrainingHub role=… />` |
| `app/employee/training/page.tsx` | `<MyTraining />` in the employee layout. |

## Tables (migration 050)

| Table | Holds |
|---|---|
| `TrainingCategory` | Per-business categories. Defaults seeded on first read: POS, Ordering, Reports, Delivery Apps, Opening Shift, Closing Shift, Stock, Safety, Customer Service. |
| `TrainingItem` | The library: title, category, `content_type` (video, google_doc, pdf, checklist, quick_guide, external_link), `source` (youtube, google_drive, internal_app, supplier_portal, other), `url` (https only), description, `steps` (notes, or checklist lines), `roles[]`, `custom_role_ids[]`, estimated_minutes, version, `requires_signoff`, `is_active`, updated_at (= "Last Updated"). |
| `TrainingPack` | Named group of items + roles + active flag. |
| `TrainingPackItem` | Pack ↔ item join, ordered. |
| `TrainingAssignment` | One row per person per item (unique `item_id, employee_id`): assigned_date, due_date, `status` (not_started / completed), completed_at, assigned_by, pack_id, signed_off_by/at. |

RLS: owner/manager manage everything in their business; staff can read their own assignments and the items assigned to them. API routes write with the admin client after their own checks.

## API

| Method & path | Who | Does |
|---|---|---|
| `GET /api/training` | owner, manager, supervisor, custom `training:read` | Everything for management screens in one call (categories, items, packs, staff, custom roles, assignments) plus flags `can_manage`, `can_delete`, `can_assign`, `can_unassign`, `my_employee_id`. Each flag runs the same `requirePermission` as the matching write route (added 2026-11-05 for the UI). |
| `GET /api/training/items` (`?active=true`) | same | Library list. |
| `POST /api/training/items` | owner, manager, custom `edit` | Create item (AC1). |
| `PATCH /api/training/items/[id]` | owner, manager, custom `edit` | Edit (full item sent). Inactive = hidden from staff (AC9). |
| `DELETE /api/training/items/[id]` | owner, manager, custom `write` | Refused (409) if anyone completed it — make inactive instead. |
| `GET/POST /api/training/categories`, `PATCH/DELETE /api/training/categories/[id]` | read: + supervisor; write: owner, manager | Manage categories. Deleting leaves items uncategorised. |
| `GET/POST /api/training/packs`, `PATCH/DELETE /api/training/packs/[id]` | read: + supervisor; write: owner, manager | Manage packs (AC7). Item list replaced on edit. Deleting a pack keeps its assignments. |
| `POST /api/training/assign` | owner, manager, **supervisor**, custom `edit` | `{ item_ids \| pack_id, audience, due_date? }`. Audience = same as Announcements: `all` / `roles` / `people` (AC6, AC7). Existing assignments are skipped and counted. Inactive items cannot be assigned. |
| `GET /api/training/assignments` | owner, manager, supervisor, custom `read` | Dashboard (AC8): rows with computed status + per-person summary (required / completed / overdue / awaiting sign-off) + totals. Filters: role, custom_role_id, employee_id, category_id, item_id, status, awaiting_signoff. |
| `PATCH /api/training/assignments/[id]` | owner, manager, supervisor, custom `edit` | `action`: `sign_off`, `undo_sign_off`, `set_due_date`. Nobody signs off their own training. |
| `DELETE /api/training/assignments/[id]` | owner, manager, supervisor, custom `write` | Un-assign. Refused if completed. |
| `GET /api/training/me` | any staff with an employee profile | My Training: `overdue`, `required`, `completed`, `for_your_role` (AC2). |
| `GET /api/training/me/[itemId]` | same | Detail: `url`, `embed_url` (null → open in new tab), checklist lines, assignment (AC3). |
| `POST /api/training/me/[itemId]` | same | "I have watched/read and understood this" → completed + date (AC4, AC5). Checklist needs `{ checked: n }` with every line ticked. A role item with no assignment creates a self-started one (`assigned_by` null). |

Every write is recorded in `AuditLog`.

## Decisions made (not stated in the PDF)

1. **"Role" = the app's existing roles.** Built-in Manager / Supervisor / Employee plus custom roles (e.g. create custom roles "Cashier", "Delivery Picker"). An item or pack with **no roles is for everyone**.
2. **Assigned beats role.** A person sees an item if it is assigned to them *or* it matches their role. Inactive items are never shown.
3. **Overdue is computed** (`due_date < business today` and not completed), never stored (PDF §15).
4. **Supervisors** can view the dashboard, assign, sign off and un-assign. They cannot create or edit the library, categories or packs.
5. **Who can be assigned training** = active staff with a login, excluding owners (same list as Announcements).
6. **Completed records are protected.** You can't delete an item someone completed, and you can't remove a completed assignment.
7. **Embedding:** YouTube links become `youtube-nocookie.com/embed/…`; Google Drive and Docs links become `/preview`. Anything else returns `embed_url: null`.
8. **`training` permission module** shows up as a row in the custom-role permission grid. `/api/training/me/*` is open to every staff member regardless.

## UI (2026-11-05)

| File | What it is |
|---|---|
| `components/training/training-hub.tsx` | Owner / manager / supervisor / custom-role page. Tabs: **Progress**, **Library**, **Packs**, **My training** (not for owners). Library and Packs tabs live in this file. |
| `progress-tab.tsx` | Dashboard (AC8): totals (click to filter), filters for role, category and status, one row per person with progress bar and overdue / to-sign-off badges. Expand a person to sign off, undo a sign-off, set or change the due date, or un-assign. Built in the browser from `GET /api/training` with the same rules as the server; only current staff are counted. |
| `my-training.tsx` | My Training (AC2): To do / Overdue / Completed counts; sections Overdue, Required, For your role, Completed. |
| `training-viewer.tsx` | Opens one item (AC3–AC5): YouTube / Drive embed, or an "Open in new tab" card; steps; checklist tick boxes (all must be ticked); "I have watched/read and understood this". Also used as a manager **Preview** (records nothing). |
| `item-editor.tsx` | Add or edit an item (AC1). Pasting a link picks "Hosted on" automatically; it tells you whether staff will see it in the app or in a new tab. |
| `pack-editor.tsx` | Add or edit a pack: ordered items (move up/down), roles, active. |
| `assign-dialog.tsx` | Assign items or a pack to people, roles or everyone, with an optional due date. Shows "N people × M items". Opens pre-filled from a library row, a pack row or a person row. |
| `categories-dialog.tsx` | Add, rename, delete categories (with item counts). |
| `role-chips.tsx`, `status-pill.tsx`, `content-icon.ts`, `types.ts` | Shared bits. |

What each role sees comes from the API flags. Owner / manager: everything. Supervisor: Progress, assign, sign off, due dates, un-assign; Library and Packs read-only, with Preview. Custom role: as its Training level allows.

**Nav** (`lib/nav/groups.ts`): Training is under Operations for owner and manager and in `CUSTOM_GROUPS`. Employees get a "My Training" row; supervisors get a "Training" row and a card on the supervisor dashboard. A Staff member with a Training add-on also gets a "Team Training" row (`School` icon). For supervisors, `PAGE_OVERLAP` training is `'same'`. Icons `GraduationCap` and `School` were added to `module-icons.tsx`.

**Not built in the UI:** nobody is notified when training is assigned (no push or announcement); the PDF puts this under "Future".

## Enhancements (migration 055, 2026-11-05)

| PDF §13 item | What was built |
|---|---|
| Simple quiz questions | `TrainingItem.quiz` (1–20 multiple-choice questions, 2–6 answers each) and `quiz_pass_percent` (default 80). Built in `quiz-builder.tsx` inside the item editor. Staff answer in the viewer, and **the server marks the answers**: `GET /me/[id]` sends questions without answers, and `POST` grades them. A fail returns `{ passed: false, score, wrong }` (HTTP 200, so the page can mark the wrong questions) and completes nothing. `quiz_score` and `quiz_attempts` are kept on the assignment and shown on Progress. Supervisors' hub data never includes the answers. |
| Automatic assignment for a role | `TrainingPack.auto_assign` and `auto_due_days`. `syncAutoAssignments` in the engine gives the pack to everyone in its roles (no roles = everyone) who hasn't had it. `TrainingPackEnrolment` records who has, so each person gets a pack **once**: un-assigning is not undone, and a pack edited later doesn't push its new items to people already enrolled. It runs when a pack is saved, when the hub loads, when someone opens My Training (for that person only), and hourly from the cron. Auto-assigned rows have `assigned_by` null and `pack_id` set, and show as "auto-assigned". |
| Retraining / refreshers | `TrainingItem.retrain_months` (1, 3, 6, 12 or 24). **Worked out, never stored**: a completion runs out `retrain_months` after its business-local completion date. From 14 days before that date the status is `refresher_due`, and after it `overdue`. Staff complete it again from the same viewer. That sets a new `completed_at` and **clears the old sign-off**. Every completion is copied to the new `TrainingCompletion` table, so earlier proof is kept. 055 backfills that table from existing completions. |
| Manager sign-off | Already built in v1. Sign-off and undo are now copied onto the matching `TrainingCompletion` row. |
| Export to CSV | "Export CSV" on Progress. One row per person and one column per item, over whatever the filters show. Cells read e.g. "Completed 2026-11-05 (signed off)", "Overdue (due …)", "Refresher due …". Excel-friendly (UTF-8 BOM), and cells starting with `= + - @` are neutralised so a spreadsheet can't run them as formulas. Built in the browser; no API. |
| More secure hosting | `TrainingItem.is_sensitive`. A sensitive item is **never "for everyone"**: with no roles chosen, only people it's assigned to can open it. Supervisors and view-only custom roles get it from the hub without its link or steps. Every opening is written to AuditLog (as `UPDATE`, reason "Sensitive training opened: …", because AuditAction has no "view"). The editor warns that YouTube and open links can be forwarded, and recommends Drive shared with specific Google accounts. **Limitation: the app controls who sees the link, not who the link works for.** Truly private hosting is a choice made on Google Drive or the video host. |
| Notifications for overdue training | `lib/training-reminders.ts`, run from the existing 5-minute `shift-reminders` cron (no new pg_cron job). It only acts on the tick in the first 5 minutes of each hour, between 09:00 and 20:59 business time. Staff get one push each ("You have 2 overdue and 1 refresher due training"); the overdue part repeats weekly while still overdue, and the refresher part goes once per completion. Owners and active managers get one summary when items **first** go overdue. `overdue_notified_at` and `refresher_notified_at` on the assignment stop repeats. Staff also get `TRAINING_ASSIGNED` when training is assigned by hand or automatically: one push per person, never failing the assignment. |
| §6 Required training on a shift | `training-due-banner.tsx`: "Required training: N to do, M overdue" with the next item's title. Shown in the employee shift details panel (only for shifts not yet finished) and on the employee dashboard. Hidden when nothing is outstanding or training can't be loaded. |

New notification types (`lib/notifications.ts`), all routed to the training page for the recipient's role in `notification-routes.ts`, and all switchable in Settings → Notifications:
- `TRAINING_ASSIGNED`
- `TRAINING_DUE`
- `TRAINING_OVERDUE_SUMMARY`

Reads use `select('*')` (`ITEM_COLUMNS` / `ASSIGNMENT_COLUMNS` / packs), so a database without 055 still loads. The new fields are optional in the types.

Tests: `lib/__tests__/training-enhancements.test.ts` (21) covers:
- quiz checks and grading
- answers never being sent to staff
- refresher dates (month-end clamping, business-local dates) and the status changes
- sensitive items never being for everyone
- reminder picking (first notice, weekly repeat, once per completion, inactive items skipped)
- the hourly daytime tick

## Not done yet / known gaps

- **Run migration 055** on Supabase.
- The cron and auto-assign haven't run against real data yet.


## Verification

2026-11-05 (enhancements): `tsc` clean; `eslint` clean on every training file (the remaining errors in `shift-reminders/route.ts`, `notification-settings.tsx`, `employee/dashboard` and `employee/shifts` were already there, with the same counts as before); `vitest` 1750/1750 pass; `next build` succeeds. **Migration 055 has not been run and these features haven't been tried live.**

2026-11-05 (UI): `tsc` clean; `eslint` on the new and changed files clean; `vitest` 1729/1729 pass; `next build` succeeds and lists all four `/…/training` pages. **2026-11-05: the user tested it live in the browser and found no issues.**

2026-10-31 (backend):

- `npx tsc --noEmit` clean. `eslint` on the new files clean.
- `npx vitest run`: all tests pass, including `training-rules.test.ts`.
- **Not tested against a real database**, and the endpoints haven't been called live.

## Rich-text guides and notes (2026-11-18, migration 065)

**Request:** guide and step notes with unlimited text, in HTML format with images, and pasting from ChatGPT should keep its bullet lists and emoji.

**What changed:**
- **Editor.** Guides and notes (every content type except Checklist) now use `components/training/rich-text-editor.tsx`, built on TipTap 3 (StarterKit plus Image):
  - Toolbar: bold, italic, underline, heading, subheading, bulleted and numbered lists, quote, divider, link, image, undo/redo.
  - **Pasting from ChatGPT** keeps its HTML (lists, bold, headings, emoji).
  - **Plain-text paste** with "-", "•" or "1." lines is turned into real lists.
  - **Images** can be added from the toolbar, by pasting or by dropping them in. They upload to `POST /api/training/media` (JPEG, PNG, WebP or GIF up to 5 MB; Training write permission) and go into the public `documents` bucket at `training/<business_id>/`. The guide stores only the https URL.
- **Checklists stay plain text,** one line per tick box. Switching a formatted item to Checklist flattens it to lines, and the server does the same.
- **Storage.** `steps` holds HTML for guides and notes; older items keep their plain text. `isRichText` tells them apart, so there is no data migration.
- **Safety.** `validateItemInput` in `lib/training-engine.ts` (the server version every save route imports) cleans any steps containing markup with `sanitizeTrainingHtml` (`lib/training-html.ts`, sanitize-html). It keeps an allow-list of formatting tags, links (`target="_blank"`, `rel="noopener noreferrer nofollow"`) and https-only images. Scripts, styles, handlers, iframes and data: URLs are dropped, and h1 becomes h2. The viewer renders the stored HTML with the shared `.rich-text` styles (`app/globals.css`); plain text is still shown as text. sanitize-html is server-only.
- **Length.** `STEPS_MAX` is 2,000,000 (a safety stop, about 300 pages). Migration 065 replaces the database's 5,000-character rule.
- **New dependencies:** `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-image`, `sanitize-html`, and `@types/sanitize-html` (dev). Installed with pnpm; `package-lock.json` was not regenerated.

**Verified:**
- 12 new tests (`lib/__tests__/training-rich-text.test.ts`). The full suite of 2,009 passes; tsc and eslint are clean on the new files.
- The editor and the staff view, screenshotted on a temporary preview page (since deleted), render identically at desktop width and in a 375px phone frame (the toolbar scrolls sideways).

**Not verified:**
- (Migration 065 was run 2026-11-18 via Supabase MCP; verified the rule is now ≤ 2,000,000.)
- A real image upload.
- A real paste from ChatGPT in a browser.
- Saving in the live app.
