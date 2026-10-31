# Training & SOP Hub — Implementation Record

**Source of truth:** `igatraing.pdf` (Training & SOP Hub Requirements v1.0, 22 June 2026).
`Training_Module_Brief.md` is the older, larger idea and is **not** being built. `Training_Module_Requirements.md` was deleted.

**Status (2026-10-31):** backend only — database migration, rules, engine, API routes, permission module, unit tests.
**No UI yet** (no pages, no sidebar entry, no icon). **Paused here.**

> ⚠️ **Migration 050 has NOT been run on Supabase.** Run it when the UI is built, before the screens or API are used.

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
| `GET /api/training` | owner, manager, supervisor, custom `training:read` | Everything for management screens in one call (categories, items, packs, staff, custom roles, assignments, `can_manage`, `can_delete`). |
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

## Not done yet / known gaps

- **UI:** pages `/owner/training`, `/manager/training`, `/supervisor/training`, `/employee/training`; sidebar entries in `lib/nav/groups.ts` (owner + manager Operations, `CUSTOM_GROUPS`, employee, supervisor); `GraduationCap` icon in `components/layout/module-icons.tsx`. Until then, a custom role granted Training gets a nav link to a page that doesn't exist yet.
- **Run migration 050** in Supabase before using the API.
- **PDF "Future" items, not built:** quizzes, auto-assign on joining a role, retraining / expiry, overdue notifications, CSV export, more secure hosting.
- Showing "Required Training" on a shift (PDF §6, optional) is not built.

## Verification

- `npx tsc --noEmit` clean. `eslint` on the new files clean.
- `npx vitest run`: all tests pass, including `training-rules.test.ts`.
- **Not tested against a real database**, and the endpoints haven't been called live.
