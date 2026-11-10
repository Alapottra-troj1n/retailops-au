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
