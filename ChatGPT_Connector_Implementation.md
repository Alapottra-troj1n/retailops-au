# ChatGPT Connector — Implementation Record

Phase 1 was built on 2026-11-17. The owner connects their own ChatGPT account to the app through **MCP** (Model Context Protocol) with **OAuth**, then asks ChatGPT about the venue. Phase 1 is **look-ups only**.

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

## Phase 2 (not built)

- **Change tools:** reuse `lib/whatsapp/actions.ts` propose/execute. Use ChatGPT's own confirmation for non-readOnly tools, plus an AuditLog row per change. Possibly also a two-step propose → confirm with a `confirm_change` tool.
- **Cleanup:** a cron to purge expired codes and connections and stale DCR clients.
- **CIMD:** client ID metadata documents, if ChatGPT moves to them from DCR.
