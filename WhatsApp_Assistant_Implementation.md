# WhatsApp Assistant — Implementation Record

Phase 1, built 2026-11-01. An AI assistant on WhatsApp that answers questions about the app as the person asking, inside their role. **Read-only**: no tool writes.

## Status

| Item | State |
|---|---|
| Code, unit tests (38) | Done, passing |
| Tool queries against the live DB (owner + staff) | Verified 2026-11-01, no errors |
| AI answers via OpenRouter (3 live conversations) | Verified 2026-11-01 |
| Graph API v23.0 with the test number | Verified (`+1 555-189-1088`, "Test Number") |
| Migration 053 | Run (verified 2026-11-01) |
| Meta webhook (callback URL + `messages` field) | Not configured; needs a public HTTPS URL |
| End-to-end on a real phone (link → question → reply) | Not tested yet |

## Access levels and changes from WhatsApp (2026-11-10, migration 060)

The on/off module switches became **access levels**, on the same scale as Custom Roles: No access / View only / Add & edit / Full access (delete). Every change is **confirmed with YES**.

**Settings UI** (`components/settings/whatsapp-assistant-settings-card.tsx`) has one home with three parts:
1. The on/off switch.
2. **Your number**, using `WhatsAppConnectPanel`, moved from Profile.
3. **What it can do**, using `AccessSegmented`, exported from the role matrix with a new `maxLevel` ceiling.

The collapsed summary reads "On · your number is connected · can make changes in N areas". Profile → Security now shows only `WhatsAppProfileLink`, a row linking to `/owner/settings#whatsapp-assistant`, which auto-opens the card.

| Module | Ceiling | Add & edit | Full access adds |
|---|---|---|---|
| Roster | Full | add_shift, change_shift, publish_shifts | delete_shift |
| Attendance | Full | correct_clock_time | delete_clock_entry |
| Leave | Full | record_leave (approved by default), cancel_leave_request | delete_leave_request |
| Approvals | Add & edit | decide_leave_request, decide_shift_swap, decide_attendance_correction | — |
| Tasks & compliance | Full | set_task_status | remove_shift_task |
| Orders | Full | update_order_line | remove_order_line |
| Sales | View | — | — |

**Default:** View only everywhere. Old 059 values convert as `false` → none and `true` → read; `normaliseAssistantModules` also reads booleans.

**Flow:**
- `lib/whatsapp/actions.ts`: each action has **propose** (reads only, checks ids against the business, writes the exact confirmation text, fixes the args) and **execute**.
- `runTool` stores the proposal in `WhatsAppPendingAction` (`lib/whatsapp/pending.ts`): one per phone, 10-minute expiry. `handle-message` replies with the summary plus "Reply YES / NO", overriding the model's text.
- **On YES**, handled without the model: it re-checks the module level, claims the row (pending → confirmed, once), executes, settles done/failed, and writes an AuditLog row (`WhatsAppPendingAction`, reason "WhatsApp assistant: <summary>").
- **NO** cancels. **Any other text** cancels, then is answered normally.

**Same rules as the app: extracted route logic.** These route handlers now call shared functions that take `(db, authUser, input)` and return an `ActionResult` (`lib/action-result.ts`, `toResponse()`):
- `lib/leave-actions.ts`: createLeaveRequest, decideLeave, deleteLeave, previewLeaveRelease. Routes: `api/leave` POST, `api/leave/[id]` PUT and DELETE.
- `lib/swap-actions.ts`: actOnSwap. Route: `api/shifts/swaps/[id]` PUT.
- `lib/attendance-actions.ts`: decideAttendanceEditRequest, updateAttendanceLog, deleteAttendanceLog. Routes: `api/attendance/requests/[id]` and `api/attendance/[id]`.
- `lib/shift-task-actions.ts`: updateShiftTask, removeShiftTask. Route: `api/shift/[id]/checklist/[itemId]`.
- `lib/daily-order-actions.ts`: updateDailyOrderTask, deleteDailyOrderTask. Route: `api/daily-orders/[id]`.
- `lib/shift-actions.ts`: createShift, updateShift, deleteShift, publishShifts. Routes: `api/shift` POST, `api/shift/[id]` PUT and DELETE, `api/shift/publish-many`.

The code was moved by script, with responses converted to results. The only changes are:
- **Business filters:** explicit `business_id` filters were added where a query relied on RLS.
- **Optional `db` params:** added to `checkLeaveConflicts`, `checkShiftConflictWithLeave`, `loadApprovedLeave`, `notifyShiftPublished` and `notifyShiftUpdated`. `receiverProblem` has an explicit `opts.leaveDb`. `loadScreenData` passes its client through. Every app caller passes or defaults to its session client, so app behaviour is unchanged.
- **`getBusinessTimezone`:** falls back to a direct read when `unstable_cache` has no request cache (as after the webhook response).

The assistant never passes `force` or `correction`. An overlap, a past shift or a document-required leave type is refused in propose with a plain reason.

**Verified:**
- 1,960 tests pass, including 93 WhatsApp tests.
- tsc is clean.
- **Live, read-only, against real data:** the proposals for leave approval, add, change and delete shift, and record leave read correctly, and a bad id is refused.
- **Live AI turn:** "Approve the leave request" → get_pending_approvals → decide_leave_request, proposal stored.

**Not verified:**
- **Executing any change on real data.** It needs migration 060 and a test record.
- **The settings card and Profile row in a browser.**

**Migration 060:** run on 2026-11-10 via the Supabase MCP, at the user's request. Verified: the table exists, RLS is on, there are 3 indexes, and no Business needed its values converted.

## Owners only (2026-11-10)

The user changed scope: **only owners** can use the assistant.
- `assistantAllowed()` refuses every non-owner by base role, whatever their permissions. It returns `ownerOnly: true` so the webhook deletes that person's old link and they get the refusal only once.
- The owner's one switch is `whatsapp_assistant_enabled`. The manager/staff switches are gone from the UI and API. Their columns (`whatsapp_allow_managers`, `whatsapp_allow_staff`) still exist from migration 053 but are no longer read. They can be dropped later.
- Profile → Security shows the Connect card to owners only. `POST /api/whatsapp/link` returns 403 for non-owners.
- The help text and card copy are reworded for owners.
- The staff-scoped tools (`get_my_*`) and `canReadArea` are kept. They're harmless, and an owner with an Employee row still uses the own-record tools.
- When this changed, the only linked number belonged to an owner.

## Owner module switches (2026-11-10, migration 059)

The owner chooses what the assistant may look up: **Roster, Attendance, Leave, Approvals, Tasks & compliance, Orders, Sales**. These are switches under the main one in Settings → WhatsApp Assistant.
- **Storage:** `Business.whatsapp_modules jsonb DEFAULT '{}'`. A module is ON unless it's explicitly `false`, so `{}`, and any module added later, reads as on.
- **Enforcement:**
  - `canUseArea(actor, area, modules)` combines the person's access with the switch, using `AREA_MODULE` (the own-record areas map to roster, leave and tasks).
  - `toolsFor` and `runTool` both apply it, so a switched-off tool is neither offered nor runnable.
  - The system prompt lists the switched-off modules, so the assistant can say "turned off, switch it on in Settings".
- **PATCH:** `whatsapp_modules` may be partial; the route merges it over the stored map.
- **Without migration 059:** every read uses `select('*')`, so a database without 059 still works with everything on. The card shows "needs migration 059", and saving modules returns a clear error.
- **Verified:**
  - 50 unit tests pass.
  - A live AI run with Sales off answered "Sales are turned off for WhatsApp…" and still gave today's roster.
- **Migration 059:** run on 2026-11-10 via the Supabase MCP. Verified: the jsonb column exists (NOT NULL, default `{}`), and all 8 businesses have every module on.

## How it works

```
Phone ─► Meta ─► POST /api/webhooks/whatsapp
                  1. verify X-Hub-Signature-256 over the raw body
                  2. return 200 at once; the rest runs in next/server after()
                  3. log inbound (wa_message_id UNIQUE = dedupe of Meta retries)
                  4. "LINK 123456" → link the number   | "UNLINK" | "HELP"
                  5. phone → WhatsAppLink → loadActor (fresh User/Employee/roles)
                  6. owner switches → rate limits → OpenRouter tool loop
                  7. reply via Graph API, log outbound with tool calls + usage
```

**Linking** goes from the phone to the bot. Profile → Security → WhatsApp assistant → Connect shows a 6-digit code, and the person sends `LINK <code>` to the bot. That one inbound message proves the app account (the code) and the number (Meta's signed webhook). No outbound template is needed, so it works on the free test number. Codes are stored hashed, last 10 minutes and work once. Limits: 5 attempts per number per hour, and 10 codes per person per hour.

**One bot number for every business.** One phone maps to one person (UNIQUE on both). Linking again moves the number.

## Access (lib/whatsapp/access.ts)

Owner switches on Business, all re-read on every message:
- `whatsapp_assistant_enabled` (default **off**).
- `whatsapp_allow_managers` covers managers and custom roles.
- `whatsapp_allow_staff` covers staff and supervisors (by base role).

What each role can look up mirrors the API routes' `requirePermission` lists. `canReadArea`:

| Tool | Area | Who |
|---|---|---|
| get_my_shifts, get_shift_coworkers | own_shifts | anyone with an Employee row (coworkers: only on a day they work, names + times) |
| get_my_leave | own_leave | anyone with an Employee row |
| get_my_tasks | own_tasks | anyone with an Employee row |
| get_roster | team_roster | owner, manager, supervisor, Roster read |
| get_attendance | team_attendance | owner, manager, supervisor, Attendance read |
| get_team_leave | team_leave | owner, manager, Leave read (no reason field) |
| get_pending_approvals | team_approvals | owner, manager, Approvals read |
| get_task_progress | team_tasks | owner, manager, supervisor, Task Management read |
| get_orders | team_orders | owner, manager, Orders read (no supplier data) |
| get_sales_summary | sales | owner, Sales read |

`runTool` re-checks the area, so a tool the model wasn't offered is refused. Every query filters on the actor's `business_id`, and the own-record tools also filter on `employee_id`. Never available through WhatsApp: payroll, pay rates, TFN, bank details, settings, roles, audit log.

## Files

- `migrations/053_whatsapp_assistant.sql`: Business columns, `WhatsAppLink`, `WhatsAppLinkCode`, `WhatsAppMessage` (RLS on, no policies, so only the service role can touch them).
- `lib/whatsapp/cloud-api.ts`: signature, handshake, payload parsing, send, read + typing, bot number.
- `lib/whatsapp/access.ts`: owner switches and role areas (client-safe).
- `lib/whatsapp/actor.ts`: the linked person as an AuthUser, read fresh.
- `lib/whatsapp/linking.ts`: codes, `LINK`/`UNLINK`/`HELP` parsing, wa.me link.
- `lib/whatsapp/tools.ts`: the 11 read-only tools.
- `lib/whatsapp/assistant.ts`: system prompt and the OpenRouter loop (at most 4 tool rounds, 45s timeout).
- `lib/whatsapp/handle-message.ts`: the orchestration. Never throws.
- `app/api/webhooks/whatsapp/route.ts`: GET handshake, POST messages (`maxDuration` 60).
- `app/api/whatsapp/link/route.ts`: GET status, POST code, DELETE unlink (any signed-in person).
- `app/api/business/whatsapp-settings/route.ts`: GET/PATCH, owner only.
- `components/settings/whatsapp-assistant-settings-card.tsx`: on `/owner/settings`.
- `components/settings/whatsapp-connect-card.tsx`: on `/profile`, Security tab (polls while a code is out).
- `lib/__tests__/whatsapp.test.ts`
- `types/database.ts`: the Business fields.

## Env

Required: `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `OPEN_ROUTER_API_KEY` (or `OPENROUTER_API_KEY`).
Optional: `WHATSAPP_BUSINESS_ACCOUNT_ID` (unused in Phase 1; for templates later), `WHATSAPP_GRAPH_VERSION` (default v23.0), `WHATSAPP_DISPLAY_NUMBER` (else read from Graph), `WHATSAPP_ASSISTANT_MODEL` (default `anthropic/claude-sonnet-5.5`).

## Limits and costs

- Rate limits: 40 messages per person per hour, 400 per business per hour, 2 "not linked" replies per unknown number per hour.
- Memory: the last 10 messages within 6 hours.
- Replies capped at 4096 characters, cut on a line break.
- AI cost per question is about 4–6k input and 0.3–0.8k output tokens on Sonnet 5.5, measured live.

## Known gaps (Phase 2+)

- **Writes:** swaps, leave requests, approvals, ticking tasks. These need a confirm-before-write flow and audit rows.
- **Media:** images, voice notes and documents get "text only for now".
- **Outbound reminders:** need Meta-approved templates, plus `WHATSAPP_BUSINESS_ACCOUNT_ID`.
- **Multi-business people:** one number links to one account.
- **Message log retention:** there is no purge yet; add a cron (e.g. 90 days).
- **Owner conversation viewer:** no UI yet. Rows are in `WhatsAppMessage`.
- **Temporary token:** if a 24-hour token is used, replies stop when it expires. Use a system-user token in production. The first token expired on 2026-11-01. The current one expires on 2027-01-09.
- **appsecret_proof (2026-11-10):** the Meta app has "Require app secret" on, so every Graph call carries `appsecret_proof` via `graphUrl()` in cloud-api.ts. Without it, every send failed with "appsecret_proof is required".
