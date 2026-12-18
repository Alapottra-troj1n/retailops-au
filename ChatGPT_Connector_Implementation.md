# ChatGPT Connector — Implementation Record

Phase 1 was built on 2026-11-17; Phase 2 (changes) on 2026-11-18. The owner connects their own ChatGPT account to the app through **MCP** (Model Context Protocol) with **OAuth**, then asks ChatGPT about the venue. Phase 1 is **look-ups only**.

## Decisions (from the user, 2026-11-17)

1. **Owners only**, the same as the WhatsApp assistant.
2. **Shared access levels.** ChatGPT uses the WhatsApp assistant's per-module levels (`Business.whatsapp_modules`): No access / View only / Add & edit / Full access. The owner can change them from either card. ChatGPT has its own on/off switch (`Business.chatgpt_enabled`).
3. **Read-only first.** Change tools come in Phase 2, after testing in ChatGPT.

## Status

| Item | State |
|---|---|
| Code, 21 unit tests (`lib/__tests__/mcp.test.ts`), full suite of 1,987 | Passing |
| tsc | Clean |
| Discovery, 401 challenge and DCR validation on local dev | Verified |
| Migration 063 | Run 2026-11-17 via Supabase MCP. Verified: 3 tables, RLS on, no policies, and `chatgpt_enabled` is off for all 8 businesses |
| Full flow (ChatGPT → login → Allow → tool call) | Not tested; needs 063 and a deployed HTTPS URL |
| Settings card and consent page in a browser | Not checked |

## How it connects

```
ChatGPT ─ POST /api/mcp (no token) ─► 401 + WWW-Authenticate: resource_metadata=…
        ─ GET /.well-known/oauth-protected-resource/api/mcp ─► authorization server = this app
        ─ GET /.well-known/oauth-authorization-server ─► endpoints
        ─ POST /api/oauth/register (RFC 7591) ─► client_id
        ─ browser → /oauth/authorize?…code_challenge (PKCE S256)
             not signed in → /login?next=… → back
             owner sees what it can view → Allow (also turns chatgpt_enabled on)
             POST /api/oauth/authorize → 303 redirect_uri?code&state&iss
        ─ POST /api/oauth/token (authorization_code + code_verifier) ─► access 1h + refresh 60d
        ─ POST /api/mcp  Bearer … : initialize / tools/list / tools/call
```

## Rules

- **Every `/api/mcp` request re-checks** the token (not revoked or expired), the owner (`loadActor`: deactivated or moved business revokes the connection), `chatgpt_enabled`, and the module levels.
- **Tools** are `lib/whatsapp/tools.ts` look-ups through `lookupToolsFor()`, filtered by `canUseArea()`. They are annotated `readOnlyHint`. A change action is refused twice: by `isLookupTool()`, and by `runTool()`, which has no phone or turn.
- **Never exposed:** payroll, pay rates, TFN, bank details and settings. No tool reads them.
- **Tokens and codes** are stored as SHA-256 only. Codes are claimed atomically (one use, 5 minutes). Refresh tokens rotate on a conditional update. A new Allow from the same client revokes the previous connection.
- **Consent POST:** same-origin only (`Origin` and `Sec-Fetch-Site` are checked). An unknown client or redirect URI is shown on the page, never redirected.
- **Rate limits:** `/api/mcp` 300 per owner per hour, register 20 per IP per hour, token 120 per IP per hour.
- **`?next=` on /login:** same-site paths only (`/x`, not `//x`).

## Files

- `migrations/063_chatgpt_connector.sql`: `Business.chatgpt_enabled`, `McpOAuthClient`, `McpOAuthCode`, `McpConnection` (RLS on, no policies).
- `lib/mcp/oauth.ts`: PKCE, DCR validation, authorize validation, metadata, code and token issue, refresh, revoke.
- `lib/mcp/server.ts`: JSON-RPC handling (`initialize`, `ping`, `tools/list`, `tools/call`, empty resources and prompts), `chatgptAllowed`.
- `lib/mcp/http.ts`: OAuth-shaped JSON and errors, CORS, form reading.
- `app/api/mcp/route.ts`: the MCP endpoint (stateless, JSON responses; GET and DELETE return 405).
- `app/api/oauth/{metadata,protected-resource,register,token,revoke,authorize}/route.ts`
- `app/oauth/authorize/page.tsx`: the consent page.
- `next.config.ts`: `rewrites()` for `/.well-known/oauth-*` (and `openid-configuration`).
- `app/api/business/chatgpt-settings/route.ts`: GET status, connections and MCP URL; PATCH switch; DELETE disconnect. Owner only.
- `components/settings/chatgpt-connector-settings-card.tsx`: on `/owner/settings` (`#chatgpt-connector`). Has the switch, connect steps with a copyable URL, the connected accounts with Disconnect, and the shared levels.
- `lib/whatsapp/tools.ts`: added `lookupToolsFor`, `isLookupTool`.
- `app/login/page.tsx`: `?next=` support.

## Env

None required. Optionally set `MCP_PUBLIC_URL` to pin the issuer origin; otherwise it is taken from the request's forwarded host.

## Owner setup in ChatGPT

1. ChatGPT → Settings → Apps & Connectors → Advanced → Developer mode on. This needs a paid plan, and on Business/Enterprise an admin may need to allow it.
2. Create a connector: name "RetailOps AU", URL `https://<domain>/api/mcp`, auth OAuth.
3. Sign in, press Allow, then ask, for example, "Who's working Saturday?" or "What's waiting for my approval?"

## Phase 2: changes, confirmed first (built 2026-11-18, migration 064)

The user saw that ChatGPT stayed view-only after Roster was set to Add & edit. That was Phase 1 by design, and it is why Phase 2 was built.

**Flow, always two steps:**
1. **Prepare.** A change tool (the same 13 as WhatsApp: add_shift, change_shift, publish_shifts, delete_shift, decide_leave_request, ...) runs the action's `propose()`. It checks ids against the business and writes the exact sentence. The proposal is stored in `McpPendingAction` and the tool returns `{ status: 'awaiting_confirmation', action_id, confirmation }`. Nothing in the business changes.
2. **Confirm.** `confirm_change(action_id)` is called after the owner says yes. In order, it:
   - loads the row, scoped to this connection and business;
   - refuses it if it is not pending or has expired (10 minutes);
   - re-checks the module level;
   - claims the row once;
   - runs `execute()` with the **stored** args (never new ones from the model);
   - settles it as done or failed;
   - writes an AuditLog row (`McpPendingAction`, reason "ChatGPT: <summary>").

`cancel_change(action_id)` drops a prepared change.

**Tool listing by level:** look-ups at View only; plus add, change and approve tools at Add & edit; plus delete tools at Full access. `confirm_change` and `cancel_change` are listed only when at least one change tool is. Only `confirm_change` is annotated as a write (`readOnlyHint: false`, `destructiveHint: true`), so ChatGPT asks the owner to approve it in its own UI. The prepare tools are marked read-only because they change no business data. The WhatsApp wording ("reply YES") is rewritten by `changeDescription()`.

**Caveats:**
- ChatGPT caches the tool list. After changing a level, refresh the connector in ChatGPT or start a new chat.
- Guides say write tools may need a Business, Enterprise or Edu workspace; Plus may be read-only. This is unverified.
- Confirmation relies on the model following instructions, plus ChatGPT's own approval prompt on `confirm_change`. The server cannot see whether the human typed "yes".

**Files:**
- `migrations/064_chatgpt_connector_actions.sql`
- `lib/mcp/pending.ts`: the `PendingStore` interface and the Supabase implementation.
- `lib/mcp/server.ts`: `allowedActions`, `changeDescription`, the prepare, confirm and cancel handlers, and new instructions.
- `app/api/mcp/route.ts`: passes `createPendingStore`.
- Consent page: now has an "It will be able to change" list.
- Settings card: "What it can do" with level sentences; the summary shows "can make changes in N areas".

**Tests:** 29 MCP tests. They cover prepare (stores and does not execute), confirm (runs the stored args once, audits, refuses a second confirm), expired and no-longer-allowed changes, cancel, and listing by level. The full suite of 1,995 tests passes and tsc is clean.

**Migration 064:** run 2026-11-18 via Supabase MCP. Verified: table exists with 12 columns, RLS on, no policies, 3 indexes.

**Not verified:** a real change made from ChatGPT.

## Later (not built)

- **Cleanup:** a cron to purge expired codes and connections and stale DCR clients.
- **CIMD:** client ID metadata documents, if ChatGPT moves to them from DCR.

## 2026-11-18: "ChatGPT can't create or save shifts" + copy_shifts

**Report:** with Roster on Add & edit and Phase 2 deployed, ChatGPT (on the phone) said the connection "doesn't allow me to create or save" when asked to copy this week's 20 shifts to next week and add one shift.

**Findings:**
- **The production deploy was fine.** PR #195 (13e46de) went to Production at 07:56 UTC.
- **The access levels were right.** Genesis Prime has Roster at edit; Fresh Drink has Roster at write.
- **`McpPendingAction` had 0 rows,** so ChatGPT never called a change tool.
- **The connector was created at 03:57 UTC, in the Phase 1 era,** and last used at 08:29. ChatGPT keeps the tool list it fetched when the connector was created, so it still saw look-ups only.
- **There was no copy tool,** so a week copy meant 20 separate add_shift prepare-and-confirm pairs.

**Fix:**
- **Refresh the connector.** In ChatGPT on the web, Settings → Apps/Plugins → RetailOps AU → Refresh, or delete and re-add it.
- **New `copy_shifts` action** in `lib/whatsapp/actions.ts`, so ChatGPT and WhatsApp both get it:
  - Area Roster, need write.
  - Copies a date range to a new start date as **drafts**, keeping the person, times and tasks.
  - One confirmation covers the whole copy.
  - Propose refuses: bad dates, more than 31 days, the same start date, a start in the past, and an empty source range.
- **Shared copy logic.** The copy logic moved from `app/api/rosters/copy-shifts/route.ts` to `lib/roster-copy-actions.ts` (`copyShiftsRange`). The route is a thin wrapper and returns the same response shape as before.
- **Server changes:** the MCP instructions now tell ChatGPT to use `copy_shifts` for week copies, and the server version is bumped to 2.1.0.
- **Tests:** the full suite of 1,996 passes, including new `copy_shifts` input tests.

**Not verified:** a real copy from ChatGPT; this needs a deploy and a connector refresh. The app's own Copy shifts button should be re-tried once after the extraction.

## 2026-11-18: owner decides: Sales and Approvals go to Full access

**Decision (owner):** "all decisions are up to the owner, we cannot restrict it." Every module's ceiling is now Full access. Before this, Sales was capped at View only (so takings were never changed from chat) and Approvals at Add & edit (it had nothing to delete).

**New tools** (in `lib/whatsapp/actions.ts` / `tools.ts`; shared by ChatGPT and WhatsApp, and always proposed and confirmed first):

| Tool | Level | Uses |
|---|---|---|
| `get_sales_entries` (look-up) | Sales: View | Pending or sent-back entries with shift and clerk ids |
| `decide_sales_entry` | Sales: Add & edit | `decideSalesEntry`: approve, or send back with a reason (≤500 characters) |
| `correct_sales_entry` | Sales: Add & edit | `ownerFixAndApprove`: correct the figures on sent-back takings and approve; originals are kept (migration 061) |
| `delete_sales_entry` | Sales: Full | `ownerDiscardSentBack`: sent-back entries only |
| `remove_leave_request` | Approvals: Full | Same propose/execute as `delete_leave_request` (refused once paid) |

`ASSISTANT_MODULES` gained level texts for these. The Settings cards and consent page pick up the new ceilings automatically.

**Tests:** the whatsapp tests were updated to the new rule (the old "Sales never unlocks a change" test was replaced). The full suite of 1,997 passes and tsc is clean. The ShiftSale columns the look-up reads were checked against the live database.

**Not verified:** a real sales approve, correct or delete from ChatGPT or WhatsApp.

## 2026-12-16 — "Full access but it says read-only" (sales)

**Report:** with Sales set to Full access, ChatGPT replied "I haven't saved these entries yet. My AU Roster connection currently provides read-only access to sales records" when asked to save a day's takings.

**Cause:**
- The levels were stored correctly: Genesis Prime had `sales: write`, and Fresh Drink had `sales: read`.
- But no tool could *add* takings. Sales offered look-ups, approve/send back, fix sent-back, and (Full) delete sent-back. Saving new figures was impossible at any level, so ChatGPT called itself read-only.
- A cached tool list in ChatGPT can cause the same symptom after a level change (see 2026-11-18).

**Fix:**
| File | Change |
|---|---|
| `lib/sales-shift-create.ts` (new) | `createShiftSale(db, { businessId, userId, body })`. The owner's "Add sales" insert moved out of the route: validation, insert, duplicate (409) message, `syncDailySales` rollup and audit row. Owner entries are approved on creation (054 default). |
| `app/api/sales/shifts/route.ts` | POST now calls `createShiftSale`, with the same responses as before. Unused imports were removed. |
| `lib/whatsapp/actions.ts` | New `add_sales_entry` (area sales, need `write`, so **Add & edit** and up). Args: `trading_date` and `clerks[{ clerk, cash_sales, eftpos_sales, notes }]` (1–10). Propose refuses a future date, missing or negative figures, and an exact repeat of what is already on that day. It names existing entries for the day and gives the total. Execute inserts one row per clerk and reports a partial save. It is shared by WhatsApp and ChatGPT. |
| `lib/whatsapp/access.ts` | The Sales "Add & edit" text now starts "Add a day's takings, …". |
| `lib/__tests__/mcp.test.ts` | A level matrix: for every module, None and View give no change tools, Add & edit gives that module's add/edit tools but no deletes, Full adds deletes, and no level leaks another module's tools. Also Sales levels explicitly, and `add_sales_entry` validation. |
| `lib/__tests__/whatsapp.test.ts` | The sales case lists `add_sales_entry`. |

**Levels, as tested** (every module, both assistants):
- **No access:** nothing.
- **View only:** look-ups only, with no confirm tool.
- **Add & edit:** add, change and decide tools, plus confirm/cancel.
- **Full access:** also the delete tools.

**After deploying:** refresh the connector in ChatGPT (or remove and re-add it) so it fetches the new tool list. Nothing was run against the live database except a read of the Business levels. A real save from ChatGPT is untested.

`tsc` is clean and all 2105 tests pass.

## 2026-12-17 — Shared checks (timed and monthly tasks)

- `get_task_progress` returns `shared_checks`, and `set_task_status` takes `late_reason` with the same rules as the app (Task_Scheduling_Plan.md phase 5).
- Refresh the connector in ChatGPT after deploying.

## 2026-12-18: "Full access, but ChatGPT says it is read-only" (server 2.2.0)

**Report:** every area was set to Full access, and ChatGPT still answered that it was read-only.

**Cause:** the same one as on 2026-11-18, made permanent by the design. ChatGPT keeps the tool list and the `initialize` instructions it was given when the connector was created or last refreshed, and does not ask again when a level changes. Both were cut to the levels of that moment: at View only, the list was look-ups only and the instructions said "this connection can only look things up". Raising a level in Settings changed nothing ChatGPT could see. With Full access the server already offered all 21 change tools and `confirm_change`; it just never got asked.

**Fix (`lib/mcp/server.ts`):**
- **The tool list no longer depends on the levels.** It lists every tool the owner's role could ever use (built against every module at its ceiling). It is also listed while ChatGPT is switched off; each call then says it is off. Non-owners still get an empty list.
- **The levels are checked on every call,** as they already were. A refusal now names the area, its current level and the level needed, e.g. "Roster is set to View only for AI assistants; this change needs Add & edit. The owner can raise it in Settings → ChatGPT. A new level applies to the next request; ChatGPT does not need to reconnect."
- **The instructions name no levels.** They tell ChatGPT never to call itself read-only from something said earlier, and to check instead.
- **New look-up `get_access_levels`:** the levels per area as they are now, what each allows, and `changes_allowed_now`.
- **Server version 2.2.0.** The settings card text no longer asks the owner to refresh ChatGPT after each level change.

**Trade-off:** ChatGPT now sees change tools for areas the owner has not allowed. Calling one is refused with the reason above, and changes nothing.

**One refresh is still needed.** A connector created before 2.2.0 holds the old, level-cut list. Refresh it once in ChatGPT (Settings → Apps → RetailOps AU → Refresh), or delete and re-add it. After that, level changes need no refresh.

**Tests (`lib/__tests__/mcp.test.ts`, 33):** the list and the instructions are identical at No access, View only and Full access. A list cached at View only can prepare `add_shift` once the level is raised. `get_access_levels` reports live levels. Add & edit still cannot delete. Eight of these fail against the 2.1.0 server.

**Not verified:** a real ChatGPT session. The Supabase project in `.env.local` has no businesses or connections, so the levels and connections of the affected business could not be checked.
