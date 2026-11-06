# Friendly API errors

_2026-11-06_

## Problem
About 248 API call sites passed raw Supabase or Postgres text to `errorResponse(error.message)`, and staff saw it on screen. For example:
`insert or update on table "ShiftSale" violates foreign key constraint "ShiftSale_reviewed_by_fkey"`.

## Fix (in one place)
- **`lib/friendly-error.ts`**: `toFriendlyError(message, status)` returns `{ message, changed }`.
  - Messages already written for people ("Shift not found", "An account with this email address already exists…") pass through unchanged.
  - Technical messages are swapped for plain text, by category:

| Category | Shown to the person |
|---|---|
| JWT, session | "Your session has expired. Please sign in again." |
| Row-level security, permission denied | "You don't have permission to do that." |
| Unique constraint, duplicate key | "This already exists…" |
| Foreign key | "…something it links to is missing or was removed. Refresh…" |
| Not-null | "Some required information is missing…" |
| Check constraint | "One of the values isn't allowed…" |
| Invalid type input, out of range, too long | "…isn't in the right format…" |
| Missing column, relation or function; schema cache; `PGRST*` | "This part of the app isn't fully set up yet…" |
| Timeout, deadlock, network | "The server is busy right now…" |
| JavaScript TypeError-style message | "Something went wrong on our side…" |

  - Anything else with a Postgres marker (`on table "`, `_fkey"`, `_pkey"`, `SQLSTATE`, `pg_`, postgres, supabase), an empty message, or a bare "Internal server error" on a 500 gets the generic message.
- **`lib/api-helpers.ts` `errorResponse`**: runs every message through `toFriendlyError`. When the text is replaced, it logs the original with `console.error('[api <status>] …')`, so the database text still shows up in the server logs. The `data` argument is spread **before** `error`, so it can't put raw text back.

## Decisions
- Patterns are narrow and Postgres-specific, so custom route messages that contain words like "already exists" or "Invalid date" are left alone.
- Server-side regex checks on `error.message` (for example `withoutMissingColumns` in the Sales Entry route and the checks run before migration 056) still see the raw message, because sanitising happens only at the response.

## Not covered
- `app/api/checkout`, `stripe/portal`, `stripe/billing-details` and `stripe/checkout` still return `NextResponse.json({ error: error.message })` directly. These are owner-only Stripe errors.
- Client pages that show `err.message` from a failed `fetch` (for example "Failed to fetch") were not reviewed.

## Verification
- `lib/__tests__/friendly-error.test.ts`: 22 tests.
- Two existing tests updated because they asserted raw text: `order-category-duplicate`, `timesheet-routes`.
- Full suite: 1840/1840 pass. tsc reports no errors in the changed files.
- Not checked in the browser.
