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

---

## Round 2 — 2026-10-31: owner notifications, order templates, multiple photos, theme redesign

### 1. Owner is notified on every submit (bug fix)
- **Cause:** owners were notified only on a mismatch, so a normal submit sent nothing. The send was also not awaited (`.catch()` only), so on Vercel it could be frozen once the response went out.
- **Fix:** `notifyOwnersOfSalesSubmission` in `lib/sales-entry-server.ts` notifies every owner on each submit and each edit, and the route **awaits** it (a failure is logged, not thrown). A matched entry goes out as `SALES_SUBMITTED` ("🧾 Sales submitted — $405.95", with the cash and EFTPOS split). A mismatch goes out as `SALES_VARIANCE` instead, not as well. Both create an in-app notification and a push.
- Added `SALES_SUBMITTED` to `NotificationType`, `notification-routes.ts` (→ `/owner/attendance?shift_id=…`) and the "Sales Submitted" toggle in notification settings.
- The submitter is still left out when they are an owner, so test with an employee account.

### 2. Order templates take order categories only
- Order templates build shift tasks from their categories alone (`buildTemplateTasks` never copies their items), so a Sales Entry or plain task added to one never reached a shift.
- **Server:** `POST /api/checklist-templates/[id]/items` refuses any item on an `ordering` template unless it is a category row (`isOrderCategoryItem`, the `[category_id:…]` marker). The PUT refuses switching an order-template item to `sales_entry`. The message is `ORDER_TEMPLATE_TASK_MESSAGE`.
- **UI (owner + manager Task Management):** on an order template, Add Task, Sales entry and the mobile + button are hidden (`canAddTasks`). Any old "Additional Tasks" show an amber note that they don't reach shifts and should be moved.

### 3. Multiple receipt photos (migration 052)
- **`migrations/052_sales_entry_multi_photo.sql` (NOT RUN YET)** adds `ShiftSale.image_paths text[]` and backfills it from `image_path`.
- Up to **4 photos** per entry (`MAX_DOCKET_PHOTOS`). The camera takes one per tap; Gallery and Choose photos select several at once (`PhotoCapture` `onFiles`). Thumbnails can be removed before reading. **Read N photos** sends them all to the AI in **one call** (`ExtractInput.moreImages`, with prompt wording for several photos).
- Adding a photo after a read re-reads all of them. New photos on a saved entry replace its saved photos, and replaced files are deleted from storage.
- PUT stores `image_paths` and keeps `image_path` as the first. Before 052 is run it saves the first photo only, with a logged warning. GET returns `image_urls[]`. The cron purges every path.
- **Live-tested:** your receipt split into two photos (report + slip) → Sonnet, `ok`, 20/20 fields, slip read from its own photo, slip difference 0.

### 4. Theme redesign (impeccable, polish mode, following DESIGN.md)
- Violet, fuchsia and gradients removed from all Sales Entry UI ("The One Blue Rule", "The Token Rule"). Sales rows use the "next shift" treatment (1px Roster Blue at 30% over a 4% wash). There is no coloured 4px left border (banned by the craft floor).
- Badges: Sales Entry = default chip (blue wash and blue text); **New** = solid blue pill; mismatch = rejected chip (`--danger-light` / `--danger-fg`).
- **Task type picker:** a stacked radio list (it had been three squeezed columns). The selected type follows the selected-tab pattern: blue wash, blue edge, filled blue check, and a blue icon tile. Disabled types can be passed in.
- **`components/checklists/add-template-task-dialog.tsx`:** one shared Add Task dialog for owner and manager. The two had drifted (the manager's had no photo-proof option). Sections are Type → Details → Rules. Sales entry replaces the rule switches with one info note, and its button reads "Add sales entry". Auto-focus on open is turned off, because it drew a focus ring on the first option.
- **Employee dialog** is now a bottom sheet with Receipts → Figures → live safe-drop check (success or danger wash). The footer says why Submit is disabled. Suspect figures use the warning wash and a "Check" label.
- The summary card, My Shifts row, kiosk pop-up, roster button, audit row and settings card all use theme tokens.
- **Verified by rendering** a temporary preview route in headless Chrome at 500px and 1280px. Fixes from that look: the extra focus ring, the repeated "owner will be notified" line, and "together" in the default instructions. The preview route was deleted afterwards.

### Round 3 — 2026-10-31: Attendance drawer sales section fixed
- **Bug:** in the Attendance shift-checklist drawer (512px), the sales summary sat inside the narrow left column beside the status badge, and switched layout on the **window** width (`sm:`). On desktop it became a 3-column grid with the photos squeezed alongside, so the alignment broke. Photos opened a raw link in a new tab, and the signed links expired after 5 minutes.
- **Fix:** `SalesEntrySummary` is laid out with **container queries** (`@container`, `@sm:grid-cols-3`), so it follows its own width in the drawer, roster and dialogs. Structure: header (who, submitted/edited/locked, mismatch badge right) → figures, label over value → Receipts row of 64×80 thumbnails → mismatch reasons. In both Attendance pages it is a full-width row under the task header, and photos open in the drawer's existing image viewer (`onOpenImage={setActiveImageUrl}`). Signed photo links now last 30 minutes, and a broken image fetches fresh links once.
- Verified by rendering a copy of the drawer structure at 1280px and 500px in headless Chrome (temporary route, since removed).

### Round 4 — 2026-10-31: remove any photo, add more
- **Before:** saved photos had no remove button, and adding a photo to a saved entry silently replaced all of them.
- **Now (`sales-entry-dialog.tsx`):** one ordered list of photos, each `saved` (in storage) or `new` (on the phone, marked **Not read**). **Every photo has a ✕**. **Take another / Add more** (`PhotoCapture` `labels`) stays until there are 4. **Read all N photos** sends the kept ones as `keep_paths` with the new files, so one reading covers every photo. Removing photos without adding any lets the person resubmit straight away. Removed photos are deleted from storage on submit (the PUT already deletes paths that drop out of `image_paths`).
- **Server:** the extract route accepts `keep_paths` (must be `<business_id>/sales-task/…`, no `..`, 4 in total), downloads them with the new `downloadPrivateFile` in `lib/storage.ts`, and returns `image_paths` kept-first. The GET returns `image_photos: [{ path, url }]` so the editor pairs each photo with its path.
- **Not live-tested:** the storage download needs a signed-in session against Supabase. Check it in the app: open a submitted entry, remove a photo, add one, Read, Submit.

### Round 5 — 2026-11-05: several clerks per photo, safe drop per clerk, auto-read, auto note
(Builds on the user's own commit 19471e8, which had moved the dialog to per-clerk rows and dropped the safe-drop check.)
- **Several dockets in one photo.** The AI tool schema has a `clerks[]` array (`operator_label`, `cash_sales`, `eftpos_sales`, `nett_sales`, `safe_drop_total`, `safe_drop_slip_total`). The prompt says that every docket is its own entry. `DocketExtraction.clerks` falls back to the top-level docket when the model lists none (`normaliseClerks` in `lib/receipt-extract.ts`).
- **The safe drop is the cash that counts.** Per clerk: `cash_sales` = Less SAFE DROP (the cash picked up), `safe_drop_total` = the same value, and `drawer_variance` = POS cash − safe drop. POS cash is recovered from those (`clerkFiguresFromRow`), so **no migration**. With no safe drop entered, `cash_sales` = POS cash. Rows saved under the older rule (cash = POS) are still read correctly.
- **Mismatch per clerk:** `checkClerkSafeDrop` in `lib/sales-entry.ts` flags at |POS − drop| ≥ the owner limit (default $2.00, exactly $2 flags). The owner gets one `SALES_VARIANCE` notification **per flagged clerk**, titled "⚠️ Mismatch warning for Clerk 2", with the message "…safe drop was short by $3.00 (POS cash $122.00, safe drop $119.00)." If no clerk is flagged, one `SALES_SUBMITTED` goes out (multi-clerk summary when there are several clerks).
- **Dialog:** the Read button is gone, and photos are read straight after they are added. A **Try again** button appears only after a failed read. The columns are Clerk | POS cash | Safe drop | Card | Total. A flagged row turns red and shows the warning, and the footer names the mismatched clerks (submitting is still allowed).
- **Auto note:** `autoSafeDropNote` writes "Safe drop was short/over by $X (POS cash $A, safe drop $B)." or "Safe drop matches…". It updates as the figures change until the person types their own note. Clearing the note turns it back to automatic.
- **Summary card:** one block per clerk: POS cash, safe drop, card, "Short/Over $x", and the note.
- **Tests:** `lib/__tests__/sales-entry-clerks.test.ts` (new, 8) and 2 new route tests. Full suite: 84 files, 1713 tests pass; tsc clean.
- **Live-tested 2026-11-05 (real OpenRouter, Sonnet 5.5, no mock):** the real docket #2019 (Clerk 2: POS $76.20, drop $76.30) gave over $0.10, not flagged, ~12 s. A composite of that photo plus a rendered Clerk 1 docket (POS $122, drop $119) gave **both clerks**, Clerk 1 flagged short $3.00, ~16 s.
- **Not yet clicked through in a browser.**

### Round 6 — 2026-11-05: the owner approves or rejects each submitted entry
Owner's choices: totals count **approved only**; on reject the **employee fixes and resubmits** (even after clock-out); approve and reject from the **Sales page list, the Attendance drawer, and the notification**.
- **`migrations/054_sales_entry_approval.sql` (NOT RUN YET):** adds `ShiftSale.approval_status` ('pending'|'approved'|'rejected', default **'approved'**, so existing rows and owner-typed rows are unchanged), `approval_decided_by`, `approval_decided_at` and `rejection_reason`, plus a CHECK constraint and an index.
- **Submit** (`PUT …/sales`): the task row and every extra clerk row are set to `pending`, and the decision fields are cleared. `writeAdapting` drops the 052/054 columns on an older database.
- **Totals read approved only** through `approvedSalesQuery` / `fetchApprovedRows` (`lib/sales-approval.ts`) in: `lib/sales-rollup.ts` (SalesData), `/api/sales/summary`, `/api/sales/shifts` (the grid and calendar list), `/api/analytics/sales-report`, `/api/analytics/labour-vs-revenue`, `/api/dashboard/summary` and the WhatsApp sales tool. **Before 054 is run, each falls back to unfiltered**, so nothing breaks and everything counts as before.
- **Decision:** `POST /api/shift/[id]/checklist/[itemId]/sales/decision` (owner only, `requireRole('owner')`), with `{decision:'approve'}` or `{decision:'reject', reason}` (reason required, up to 500 characters). Logic is in `lib/sales-approval-server.ts`. It updates the task row and its clerk rows together, re-syncs the day's SalesData, writes an audit log, and notifies the employee (`SALES_APPROVED` / `SALES_REJECTED` → `/employee/shifts?shiftId=`). **Reject** sets the task back to `pending` (so it blocks a clock-out not yet made). Only `pending` entries can be decided (409 otherwise).
- **Editing:** `loadSalesTaskContext` reopens a **rejected** entry for its uploader even after clock-out or after the shift ends. An entry the owner **approved** (`approval_decided_at` set) is read-only.
- **List:** `GET /api/sales/approvals?status=pending|rejected|approved` or `?shift_id=` (owner). Each entry has name, **Employee ID** (`employee_id`), submitted/edited times, edit count, clerks, cash/card/total, mismatch, photo count and rejection reason.
- **UI:**
  - `components/sales/sales-approvals.tsx` sits at the top of the owner's Sales page, with Waiting / Sent back / Approved tabs. A row opens a review sheet with the full summary card and Approve / Reject.
  - `?review=<shift_id>` opens that entry; owner `SALES_SUBMITTED` / `SALES_VARIANCE` notifications now link there and say "Tap to approve or reject."
  - `components/sales-entry/sales-approval-actions.tsx` provides the badge, the decided-by line and the Approve / Reject buttons (reject asks for the reason).
  - `SalesEntrySummary` (Attendance drawer and roster) shows the Employee ID, the status badge, the decision line, and the buttons when `can_decide`.
  - My Shifts row and dialog: "Waiting for the owner to approve" or "The owner sent this back: '…'", with **Fix sales** / **Resubmit for approval**.
- Notification settings gained "Sales Rejected" / "Sales Approved".
- **Tests:** `lib/__tests__/sales-approval.test.ts` (8), plus a pending assertion in the route test. Full suite: 85 files, 1721 tests pass; tsc clean.
- **Not tested against the database or in a browser:** 054 must be run first.

### Round 7 — 2026-11-05: one form shape, owner photo reading, phone-first dialog
- **The employee form now matches the owner's Add daily sales fields exactly: Clerk, Cash sales, Card sales, Notes** (the separate POS cash and Safe drop columns from round 5 are gone). **Cash sales = the safe drop** (the cash picked up). When a docket is read, the POS cash is kept **hidden** in the row (`pos_cash`) and is used only for the mismatch check and the auto note. Hand-typed rows send `pos_cash_sales: ""`, so there is no check and no warning. `clerkFiguresFromRow` reads hand-typed rows (drawer_variance null, cash = drop) as "nothing to check".
- **Shared mapper `clerkRowsFromReading`** (`lib/sales-entry.ts`): AI clerks → `{operator_label, cash_sales (= drop, else slip, else POS), eftpos_sales, notes (auto), pos_cash_sales}`. Both forms use it.
- **Owner Add daily sales (`components/sales/shift-form-panel.tsx`): AI photo reading is on.** The old `NEXT_PUBLIC_DOCKET_PHOTO_ENABLED` gate is replaced by `useDocketReading()`, which calls the new `GET /api/sales/dockets/extract` → `{configured}` (true when an OpenRouter/Anthropic key is set, so the stub is never shown); the env flag still forces it on. The photo is offered on any new day (`records.length === 0`), not only with a single row. **A photo with several clerk dockets fills one row per clerk** (blank rows first, then appended; saved rows are untouched), with cash sales = safe drop and the note written. The drawer/GST detail fills only when one clerk was read. The docket-upload error styling moved to theme tokens.
- **Employee dialog (impeccable adapt, phone first):**
  - Each clerk is a card on the phone: name and ✕ on one line, Cash and Card side by side (`$`-pinned, right-aligned, tabular, the owner's ledger-cell style), a 2-line Notes box so the auto note reads in full, the row total, and a red border plus a warning line on a mismatch.
  - Empty state: a dashed drop zone with Take photo / Gallery.
  - Photos: a swipeable strip with 44px remove targets, and "Reading" on a tile while the AI works.
  - Footer on the phone: status message and total, then **one** full-width Submit (Close is hidden while editing, since the sheet has ✕ and swipe), with safe-area bottom padding.
  - From 640px it is the owner form's six-column grid.
- **Verified by rendering** (temporary preview route, since deleted) at 390px and 360px phone width (via iframe, because headless Chrome's minimum window is wider) and at 1280px. Fixed from that look: footer order, the duplicate Close, the truncated note, and oversized thumbnails.
- Tests: 3 new cases in `sales-entry-clerks.test.ts`. 85 files, 1724 tests pass; tsc clean.
- **The owner form's photo flow was not rendered** (it needs a signed-in owner). Check it in the app.

### Round 8 — 2026-11-05: photo strip redesign (UI only; behaviour unchanged)
- **"+" tile** at the end of the photo strip, the same size as the thumbnails (`TILE`): dashed Roster Blue, plus icon only on phones, "Add photo" caption from 640px. It opens a plain `accept="image/*" multiple` input (no `capture`), so the phone's own picker offers camera or library. A spinner shows while a photo is being prepared. It disappears at 4 photos. It replaces the "Take another / Add more" buttons.
- **Reading status moved under the strip**, as a full-width `role="status"` line: "Preparing photo…", "Reading N photos. The figures fill in below.", or, after a failure, a warning plus **Try again**. It is no longer shown beside the add button.
- **Per-photo state on the tile:** while reading, the photo dims and a thin blue scan line sweeps down it (`animate-receipt-scan` in `app/globals.css`, off under reduced motion) with a "Reading" badge. An unread photo gets an amber border and a "Not read" badge.
- **Remove button:** a 24px dark translucent ✕ disc inside the photo's top-right corner, inside a 44px hit area; it turns rose on hover and fades while busy. Previously a white disc hung outside the corner.
- Verified by rendering (temporary preview, since deleted) at 390/360px and 1280px: the resting, preparing and reading states. The failed state was not captured because headless timing would not reach it.

### Round 9 — 2026-11-05: clock-out problems reported by users
**Live data (read only):** 12 sales tasks in 21 days, 2 submitted and 10 pending. No submitted-but-pending tasks, no shift with two sales tasks, and every rostered person has an app login. One person had **two sales-task shifts on 3 Nov (05:00–13:00 and 16:00–00:00)**. A deeper attendance query was refused by the permission system and was not retried.

| # | Problem | Why it happened | Fix |
|---|---|---|---|
| 1 | **Clock-out checked the wrong shift** on a day with two shifts | `resolveActiveOrClosestShift` picks the shift whose **start** is nearest to *now*. At 13:10 after 05:00–13:00, the 16:00 start is nearer, so the gate asked for the **evening** shift's sales and tasks (not yet due) and refused. The morning entry was ignored, and `lockShiftSales` locked the wrong shift. The same applied to the general checklist and order gates. | New `resolveClockOutShift(shifts, tz, openClockIn)` in `lib/shift-utils.ts`: measures from the open clock-in time to each shift's whole span. Used for CLOCK_OUT in `/api/attendance/kiosk` and `/api/attendance/me`. The old picker is kept for clock-in and orders. |
| 2 | Told "submitted, you can clock out", but the kiosk still refused | The submit route only **logged** a failure to mark the task `done`. The gate read only the task status. | The gate (`validateClockOutSales`) now trusts the saved ShiftSale: a submitted, not-rejected entry passes and the task is repaired to `done`. The submit route tries the update twice. |
| 3 | After the owner rejected an entry, the kiosk said "You have not submitted your sales" | Rejection sets the task back to `pending`; the gate and the pop-up had one message. | The gate returns `rejected` plus the reason; the message starts `Sales Entry Required: the owner sent your sales back. "…"`. The kiosk pop-up reads "Sales sent back" with the reason and "Resubmit for approval" steps, and the blocked push says the same. |
| 4 | The kiosk sales pop-up could close itself after a few seconds | The PIN screen's 15 s auto-reset kept running behind the pop-up. | The pop-up restarts the reset at 30 s. |

Tests: `lib/__tests__/clock-out-sales-gate.test.ts` (8), including the 13:10 two-shift case reproduced with the old picker. 88 files, 1758 tests pass.
**Still by design:** the kiosk cannot take the photo, so the person must submit from their phone (gap 4 above), and there is no skip.

### Round 10 — 2026-11-05: forgotten clock-outs (owner's rules)
**What really happened before:** the next day the kiosk offered "Clock In (New Shift)" (`lib/attendance-logic.ts`: different day and more than 14 h since the last event), so nobody was stuck. But yesterday's shift stayed clocked in for ever, its Sales Entry stayed pending for ever, and nobody was told.

**Owner's rules, now built (`lib/forgotten-clock-out.ts`):**
- **Still clocked in after the shift ended:** the person gets `SHIFT_STILL_CLOCKED_IN` at 15 min and again at 2 h ("Your shift ended at 20:30… Enter your sales first, then clock out").
- **Declared forgotten** when they clock in again for a new shift (kiosk and `/attendance/me`, after the response) or, via the cron sweep, when the 16 h task window closes and they are still clocked in. Then:
  - an unsubmitted (or rejected) Sales Entry becomes `not_done` with the reason **"Not submitted — forgot to clock out"**;
  - owners get `FORGOT_CLOCK_OUT` ("⚠️ Wenuka forgot to clock out… Correct the hours in Attendance. Their sales were NOT submitted — enter them on the Sales page.");
  - the person gets one too.
  - It happens once per shift (deduped on the notification).
- **The open clock-in is not closed automatically**, so no hours are invented; the owner corrects it in Attendance.
- **The sales gate ignores a task with that note**, so a later clock-out is not blocked by it.
- **Sales reminders repeat every 10 minutes**, from the owner's lead time (Settings, stored 30) until submitted, clocked out, or 1 h after the end. They are only sent to someone clocked in for the shift (`isStillClockedIn`).
- Cron: `sweepForgottenClockOuts` runs **last** in `/api/cron/shift-reminders` (every 5 min).
- New notification types `SHIFT_STILL_CLOCKED_IN` and `FORGOT_CLOCK_OUT` (routes; a "Forgot to Clock Out" toggle in notification settings).
- Tests: `lib/__tests__/forgotten-clock-out.test.ts` (12). 89 files, 1770 tests pass. **Not tested live.**

### Round 11 — 2026-11-06: staff submit failed with `ShiftSale_reviewed_by_fkey`
- **Cause:** `ShiftSale.reviewed_by` and `ShiftSale.entered_by` reference `"User"(user_id)`, but **plain employees have no `User` row**: they live in `Employee` only (see `lib/auth.ts`). Live data: 13 of the 23 staff with an app login have no `User` row. The submit route wrote their login id into both columns, so every staff submit was refused. Owners and managers have `User` rows, so owner tests never showed it.
- **Fix:** the submit route looks up the `User` row and writes `reviewed_by` / `entered_by` only when it exists (`userRef`). Otherwise both are null, and the person is identified by `entered_by_employee_id` (always set). The approve/reject alert falls back from `entered_by` to `Employee.user_id`. The uploader check already skipped a null `entered_by`.
- Every live `User` FK (from the API schema): Approval.manager_id, AttendanceEditRequest.reviewed_by, ComplianceSubmission.entered_by, ShiftSale.entered_by, ShiftSale.reviewed_by, ShiftSwapRequest.manager_id, UserCustomRole.user_id, **UserNotificationPreference.user_id** (staff saving notification settings will hit the same error, not fixed yet), VisitorLog.voided_by. AuditLog and notifications have none.
- Tests: 2 new route tests (no User row → both null; owner → both set). 91 files, 1816 tests pass.

### Round 12 — 2026-11-06: every staff "User" foreign key, fixed for good
- **`migrations/056_staff_user_references.sql` (NOT RUN YET)** re-points four columns from `"User"(user_id)` to `auth.users(id)`, where every signed-in person, staff included, has a row:
  - `ShiftSale.entered_by` and `ShiftSale.reviewed_by` (staff Sales Entry);
  - `UserNotificationPreference.user_id` (staff notification settings);
  - `ComplianceSubmission.entered_by` (manual compliance logs).
  Existing values stay valid, because `"User".user_id` is the auth id. The new constraints are `…_auth_fkey`, added NOT VALID and then validated.
- **Code works before and after 056:**
  - Sales submit writes the real login id. On `(reviewed_by|entered_by)_fkey` it retries with both null (`writeAdapting`), and the person stays named by `entered_by_employee_id`.
  - Manual compliance log: on `entered_by_fkey` it retries with `entered_by` null (`lib/compliance-engine.ts`).
  - Notification preferences: a foreign-key error now returns 409 with "Notification settings cannot be saved for staff accounts yet… migration 056", instead of the constraint name. **Staff preferences only start working once 056 is run.**
- Checked and left alone (written only by owners, managers, supervisors and custom roles, who all have `User` rows): Approval.manager_id, AttendanceEditRequest.reviewed_by, ShiftSwapRequest.manager_id, UserCustomRole.user_id, VisitorLog.voided_by.
- Tests: the route test retries after a foreign-key error; the preferences test covers the 409 case. 91 files, 1817 tests pass. The migration SQL has not been run anywhere yet.

## 2026-11-06 — Must be clocked in to enter sales
- **Bug:** someone who wasn't clocked in could submit a Sales Entry. My Shifts showed "clock in" in the shift details dialog, but `SalesEntryTaskRow` doesn't use the page's `canTickTasks`, and the server only checked the shift's time window.
- **Fix (server):** `loadSalesTaskContext` (lib/sales-entry-server.ts) sets `readOnlyReason = NOT_CLOCKED_IN_MESSAGE` when the assignee isn't clocked in. `isClockedInForShift` treats the person as clocked in when their latest `AttendanceLog` event since 4h before the shift start is CLOCK_IN, BREAK_START or BREAK_END. Going by the latest event means clocking out and back in still counts. This covers GET (`can_edit: false` plus the reason in the dialog), POST …/sales/extract (photo read) and PUT …/sales (submit), all returning 403 with the message.
- **Exception:** an owner-rejected entry (`reopened`) can still be fixed after clock-out, as 054 intends.
- **Client:** `SalesEntryTaskRow` invalidates the sales-task query when the dialog opens, so a clock-in that just happened is picked up despite the 30s staleTime.
- **Tests:** lib/__tests__/sales-entry-clock-in.test.ts, 8 tests. Full suite 1848/1848.
- **Not changed:** the ordinary task PATCH route still only checks the time window on the server; clock-in is enforced only in the client there.

## 2026-11-06 — Owner review: empty dialog, hidden list on laptops, menu badge
- **Empty review dialog from the notification.** Shift `79b741b7…` had two ShiftSale rows: an older *rejected* one whose ShiftChecklistItem (`850c41a1…`) no longer exists, and the new *pending* one. `GET /api/sales/approvals?shift_id=` sorted oldest first, so the link opened the orphan. Its details returned 404, and `SalesEntrySummary` rendered `null`.
  - The API now drops entries whose checklist item is gone, in every mode. For `shift_id=` it sorts pending first, then newest.
  - `SalesApprovals`: when a link finds nothing, it shows a toast ("no longer available") and clears `?review=`. It also switches to the tab of the opened entry.
  - `SalesEntrySummary` has a new `showLoadError` prop. It shows an error with "Try again", but only in the owner's review dialog. Roster and attendance screens still show nothing for people without access.
  - The orphan row is still in the database (rejected, so it isn't in the totals). It wasn't deleted.
- **Approvals list missing on a laptop.** `<main>` in dashboard-layout is a full-height flex column. An `overflow-hidden` child has a min-height of 0, so it got squeezed when the page was taller than the window. Fixed with `shrink-0` on the SalesApprovals section and the SalesCalendar root. The grid scrolls inside its own box by design and was left alone.
- **Menu badge.** `components/sales/use-pending-sales-approvals.ts` calls `GET /api/sales/approvals?count=1` (owner only, every 60s and on window focus). It uses the key `["sales-approvals","count"]`, so approving or rejecting refreshes it straight away.
  - Sidebar: a count pill on Sales, and on its group while the group is closed. On the collapsed rail it's a dot on the icon.
  - Mobile: a dot on the Sales tab, or on More if Sales isn't in the bar, and a count in the drawer.
  - The Waiting tab on the Sales page also shows the count.
- **Tests:** lib/__tests__/sales-approvals-route.test.ts, 4 tests. Full suite 1852/1852. eslint is clean apart from an error that was already at sidebar.tsx:602.
- **Not checked in the browser.**

## 2026-11-07: One clerk at a time, default clerks, read only new photos

### Each clerk is submitted and approved on its own
- **Problem:** the owner approved the whole entry at once, and an approved entry was locked. In a supermarket with two registers, clerk 2 (closing later) could not be added once clerk 1 had been approved.
- **Model:** each clerk is still its own `ShiftSale` row. Clerk 1 has `checklist_item_id`; the others have it null. Each row now carries its own `approval_status`.
  - `entryApprovalStatus(rows)` (lib/sales-approval.ts) rolls them up: rejected if any clerk is sent back, else pending if any is waiting, else approved.
- **Context** (`loadSalesTaskContext`, lib/sales-entry-server.ts):
  - It loads every clerk row and adds `rows`, `approval` and `onlyRejected`.
  - "Approved, can no longer be changed" no longer locks the entry. The entry stays open until clock-out, the shift window closing, or not being clocked in.
  - A sent-back clerk can still be fixed after clock-out (`onlyRejected`). In that mode no clerk can be added.
- **PUT …/sales** matches rows by `shift_sale_id`:
  - An approved clerk is ignored, even if it is sent.
  - A clerk without an id is inserted.
  - An open clerk that is no longer sent is deleted. The delete is guarded with `checklist_item_id IS NULL` and `approval_status <> 'approved'`.
  - Clerk 1's row is never deleted; it is reused for a new clerk instead.
  - Photos on approved clerks stay theirs. The other photos on screen go to the clerks written now.
  - The owner is notified only about the clerks written now. If every clerk is approved and nothing new is sent, the submit is refused with a 400.
- **Owner decision** (`decideSalesEntry`) covers the clerks waiting (`IN waitingIds AND approval_status = 'pending'`). It never touches a decided clerk. Its 409 messages say what is going on.
- **Clock-out gate and forgotten clock-out:** a sent-back clerk can be any row on the shift, not only clerk 1's.
- **GET …/sales** now returns:
  - per clerk: `approval_status`, `rejection_reason` and `can_edit`;
  - for the entry: `approval.{waiting, approved, rejected}` counts, `only_rejected` and `default_clerks`;
  - `image_photos[].locked`.
- **GET /api/sales/approvals** groups by shift.
  - Each tab lists the shifts with a clerk in that state, showing only those clerks. A second register's clerk shows under Waiting on its own.
  - `shift_id=` returns the whole entry, clerk 1 first.
  - `count=1` counts shifts with a clerk waiting.
- **Dialog:**
  - Each clerk shows a chip: Approved (locked, counted in totals), Waiting for owner, or Sent back with the reason.
  - Locked clerks and their photos can't be edited or removed.
  - "Add another clerk" is hidden in `only_rejected` mode.
  - The submit button names what is being sent: "Submit Clerk 2", "Submit 2 clerks" or "Resubmit sales".
- **Owner review:** the buttons read "Approve 2 clerks" or "Send back 2 clerks", with a note that decided clerks keep their decision. The summary shows each clerk's own badge.

### Default clerks per entry (migration 057, NOT run yet)
- `Business.sales_entry_default_clerks` int, default 2, CHECK 1–10.
- Settings → Sales Entry has a −/+ stepper.
- `/api/business/sales-entry-settings` GET/PATCH. Before 057 it reads 2 and the other settings still save.
- The form opens with that many rows, padded after the saved clerks. Blank rows are never submitted.

### AI reading: only new photos, cheaper retries, real progress
- `…/sales/extract` reads only the new `file`s. `keep_paths` are checked for ownership and returned in order, never downloaded or sent again. It returns `read_count`.
- The client merges the reading with `mergeReadClerks` (lib/sales-entry.ts):
  - a clerk with the same name has its empty fields filled (for example, a slip photographed after the docket);
  - otherwise the next blank open row is filled, else a row is added;
  - locked rows and notes the person typed are never touched.
- lib/receipt-extract.ts: a 429 (busy) or a network failure/timeout is no longer retried on Opus. Only a reply with no reading still falls back once. Before, a timeout could cost up to two minutes of waiting and an Opus call.
- **Loading UI:** a three-step panel (Preparing → Uploading n% → Reading).
  - Upload progress is real, using XHR `upload.onprogress`.
  - An elapsed-seconds counter appears while reading. After 20s it says the read is taking longer and that the figures can be typed in.
  - The panel says photos already read are not read again.

### Tests
- New: sales-per-clerk (10), sales-extract-new-only (4), per-clerk PUT cases in sales-entry-task-route (4), and the retry rules in receipt-extract-openrouter (3).
- sales-approvals-route was rewritten for grouping, including the two-register case.
- Mocks gained `.is` and `.neq`.
- Full suite: 1890/1890. tsc is clean. The lint problems in these folders were all there before; none are on changed lines.

### Not done
- Browser and device check of the dialog and the owner review.
- Migration 057 on the database.

### 2026-11-07 (later): No lock after approval until clock-out (user's request)
- **Before clock-out every clerk can be edited or removed, approved ones included.**
  - An approved clerk sent back unchanged (name, cash, card, safe drop, variance, notes, photos) is left alone and stays approved.
  - A changed one is saved and goes back to pending, so the owner approves the figures that count.
- The form only reports what really changed:
  - "Changed — goes back to the owner" chip on an edited approved clerk;
  - "Nothing has changed" blocks an empty submit;
  - the button reads "Submit Clerk 2" or "Save changes".
  The change check compares against a snapshot taken when the form opened.
- **Removing only an extra clerk** deletes it and updates the totals (removal-only submit). Clerk 1 alone can't be removed: "Change its figures instead".
- **After clock-out:** as before, only sent-back clerks can be fixed, and nothing can be added or removed.
- **Tests:**
  - An unchanged approved clerk is not written.
  - A changed one goes back to pending.
  - Nothing changed returns 400.
  - An approved extra clerk can be removed before clock-out.
  - Full suite: see below.


### 2026-11-07: Compact sales entry in shift task lists, full entry in a dialog
- The full `SalesEntrySummary` was squeezed into narrow task rows: the roster's Edit Shift → Checklist, and the attendance shift view.
- New `components/sales-entry/sales-entry-compact.tsx` (`SalesEntryCompact`) shows one small card:
  - who entered it;
  - an approval badge and a mismatch badge;
  - the total and the number of clerks (only for people allowed to see figures), with "n waiting" when some clerks are still waiting;
  - when it was submitted and how many times it was edited;
  - **View details**, which opens a sheet dialog with the full `SalesEntrySummary`: per-clerk figures and statuses, the POS check, notes, receipts, and the owner's Approve / Send back.
- Clicks don't reach the task row underneath; React bubbles through portals, so they are stopped.
- An approve or send-back closes the dialog. A receipt opens the page's own image viewer, where there is one.
- Used in app/owner/roster, app/manager/roster, app/owner/attendance and app/manager/attendance in place of the inline summary.
- tsc and eslint are clean. The detector reports only advisory 13px sizes, which are on DESIGN.md's Small step. 1892 tests pass. Not checked in the browser.

### 2026-11-08: Clerk names, done only when every clerk is approved, no Required switch
- **"1 clerk" confused owners:** they read it as "Clerk 1", then saw Clerk 2 in the details. `SalesEntryCompact` now names the clerks ("$404.95 from Clerk 2") and shows "1 more clerk still to enter" when one is missing.
- **Task status follows the clerks** (`salesTaskProgress` in lib/sales-approval.ts, `syncSalesTaskStatus` in lib/sales-entry-server.ts):
  - **done** (the tick, progress counts): every clerk the shift needs (`Business.sales_entry_default_clerks`, default 2) is entered and approved;
  - **pending** otherwise;
  - the status is set after a submit, an owner decision, or a clerk removed. Submit no longer marks the task done.
- **Clock-out** (`validateClockOutSales`) needs every clerk entered and none sent back. Waiting for approval does NOT block.
  - New message: "Sales Entry Required: enter 1 more clerk in My Shifts (one per register) before clocking out."
  - The old "heal to done" step is gone.
  - `validateClockOutChecklist` (the general required-task gate) now skips sales_entry items, so a task waiting for approval can't hold anyone at the kiosk.
- **Reminders** ("Enter your sales") stop once every clerk is entered.
- **Forgotten clock-out** treats "fewer clerks than needed" as not submitted.
- **My Shifts row** reads one of:
  - "Not submitted — enter all 2 clerks before you clock out"
  - "Clerk 1 entered · enter 1 more clerk before you clock out" (button: "Add next clerk")
  - "Clerk 1, Clerk 2 submitted · waiting for the owner to approve. You can clock out."
  - "All 2 clerks approved"
- **Dialog:** a banner "This shift has 2 clerks. Enter 1 more…", and the success toast says how many clerks are left.
- **Roster Edit Shift → Checklist** (owner and manager): the Req switch is hidden for Sales Entry, which is always required. The task PATCH already refused to make it optional.
- **Tests:** salesTaskProgress (3), checklist-gate-sales (2), clock-out gate per clerk (3). The obsolete "submit ticks done" and "clock-out heals to done" assertions were replaced. 1900 pass.
- **IMPORTANT:**
  - Until migration 057 runs, every business reads 2 clerks needed and the owner cannot change it. A one-register venue's staff would be blocked at clock-out until they enter a second clerk.
  - Tasks already marked done for entries still waiting stay done until their next submit or decision.

### 2026-11-08: Approve from the Sales table and calendar; phone agenda view
- **Problem:** `/api/sales/shifts`, which feeds the table and the calendar, returns approved rows only. Staff entries waiting for approval never reached either view; the owner could only act on them from the queue at the top.
- `components/sales/use-waiting-sales.ts`:
  - groups waiting and sent-back entries (from /api/sales/approvals) by trading date, filtered to the period on screen;
  - owner only;
  - uses the same query keys as the SalesApprovals queue, so a decision anywhere refreshes everything.
- `components/sales/waiting-entry.tsx` (`WaitingEntry`):
  - an amber card when waiting, rose when sent back;
  - shows the status chip, who entered it and when, one line per clerk (name, cash, card, mismatch), and "Not in totals yet" with the total;
  - **View** opens the full entry in a dialog (SalesEntrySummary);
  - **Approve / Send back** use SalesApprovalActions, which covers the clerks waiting; a sent-back entry shows the reason instead.
- **Table** (sales-grid): waiting entries sit in a full-width row under their day. A day with only waiting entries says "Staff sales waiting for approval — below" instead of "Add sales". Totals stay approved-only.
- **Calendar** (sales-calendar):
  - the day cell shows an amber "$X waiting" marker (rose "n sent back");
  - a day with only waiting entries opens the day instead of Add;
  - the day dialog lists the waiting entries first, with Approve / Send back.
- **Phone** (<768px):
  - `components/sales/sales-agenda.tsx` replaces both views with one agenda: day cards, most recent first;
  - each card shows the date (and today), the day total with cash and card, one row per clerk, waiting entries with inline approve, and full-width Edit and Delete (48px);
  - future days are left out unless something is recorded; empty past days fold behind "Show n days with nothing entered";
  - the period's cash / card / total sit at the bottom;
  - the view switch is hidden on phones.
- **Sales page:** the views also show when only waiting entries exist in the period (`hasAnything`).
- **Checks:** tsc and eslint are clean. The detector reports only advisory 11 / 13px sizes. 1900 tests pass. **Not checked in the browser:** it needs an owner login.

### 2026-11-08: Live staff entries, and the approvals panel reduced to a bar
- **Live:** `components/sales/use-sales-live.ts` (owner, on the Sales page) subscribes through Supabase Realtime to:
  - `ShiftSale` (filtered by business_id);
  - `ShiftChecklistItem` (filtered to item_type=sales_entry; the task's status changes on every submit and decision).
  A burst of changes is folded into one refresh of sales-approvals, sales-shifts, sales-summary and sales-task.
  - `ShiftSale` only sends events after **migration 058** (adds it to the supabase_realtime publication). It is written, NOT run.
  - Until 058 runs, the task-row events carry the update. The roster already relies on ShiftChecklistItem being in the publication.
  - Last resort: the waiting lists poll every 60s and refetch on window focus.
- **Approvals panel → attention bar** (`SalesApprovals`, rewritten):
  - When something is waiting: an amber-edged bar, "N staff entries waiting for your approval · $X not in the totals yet (· n sent back)", with a **Review** button.
  - When nothing is waiting: one quiet line, "No staff sales waiting", with **History**.
  - **Review / History** opens a sheet with Waiting / Sent back / Approved tabs and counts, covering ALL dates.
    - Waiting and Sent back show dated `WaitingEntry` cards with View / Approve / Send back.
    - Approved shows dated rows that open the entry.
  - The `?review=` notification link still opens the entry directly.
  - Approving day by day happens on the table, calendar and phone agenda rows.
- **Checks:** tsc and eslint are clean; 1900 tests pass. Not checked in the browser (needs an owner login).

- 2026-11-08: migrations 057 and 058 applied via Supabase MCP (apply_migration) and verified: column default 2 with CHECK 1-10 on all 8 businesses; ShiftSale and ShiftChecklistItem both in supabase_realtime.

### Round 13 — 2026-11-10: "after 8:30 PM the app won't let me enter sales or clock out"

**Report:** Zarif (GPP0008, shift 14:00–20:30 on 10 Nov) messaged at 20:38 with photos of both dockets: sales could not be entered, so clock-out was blocked.

**What the data showed (Supabase logs + tables):**
- Clocked in 14:44, never clocked out. At 20:36 the kiosk blocked clock-out with `SALES_ENTRY_REQUIRED` for the 10 Nov shift (`2107b40b…`), which was correct.
- At 20:35:52 My Shifts opened **the 9 Nov shift** (`6060ac16…`, also 14:00–20:30) and its sales task. Its 16 h window had closed and it was already `not_done` / "Not submitted — forgot to clock out". So the dialog said "This shift has finished", and Zarif took that to mean today's shift.
- The server would have allowed today's entry (published, clocked in, inside the window). No photo was ever uploaded.
- The same thing happened on 9 Nov: clocked in, no clock-out, no sales.

**Root cause (`components/shifts/use-my-shifts.ts`):** the tab lists are separate queries. Only `ongoing` and `active-window` refetch every minute; `history` loads once, and the app sets `refetchOnWindowFocus: false`. With the page open all shift, at 20:30 the `ongoing` refetch dropped today's shift, and the stale `history` (loaded at 14:44) did not have it yet. **Today's shift vanished from every tab**, and the top of History was yesterday's identical-looking, locked shift.

**Fix:**
- `lib/shift-utils.ts` `sortMyShiftTabs()`: the tabs are built from the active-window shifts (yesterday to tomorrow, refetched every minute) plus the tab queries, so a shift that just ended is always listed.
- While still clocked in, the shift being worked (`activeShift`, which already stays active for 16 h after the end) stays under **Ongoing** after its end time, instead of jumping to History.
- `lib/sales-entry-server.ts`: the closed-window message now names the day: "This is the shift on Mon 9 Nov, which has finished… If you are on a shift now, open it from Ongoing in My Shifts."
- Tests: `lib/__tests__/my-shifts-tabs.test.ts` (5) replay the exact case. tsc clean; 100 files and 1905 tests pass. **Not checked on a device; uncommitted; needs a Vercel deploy.**

**Data left for the owner (not changed by code):** 10 Nov: Zarif is still clocked in and sales are not entered. Until the deploy, a full app reload shows today's shift in History, and its sales can be entered until 12:30 on 11 Nov; then clock out and correct the hours. 9 Nov: sales are recorded as not submitted, so enter them on the Sales page and fix the hours in Attendance.

### Round 13 — 2026-11-10: phone Sales page tidy-up (impeccable, owner's brief)
- **Header (phone, < 768 px):** Export and Add daily sales are 44 px icon buttons with aria-labels, on the same row as the Week / Fortnight / Month tabs (tabs `px-2.5` on phones so it all fits at 360 px). New `DashboardLayout` prop `hideActionsOnMobile` drops the separate actions row on phones; labelled buttons stay from 768 px.
- **Day card (`sales-agenda.tsx`):** a one-line header ("Mon 9 Nov 26 · Today", total, **⋮ menu** with Edit day / Delete day). The bottom Edit/Delete bar is gone, and so is the weekday eyebrow above the date. Clerk rows sit on **one line** in an aligned grid (Clerk | Cash | Card | Total), with column labels once per card. A "Day" row is added for several clerks; a single clerk shows Cash and Card only (the header carries the total).
- **Staff entries (`waiting-entry.tsx`, new `layout` prop):**
  - `agenda`: a day holding only a sent-back or waiting entry no longer gets an empty day card around a nested card. The entry is the card, with chip, date and total on one line, then who/when, one line per clerk, the reason, and View entry (plus Approve / Send back when waiting).
  - `agenda-inline`: on a day that also has approved sales, a flat tinted section of the day card.
  - `default` (laptop table and calendar) is unchanged; the dialog was extracted into `EntryDialog`.
- Verified by rendering a temporary preview (since deleted) at 390 and 360 px. Fixed from that look: the toolbar wrapping at 360 px and clerk names truncated by fixed-width columns. **Not checked on a real phone.**

### Round 14 — 2026-11-10: one summary card replaces the three metric cards
- `components/sales/sales-summary-strip.tsx` (new), used at the top of the Sales page instead of three `MetricCard`s (Cash, Card, Total). It shows the total (large) with the sale count; **Cash and Card side by side on one line** with their share in %; and a thin split bar (cash in Roster Blue, card the same blue at 30%; a grey track when empty). On a laptop: total left, cash and card right, bar full width. On a phone, about 175 px where the three stacked cards took about 300.
- The duplicate Cash / Card / Total box at the bottom of the phone agenda was removed.
- Verified by rendering a temporary preview (since deleted) at 390, 360 and 1000 px with typical, large and empty figures. Not checked on a real phone.

### Round 15 — 2026-11-10: pinned header on the phone Sales page
- New `components/sales/sales-pinned-header.tsx` wraps the toolbar (children) and the summary card. **Phone (< 768 px):** the toolbar (period tabs, Export/Add icons, date row) is `sticky` inside the layout's `<main>` scroller. It is pinned at `-top-3` with `-mt-3`/`pt-4` (`sm:` 4/5), so the main's top padding no longer lets the list show above it. Background is paper at 95% with a blur.
- Once the full summary card has scrolled up under the toolbar (checked on scroll, rAF-throttled, phone media query only), a **compact one-line summary** (`SalesSummaryStrip variant="compact"`: total · Cash · Card, split bar as the card's bottom edge) fades in pinned under the toolbar. It is **absolutely positioned over the list, not in the flow**: swapping heights in place would make the list jump and, on short lists, flip back and forth. From 768 px nothing is pinned.
- **Fixed on the way:** on a 390 px phone the date row overflowed and "Today" was cut off (the label had `min-w-56`). The label now takes the remaining width on phones (`min-w-0 flex-1 truncate`, `md:min-w-56`).
- Verified with a CDP-driven headless Chrome (real scroll of `<main>`, 390×844 at 2×) at rest, mid-scroll and deep scroll; the gap above the pinned bar was found and fixed that way. The temporary preview is deleted. Not checked on a real phone.

### Round 16 — 2026-11-10: day details sheet; roster "Invalid Date"
- **Bug: "Invalid Date" in the roster's Sales Entry details** (`components/sales-entry/sales-entry-compact.tsx`). The dialog built ``new Date(`${shift_date}T00:00:00`)``, but `shift_date` is stored as a timestamp (`2026-11-08T00:00:00`), giving `…T00:00:00T00:00:00`. It now uses the date part, `tradingDateSentence(shift_date.slice(0, 10))` → "Sun 8 Nov 26". Searched the codebase: no other place builds dates this way.
- **New `components/sales/sales-day-sheet.tsx`:** tapping a day card on the phone agenda (the header and clerk rows are one stretched button; the ⋮ menu sits above it with `z-10`) opens a bottom sheet with:
  - the day's Cash · Card · Total on one line;
  - per clerk: figures, how it was entered (staff sales entry / docket photo / typed in) and by whom and when (one sentence);
  - the safe-drop check from `drawer_variance` (green match, rose when flagged), the note, and the docket photo via `/api/sales/shifts/[id]/image` (shown once per shared photo; tap for full size; a failed load becomes "Photo unavailable"; purged photos say so);
  - Edit day / Delete day in the footer.
- Verified with CDP-driven headless Chrome (390×844 at 2×, tapping the card). The temporary preview is deleted. 100 test files pass. Not checked on a real phone.

### Round 17 — 2026-11-13: owner Edit / Delete on a SENT-BACK entry
- **Owner's rules:** **Edit** = correct the figures and approve in one step (counts at once, task closes, employee told "corrected and approved"). **Delete** = discard; the task goes back to "not submitted" and the employee is asked to enter it again.
- **Server:** `ownerFixAndApprove` / `ownerDiscardSentBack` in `lib/sales-approval-server.ts`; route `app/api/shift/[id]/checklist/[itemId]/sales/sent-back` (PUT / DELETE, `requireRole('owner')`).
  - Only clerks currently `rejected` are touched; approved or waiting clerks keep their state.
  - Edit keeps the docket's POS cash and re-checks the safe drop (`clerkFiguresFromRow` + `checkClerkSafeDrop`): it updates `safe_drop_total` / `drawer_variance` / `variance_flagged` when a docket was read.
  - Delete hands the task's `checklist_item_id` to a surviving clerk when the task's own row is the one removed, unlinks the task first, and deletes photos no survivor uses.
  - Both run `syncSalesTaskStatus`, `syncDailySalesForDates`, an audit entry and an employee notification. `shiftClerkRows` is now exported from `lib/sales-entry-server.ts`.
- **UI:** `components/sales/sent-back-menu.tsx`, a ⋮ on every sent-back card (phone agenda, inline, and the laptop table/calendar via `WaitingEntry`), shown only to the owner (`useAuth`).
  - "Edit & approve" opens a bottom sheet: your reason, Cash/Card per sent-back clerk, a line saying what saving does, the total, and Save & approve.
  - "Delete" opens a danger confirmation naming the clerks, date and amount, and that the employee re-enters.
- Tests: `lib/__tests__/sales-sent-back-owner.test.ts` (5). 101 files pass. Verified with CDP-driven headless Chrome (card → menu → edit sheet; footer order fixed). Preview and temporary server removed. **Not tested live against the database or on a phone.**

### Round 18 — 2026-11-13: Fix & approve in plain sight; "Corrected by owner"
Owner asked for suggestions 1 and 2 only (3, describing old → new figures in the employee's notification, was built and then removed at the owner's request).
- **1. Visible button:** `FixAndApproveButton` (`components/sales/sent-back-menu.tsx`) sits on every sent-back card next to View entry (phone and laptop). The ⋮ (`SentBackMenu`) now holds **Delete only**. The sheet is titled "Fix & approve". Both use a shared `useSentBack` (owner + rejected check, cache refresh).
- **2. "Corrected by owner":** **`migrations/061_sales_owner_correction.sql` (run 2026-11-13 via Supabase MCP, verified)** adds `ShiftSale.corrected_by` (auth.users), `corrected_at`, and `corrected_from` (jsonb: the employee's cash and card). `ownerFixAndApprove` writes them only when a figure actually changed (an unchanged approval is not a correction). Before 061 is run it retries without them, so saving still works with no note.
  - Shown as a "Corrected by owner" line on the Sales list clerk row (its own line, never truncated).
  - In the day details sheet: "Corrected by owner, <when> · entered as Cash … · Card …".
  - In the entry view `SalesEntrySummary` (the employee sees it in My Shifts; the GET passes `corrected_at` / `corrected_from` per clerk).
- Tests: 2 more in `sales-sent-back-owner.test.ts` (correction recorded with originals; none when unchanged). 101 files pass. Verified with CDP-driven headless Chrome; preview and temporary server removed.

### Round 19 — 2026-11-19: Sales viewers see waiting and sent-back entries (read only)
- **Owner's rule:** someone the owner gave Sales access ("View only" and up) sees the **waiting** and **sent-back** staff entries as well as the approved ones. They **cannot approve, reject, fix or delete**, whatever their Sales level. Only the owner decides.
- **Why it was hidden before:** `GET /api/sales/approvals` was `requireRole('owner')`. The Sales page asked for the lists anyway, got a 401, and a viewer saw "No staff sales waiting for approval", which was wrong.
- **Server:** `app/api/sales/approvals/route.ts` now uses `requirePermission('sales', 'read', 'owner')`. Unchanged and still owner-only: `…/sales/decision` (approve/reject) and `…/sales/sent-back` (fix & approve / delete), both `requireRole('owner')`. The entry detail GET (`loadSalesTaskContext`) already let Sales readers see figures and photos; its `can_decide` is owner-only.
- **UI:**
  - New `useIsSalesOwner()` in `components/sales-entry/sales-approval-actions.tsx`. `SalesApprovalActions` renders nothing for a non-owner, and `sent-back-menu.tsx` uses the same hook.
  - Viewer wording: "Waiting for owner" / "Waiting for owner approval" on the day cards (`waiting-entry.tsx`). The top bar reads "waiting for the owner's approval" with a **View** button (the owner's says Review) and no "approve on each day below". The sheet and entry dialog descriptions say only the owner can approve.
- **Not changed:** the menu badge (`usePendingSalesApprovals`) stays owner-only, because it is a to-do prompt. Totals still count approved sales only. Live updates (`useSalesLive`) were not checked for viewers; the lists also refresh every minute and on focus.
- Tests: `lib/__tests__/sales-approvals-route.test.ts` mocks `requirePermission` and adds 3 tests (asks for sales/read/owner; a viewer gets pending; refused → 401). 12 sales test files and 201 tests pass; tsc and eslint are clean. **Not checked in the browser** as a viewer.

### Round 20 — 2026-11-20: Sales "Full access" decides like the owner
- **Owner's rule:** anyone given Sales **Full access** can do what the owner does with staff sales: approve, reject, **Fix & approve** and **Delete** a sent-back entry. **Add & edit** and **View only** see waiting and sent-back entries (Round 19) but cannot decide.
- **Server:** new `canDecideSales(authUser)` in `lib/sales-entry-server.ts` = owner, or `hasAccess(permissions, 'sales', 'delete')`. The 'delete' need is what only Full access clears, and only a direct grant counts (implied read never decides).
  - Used by `…/sales/decision` (POST) and `…/sales/sent-back` (PUT / DELETE), which now call `getAuthUser()` and return 403 otherwise; before, they were `requireRole('owner')`.
  - Also used for `can_decide` in the entry GET.
  - A plain manager with no Sales grant still cannot decide.
- **Who decided:** the entry GET reads the decider's name from `Employee` when there is no `User` row (plain employees), so "Approved by <name>" still shows.
- **Wording:** the employee notifications no longer say "The owner…" ("Your sales for … were corrected and approved", "The sent-back sales for … were removed"). The audit reasons dropped "by the owner"; `changedBy` still records who did it.
- **UI:** `useIsSalesOwner` was replaced by `useCanDecideSales()` (same rule, from `useAuth().permissions`). It drives the Approve/Reject buttons, Fix & approve, the ⋮ Delete, the "your approval" wording, and now the **pending badge** in the menu (`usePendingSalesApprovals`).
- **Not changed (gap):** "sales submitted" push notifications still go to owners only (`notifyOwnersOfSalesSubmission` looks up `User.role = 'owner'`). Full-access people find entries through the badge and the Sales page. Self-approval is not blocked: a Full-access employee could approve their own entry, but the audit log records it.
- Tests: new `lib/__tests__/sales-decide-access.test.ts` (7); `sales-entry-task-route.test.ts` mock gained `canDecideSales`. 104 test files and 2019 tests pass; tsc is clean. **Not checked in the browser.**

### Round 21 — 2026-11-22: Edit before approving (owner and Sales Full access)
- **Request:** an edit option on a WAITING staff entry before approving it, for the owner and roles with Sales Full access.
- **UI:** an **Edit** button on every waiting entry (`EditAndApproveButton` in `components/sales/sent-back-menu.tsx`), placed by Approve / Reject in `WaitingEntry`. That covers the table and calendar, the phone agenda (where Edit sits next to Approve / Reject), and the review sheet. It is shown only when `useCanDecideSales()` is true.
  - It opens the same sheet as Fix & approve (`FixAndApproveSheet`, now with `mode="pending"`), titled **Edit & approve**, with Cash / Card per waiting clerk and a note that the employee sees the correction.
  - The button reads **Save & approve** when a figure changed, or **Approve** when nothing changed (then it is the same as Approve).
- **Server:** `ownerFixAndApprove` takes `from: 'rejected' | 'pending'` (default 'rejected'); the loader was renamed `loadClerksIn`.
  - Only clerks in that state are edited, and the update is guarded on `approval_status = from`, so a clerk the employee resubmitted, or someone else decided, meanwhile is left alone.
  - The safe drop is re-checked against the docket's POS cash. A figure change is recorded as a correction (061: corrected_by / at / from), shown as "Corrected by owner".
  - The audit reason is "Waiting sales edited and approved". The employee is notified "Sales corrected and approved", or just "Sales approved" if nothing changed.
- **Route:** new `PUT /api/shift/[id]/checklist/[itemId]/sales/decision` with `{ clerks: [...] }`, gated by `canDecideSales` (owner or Sales Full access). POST (approve / reject) is unchanged; sent-back Delete still acts on sent-back clerks only.
- **Not added:** Edit inside the Attendance drawer and roster entry view (`SalesEntrySummary`), which still offer Approve / Reject only.
- Tests: 4 in `sales-sent-back-owner.test.ts` and 1 in `sales-decide-access.test.ts`. 105 test files and 2039 tests pass; tsc and eslint are clean. **Not checked in the browser.**

### Round 22 — 2026-11-26: the owner's full edit of a staff entry (Save draft / Save & approve)
- **Request:** when the owner or Sales Full access edits staff sales, give them everything the employee form has (add another clerk, receipt photos), put an Edit button in the details view, and stop the owner having to save two clerks one at a time. Suggested: "Save as draft", edit the next clerk, then save.
- **UI:** `SalesEntryDialog` has a `review` mode, opened by the new `ReviewEditButton` (`components/sales-entry/review-edit-button.tsx`).
  - Every clerk is editable, approved ones included. Clerks can be added or removed, photos added or removed (AI reads new ones), notes edited. No default-clerk padding.
  - A banner explains Save draft vs Save & approve. A clerk changed on screen shows "Edited, not saved yet".
  - Footer: **Save draft** (only when some clerk is not approved; disabled until something changed). It saves, keeps the dialog open, and refetches. **Save & approve** (or "Approve N clerks" when unchanged, or "Save changes" when every clerk is already approved).
  - Closing with unsaved changes asks "Discard your changes?".
  - Where it opens: **Edit** on waiting entries, **Fix & approve** on sent-back ones (both in `sent-back-menu.tsx`; the old cash/card-only `FixAndApproveSheet` is removed), and a new **Edit** button in `SalesEntrySummary`. That covers the View entry dialog, the approvals sheet, the Attendance drawer and the roster entry view, closing the Round 21 gap. Shown when the GET's `can_review` is true.
- **Server:** `PUT /api/shift/[id]/checklist/[itemId]/sales/review`, gated by `canDecideSales`. Body: `{ clerks, loaded_ids, image_paths, approve }`.
  - `lib/sales-review.ts` `planReviewSave` (pure) plans the writes; `lib/sales-review-server.ts` `reviewerSaveSales` carries them out.
  - Only clerks the form loaded are touched; one the employee added meanwhile is left alone.
  - Each sent clerk carries its `updated_at`. A mismatch gives a 409, and the update is also guarded on `updated_at`.
  - Draft: no approval changes, and new clerks are `pending`. Approve: every clerk shown becomes approved.
  - A figure change on someone else's clerk is recorded as a correction (061), keeping the employee's original figures across drafts.
  - Removing clerk 1 unlinks it and hands `checklist_item_id` to the next clerk. Removing every clerk is refused (use Delete).
  - Photos no remaining clerk uses are deleted. The safe drop is re-checked against the docket POS cash.
  - Then task status sync, DailySales rollup, and audit ("edited (draft, not approved)" or "edited and approved"). The employee is notified only on approve.
- **GET …/sales** adds `can_review` and per-clerk `updated_at`. **…/sales/extract** now also lets a decider read photos (they may lack checklist/shift write).
- Old routes kept (WhatsApp uses `ownerFixAndApprove`): `PUT …/decision`, `PUT …/sent-back`.
- **Gaps:** when the employee edits a row after an owner correction, the stale "Corrected by owner" fields are not cleared. A hand-typed old row (safe_drop_total 0) counts as changed on any save (no correction, only edit_count). **Not checked in the browser or on a phone.**
- Tests: `lib/__tests__/sales-review-plan.test.ts` (13). The extract test mocks were updated. 106 files and 2052 tests pass; tsc is clean.

### 2026-11-26: "Zarif couldn't clock out" (investigation only, no code change)
- The blocked clock-out was on **Tue 24 Nov at 20:52**, not 25 Nov.
  - Sales were submitted at 20:52:10, and the sales gate **passed**.
  - The checklist gate refused (422) because the required task **"Remove Expired Special Tickets"** was still pending. No retry followed.
  - On 25 Nov the 08:00 kiosk tap became a new clock-in (forgotten clock-out flow fired correctly). Clock-out at 13:02 worked first time.
- **Cause:** a user situation, made easy by UX. The kiosk and the CLOCK_OUT_BLOCKED notification show only "1 pending task", never its name.
  - `validateClockOutChecklist` returns `pendingTasks` (`lib/checklist-engine.ts`), but `app/api/attendance/kiosk/route.ts`, `app/kiosk/page.tsx` and `app/api/attendance/me/route.ts` drop them.
- **Data to fix:** 24 Nov CLOCK_IN for GPP0008 has no clock-out (add ~20:30–20:52). GPP0003 also never clocked out on 25 Nov (all tasks done, no attempt).
- **Built (same day, owner's go-ahead):** a blocked clock-out now names the tasks still to do.
  - `lib/checklist-engine.ts`: `pendingTaskList` ("A, B and 2 more") and `checklistBlockedMessage`. The message still starts with "Incomplete Checklist" (the kiosk looks for that).
  - `notifyChecklistStatus` takes `pendingTasks`; the CLOCK_OUT_BLOCKED text reads "Clock-out blocked. Still to do: X. Finish it, then clock out again."
  - Kiosk route and `/attendance/me` return `pending_tasks` and `details` (the array the API client keeps on the Error); the names are also in the message, so any toast in the app shows them.
  - `app/kiosk/page.tsx`: the Checklist Incomplete dialog lists each task, says "finish or mark N/A in My Shifts", and stays up 30 s before the kiosk resets.
  - Tests: `lib/__tests__/clock-out-task-names.test.ts` (3). 107 files, 2055 tests pass; tsc clean. **Not checked on the kiosk screen.**

---

## 2026-12-07: view receipt photos of APPROVED sales on the Sales page

**Report:** once a sales entry was approved, the Sales page offered no way to view its photos.

**Cause:**
- Laptop (calendar and table views, ≥ md): a day offered only Edit and Delete. The edit form shows no saved photos, so there was no view option at all.
- Phone (agenda): the day sheet showed one photo per clerk, `image_path` (the first). A staff entry keeps up to 4 in `image_paths`, so the rest could not be reached.
- `/api/sales/shifts/[id]/image` could only serve `image_path`.

**Changed:**
| File | Change |
|---|---|
| `app/api/sales/shifts/[id]/image/route.ts` | `?i=<n>` serves the n-th photo of `image_paths` (falls back to `image_path`); no `i` = first, as before. Invalid → 400; out of range → 404. Still `sales` read. |
| `components/sales/sales-day-sheet.tsx` | New exports `salePhotos(record)` and `dayPhotos(records)` (all photos, each once across clerks, none after purge). Each clerk shows its photos as thumbnails ("N photos · tap to view"). The full-size viewer has **Previous / Next** through the day's photos and "Clerk · 2 of 5". A broken photo becomes "Photo unavailable" per photo. |
| `components/sales/sales-calendar.tsx` | Day popup: a 📷 button on each clerk with photos, and a **View details** button in the footer. Both open the day sheet. Offered to view-only users too. |
| `components/sales/sales-grid.tsx` | An 👁 **View** button on every day row (before Edit/Delete) opens the day sheet. Its tooltip gives the photo count. |
| `lib/__tests__/sales-day-photos.test.ts` | 4 tests. |

Full suite: 112 files, 2081 tests pass. Not checked in a browser.

## 2026-12-16 — Confirm before removing a receipt photo

**Problem:** in the Sales Entry dialog (staff entry, and the owner's Edit/review mode), tapping the ✕ on a receipt photo removed it at once, with no warning.

**Changed:**
| File | Change |
|---|---|
| `components/sales-entry/sales-entry-dialog.tsx` | The ✕ now sets `photoToRemove` instead of calling `removePhoto`. A `ConfirmationModal` (danger) asks "Remove receipt photo N?" with a **Remove photo** / Cancel choice. Saved photo: "taken off this sales entry when you save"; new photo: "not saved yet". Both say the figures already filled in stay as they are (removing a photo never clears figures). Locked photos (approved clerk) still have no ✕. |

Type check and lint are clean. Not checked in a browser.
