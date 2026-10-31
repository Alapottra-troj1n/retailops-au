# Sales Entry Task — Implementation Record

Built 2026-10-31. A fourth shift-task type, `sales_entry`, next to `task`, `order` and `compliance_log`.

**What it does:** the owner adds a "Sales Entry" task in Task Management (to a template, or one-off to a single shift from the roster). Whoever works that shift photographs the POS end-of-shift report **with the safe-drop slip beside it**. Claude Sonnet (through OpenRouter) reads the figures. The person checks them and submits. **They cannot clock out until they submit**, and there is no skip. They may re-upload or edit until they clock out, and the entry locks then. If the safe drop is **$2.00 or more** away from cash sales, the owner is notified.

## The mismatch rule (agreed with the owner)

```
Opening float 350.00 + CASH Sales 33.65 − SAFE DROP 32.65 = CASH in Drawer 351.00
drawer_variance = cash_sales − safe_drop_total = $1.00   → under $2, no alert
```

- The alert fires when `|drawer_variance| ≥ threshold`. The default threshold is **$2.00, and exactly $2.00 flags** (checked in whole cents). $1.99 does not flag.
- It also fires if the separate SAFE DROP slip's "Value" differs from the docket's SAFE DROP line by the threshold or more.
- The threshold is `Business.sales_variance_threshold` (default 2.00). **The owner changes it in Settings → Sales Entry** (added 2026-10-31): one-tap $1 / $2 / $5 / $10 / $20, or type any amount from $0.50 to $1000. The change applies to entries submitted from then on, and is audit-logged.

## Files

| File | What |
|---|---|
| `migrations/051_sales_entry_task.sql` | Schema (below). Run 2026-10-31. |
| `lib/sales-entry.ts` | Pure rules: `computeSalesVariance`, `isSalesEntryEditable`, default task wording. Client-safe. |
| `lib/sales-entry-server.ts` | `loadSalesTaskContext` (access), `validateClockOutSales`, `lockShiftSales`, `notifyOwnersOfSalesVariance`, `notifySalesEntryRequired`, `sendSalesEntryReminders`. |
| `lib/receipt-extract.ts` | New **OpenRouter** provider (chosen first when `OPENROUTER_API_KEY` is set; default model `anthropic/claude-sonnet-5.5`, override with `OPENROUTER_MODEL`). New `safe_drop_slip_total` field. Anthropic-direct and the stub are still the fallbacks. |
| `app/api/shift/[id]/checklist/[itemId]/sales/route.ts` | GET (entry, signed photo URL, who/when, can_edit) and PUT (submit/resubmit). |
| `app/api/shift/[id]/checklist/[itemId]/sales/extract/route.ts` | POST photo → stored in `sales-dockets` → AI draft. Writes no ShiftSale. |
| `components/sales-entry/*` | `sales-entry-badges` (violet chip, NEW badge, mismatch badge, row class), `sales-entry-summary` (read-only card + `useSalesTask`), `sales-entry-dialog` (upload → check → submit), `sales-entry-task-row` (My Shifts row), `task-type-picker` (Task Management type cards). |
| `app/api/business/sales-entry-settings/route.ts` | GET (owner and manager) and PATCH (owner only) for the mismatch limit and the reminder on/off + lead minutes. |
| `components/settings/sales-entry-settings-card.tsx` | Owner Settings card (NEW badge), mounted under Task Reminders in `app/owner/settings/page.tsx`. |
| `lib/__tests__/sales-entry.test.ts` | The $2 rule, using the owner's real docket #1871. |
| `lib/__tests__/receipt-extract-openrouter.test.ts` | OpenRouter request/response with a mocked `fetch`. |

### Existing files changed

- **Clock-out gate:** `app/api/attendance/kiosk/route.ts` and `app/api/attendance/me/route.ts`. The sales check runs **before** the general checklist check and returns 422 with the message `Sales Entry Required: …`. It also sends a push. After a successful CLOCK_OUT it calls `lockShiftSales`.
- **Task PATCH** (`app/api/shift/[id]/checklist/[itemId]/route.ts`): refuses any status change on a `sales_entry` task (Done, Not Done and N/A all blocked, for everyone) and refuses `is_required=false`.
- **Ad-hoc task POST** (`app/api/shift/[id]/checklist/route.ts`): accepts `item_type: 'sales_entry'` and forces it to required.
- **Template item POST/PATCH** (`app/api/checklist-templates/[id]/items/...`): `sales_entry` is always required and never needs the generic proof photo.
- **Cron** `shift-reminders`: `sendSalesEntryReminders`, one push before the shift ends. **The owner sets it** in Settings → Sales Entry (added 2026-10-31): on/off, and 10 min to 4 h before the shift ends (default on, 30 min). Stored in `Business.sales_reminder_enabled` / `sales_reminder_lead_minutes`. The hourly unfinished-task reminder still covers it too.
- **Cron** `cleanup-proofs`: sales-task docket photos are deleted after 30 days, the same cycle as task proofs. The figures stay and `image_purged_at` is set. Photos the owner uploaded on the Sales page are not touched.
- `lib/notifications.ts` / `lib/notification-routes.ts`: new types `SALES_ENTRY_REMINDER`, `SALES_ENTRY_REQUIRED`, `SALES_VARIANCE`.
- `components/settings/notification-settings.tsx`: "Sales Mismatch" toggle.
- `components/sales/docket-upload.tsx`: `downscale` exported (reused by the dialog).
- `types/database.ts`: `item_type` union, `shift_sale_id`, new ShiftSale fields.

### UI touch points (all violet, with a "Sales Entry" chip)

| Where | What changed |
|---|---|
| Task Management, owner + manager | The Add Task dialog's type `<select>` became cards. "Sales Entry" carries a **NEW** badge and fills in its own wording. There is also a **Sales Entry (NEW)** button next to Add Task. Template rows are highlighted. |
| Roster shift editor, owner + manager | **Sales Entry (NEW)** one-click button (hidden once the shift has one). The task row is highlighted with the summary card. |
| My Shifts, employee + manager | The sales task shows as its own row with an **Enter Sales / View / Edit** button that opens the dialog. It has no tick buttons. |
| Attendance drawer, owner + manager | The highlighted row shows who entered it, submitted/edited times and edit count, figures, the photo, and a red mismatch badge. |
| Task audit report, owner + manager | The row is tinted with the chip. |
| Kiosk | A dedicated violet "Sales Entry Required" pop-up with three steps. |

## Tables (migration 051)

- `ShiftChecklistItem.shift_sale_id`: link to the sale the task produced.
- `ShiftSale`: `shift_id`, `checklist_item_id` (unique), `entered_by` (User), `entered_by_employee_id`, `submitted_at`, `locked_at`, `edit_count`, `safe_drop_slip_total`, `drawer_variance`, `variance_flagged`, `image_purged_at`.
- `shiftsale_image_pathed` constraint relaxed: an `image` row may lose its path once `image_purged_at` is set.
- `Business.sales_variance_threshold numeric(10,2) default 2.00`.
- `Business.sales_reminder_enabled boolean default true`, `Business.sales_reminder_lead_minutes integer default 30` (CHECK 10–240).
- A defensive DO block widens any pre-existing `item_type` CHECK to include `sales_entry`. None of the migrations in this repo created one.

## Access

| Who | Upload / edit / submit | See the figures | See who and when |
|---|---|---|---|
| Person rostered on the shift | ✅ until clock-out, and only the original uploader | ✅ own | ✅ |
| Owner | ❌ (edits through the Sales page as before) | ✅ | ✅ |
| Anyone granted the **Sales** module | ❌ | ✅ | ✅ |
| Managers / Task Management without Sales | ❌ | ❌ | ✅ |

ShiftSale stays owner-only under RLS. The new routes use the admin client after `loadSalesTaskContext` has checked access.

## Decisions made

- **The sales task is a shift task, not a new assignment system.** "Assign to an employee" means adding it to the template for their shift type, or one-off to their shift in the roster. It reuses the existing clock-out gate, reminders and attendance views.
- **One photo, holding both receipts.** The AI reads the slip's Value into `safe_drop_slip_total`.
- **Photo capture:** the dialog uses the shared `PhotoCapture`. On a phone or tablet it shows **Take photo**, which opens the rear camera directly and uploads the shot straight away, plus **Gallery**. On a desktop it shows **Choose photo**. Before upload the image is shrunk to 1568px and HEIC is converted to JPEG (`downscale`).
- **The photo is kept** (the owner changed this from "delete after reading") and purged after 30 days like task proofs. A re-upload deletes the replaced photo immediately.
- The owner is notified only when the finding is **new or changed**. Resubmitting the same mismatch does not re-alert.
- Clock-out happens only on the **kiosk** (no in-app clock button exists). `/attendance/me` is gated too, for when one is added.
- If the AI can't read the photo, the person types the figures in by hand. The photo is still required.

## Not done yet / known gaps

1. ~~Migration 051 not run~~ **Run 2026-10-31.** The verify query returned 1 / 11 / 3, as expected.
2. ~~Key missing~~ The key is set as `OPEN_ROUTER_API_KEY` locally and on Vercel. Vercel needs a redeploy to pick it up. The model `anthropic/claude-sonnet-5.5` is confirmed on OpenRouter.
3. Push links (`/employee/shifts?shiftId=…`) land on My Shifts but don't auto-open that shift. The existing task reminders behave the same way.
4. The kiosk can't take the photo itself. The person submits from their phone, then clocks out.
5. A photo uploaded but never submitted is left in storage. Only submitted entries are purged.
6. The owner's Sales page doesn't yet show the "entered by" or mismatch columns. It does read the same ShiftSale rows, so the totals include task entries.

## Verification

**Live test, 2026-10-31.** Real OpenRouter call with no mock, using the owner's photo of docket #1871 and its safe-drop slip. Run twice. Both times all 20 fields matched the printed receipt and status was `ok` with no suspect fields. Each call took about 10 s and used about 7.1k input and 1.6k output tokens. The safe-drop check gave $1.00 left in the drawer, slip difference 0, not flagged. The live run found three bugs that the mocked tests could not, all now fixed:
1. **Non-ASCII `X-Title` header** (an em dash). `fetch` threw before sending, so every upload would have been "unreadable". There is now a test that every header is ASCII.
2. **Forced `tool_choice` is rejected by Sonnet 5.5.** Bedrock replied `tool_choice: type "tool" and "any" are not supported`. It is now `'auto'`, and the system prompt requires the call.
3. **The provider's error reason was hidden.** The log now includes `error.metadata.provider_name` and `.raw`.

Also: the project names the key **`OPEN_ROUTER_API_KEY`** (in `.env.local` and Vercel). `openRouterApiKey()` accepts that spelling as well as `OPENROUTER_API_KEY`.

The script is in the session scratchpad (`live-docket-test.mts`); it refuses to run without a real key. The direct-Anthropic fallback (used only without an OpenRouter key) was switched from `claude-opus-5` to **`claude-sonnet-5-5`** on 2026-10-31, with the same `tool_choice: auto` fix. It is untested live because there is no Anthropic key. **Every AI path starts with Sonnet 5.5.**

**Opus backup (added 2026-10-31).** If Sonnet 5.5 can't produce a reading (a provider error, a timeout, a 429, a reply with no tool call, or a photo it finds unreadable), the same photo goes **once** to `anthropic/claude-opus-5.5`. There is no retry on 401, 402 or 403, because a bad key or no credit would fail for Opus too. Override the backup with `OPENROUTER_FALLBACK_MODEL`, or set it to `none` to switch it off. The model that actually read the photo is saved on the ShiftSale as `extraction_model`.

**Live-tested 2026-10-31:**
- (a) Normal run: one Sonnet call, ok, 20/20 fields, 10.8 s, Opus not called.
- (b) Sonnet forced to fail (invalid model id, a real 400 from OpenRouter): retried automatically with Opus 5.5, ok, 20/20 fields, 13.3 s.

Mocked unit tests cover: retry after a 400, retry after a reply with no tool call, no retry on 401/402, switch-off with `none`, and both models failing.


- `npx tsc --noEmit`: clean.
- `npx vitest run`: 79 files, 1611 tests pass, including 25 sales-entry tests (threshold and reminder validation) and 6 OpenRouter tests.
- ESLint is clean on all new files.
- **Not yet clicked through in a browser.** Migration 051 has been run, and the AI reading has been tested live (above).
