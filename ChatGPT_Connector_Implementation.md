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
2. Create a connector: name "AU Payroll", URL `https://<domain>/api/mcp`, auth OAuth.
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
