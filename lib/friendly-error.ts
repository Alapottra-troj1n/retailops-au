// ============================================================================
// Friendly API errors — never show a database or code message to a person
// ============================================================================
//
// Many routes hand the raw Supabase / Postgres message to errorResponse(), so
// staff saw things like:
//   insert or update on table "ShiftSale" violates foreign key constraint
//   "ShiftSale_reviewed_by_fkey"
// errorResponse() now passes every message through toFriendlyError(): messages
// written for people ("Shift not found") go out unchanged; anything that looks
// like a database, PostgREST, auth-library or JavaScript error is swapped for
// a plain sentence, and the original is logged on the server for debugging.
// ============================================================================

type Rule = { test: RegExp; message: string };

const TRY_AGAIN = 'Please try again. If it keeps happening, contact your manager.';

/** First match wins, so the most specific patterns come first. */
const RULES: Rule[] = [
    // Sign-in / session
    { test: /jwt (expired|malformed)|invalid jwt|refresh token|auth session missing/i, message: 'Your session has expired. Please sign in again.' },

    // Permissions (RLS, grants)
    { test: /row-level security|permission denied|insufficient_privilege|not authorized to perform/i, message: "You don't have permission to do that." },

    // Constraint violations
    { test: /duplicate key value|violates unique constraint/i, message: 'This already exists, so it was not saved again.' },
    { test: /violates foreign key constraint/i, message: `This couldn't be saved because something it links to is missing or was removed. Refresh the page and try again. If it keeps happening, contact your manager.` },
    { test: /null value in column .* violates not-null constraint|violates not-null/i, message: 'Some required information is missing. Please fill in every required field and try again.' },
    { test: /violates check constraint/i, message: "One of the values isn't allowed. Please check what you entered and try again." },

    // Bad values
    { test: /invalid input (syntax|value) for|is out of range for type|value too long for type|malformed (array|record) literal|date\/time field value out of range/i, message: "One of the values isn't in the right format. Please check what you entered and try again." },

    // Schema drift / missing objects (a migration not run yet)
    { test: /(column|relation|function|table|schema) .* does not exist|schema cache|could not find the .* (column|table|function|relation)|\bPGRST\d{3}\b/i, message: `This part of the app isn't fully set up yet. ${TRY_AGAIN}` },

    // Database busy / network
    { test: /statement timeout|canceling statement|deadlock detected|could not serialize|too many connections|connection (refused|terminated|reset)|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|network ?error|socket hang up/i, message: 'The server is busy right now. Please wait a moment and try again.' },

    // JavaScript errors that escaped a catch block
    { test: /cannot read propert|is not a function|is not defined|is not iterable|unexpected token|undefined is not|maximum call stack|cannot destructure/i, message: `Something went wrong on our side. ${TRY_AGAIN}` },
];

/** Generic text for when there is no message at all, or a technical one we don't recognise in a 5xx. */
export const GENERIC_ERROR = `Something went wrong. ${TRY_AGAIN}`;

/** Postgres-style markers: SQLSTATE codes, quoted identifiers with "_fkey"/"_key"/"_pkey", "on table". */
const LOOKS_TECHNICAL = /\b(SQLSTATE|sqlstate)\b|\bon table "|_(fkey|pkey|key|check)"|\bpg_|\bpostgres|\bsupabase\b/i;

/**
 * Returns text that is safe to show a person. `changed` is true when the
 * original was replaced, so the caller can log it.
 */
export function toFriendlyError(message: unknown, status = 400): { message: string; changed: boolean } {
    const raw = typeof message === 'string' ? message.trim() : '';
    if (!raw) return { message: GENERIC_ERROR, changed: true };

    for (const rule of RULES) {
        if (rule.test.test(raw)) return { message: rule.message, changed: true };
    }
    if (LOOKS_TECHNICAL.test(raw)) return { message: GENERIC_ERROR, changed: true };
    // "Internal server error" and similar say nothing useful to a person.
    if (status >= 500 && /^internal server error$/i.test(raw)) return { message: GENERIC_ERROR, changed: true };

    return { message: raw, changed: false };
}
