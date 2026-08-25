/**
 * The password rule, in one place.
 *
 * This was previously `password.length < 6` written out fifteen times across
 * twelve files — seven API routes and eight UI checks — with the message
 * hand-typed at each one and already drifting ("at least 6 characters" vs
 * "at least 6 characters long"). A rule duplicated fifteen times has no single
 * place to change it, which is why it never got raised.
 *
 * ⚠️ THIS IS A SET-TIME RULE ONLY. It must never be applied on the LOGIN path.
 *
 *   Supabase lets an existing user sign in with a password that no longer meets
 *   the current requirements — verified in auth-js 2.98.0, where
 *   `_sessionResponsePassword` attaches `data.weak_password` as an ADVISORY and
 *   explicitly leaves `response.error` null. `signInWithPassword` therefore
 *   returns a valid session with `error: null`.
 *
 *   app/api/auth/login/route.ts turns any `error` into a 401 "Invalid email or
 *   password". So adding a length check to the login path — here, in that
 *   route, or on the login page — would lock out every employee still holding a
 *   6 or 7 character password and tell them their credentials were wrong.
 *   Don't. Raising the minimum is safe precisely because sign-in ignores it.
 *
 * Keep PASSWORD_MIN_LENGTH in step with the Supabase dashboard setting
 * (Authentication → Providers → Email → Minimum password length). If this is
 * LOWER than the dashboard, the app accepts a password that Supabase then
 * rejects on admin.createUser / admin.updateUserById, and the user sees a raw
 * provider error after being told the password was fine. Change the app first,
 * deploy, then raise the dashboard.
 */

/** Supabase's guidance: "Anything less than 8 characters is not recommended." */
export const PASSWORD_MIN_LENGTH = 8;

/** Shared wording, so the UI hint and the server rejection cannot disagree. */
export const PASSWORD_RULE_TEXT = `at least ${PASSWORD_MIN_LENGTH} characters`;

/** The message every caller shows when the rule is not met. */
export const PASSWORD_TOO_SHORT = `Password must be ${PASSWORD_RULE_TEXT}`;

export type PasswordCheck = { valid: true } | { valid: false; reason: string };

/**
 * Check a password that is being SET.
 *
 * Strict about presence: callers for whom the password is optional (onboarding,
 * employee create without a login) guard on the value being present first, so
 * that "not supplied" and "supplied but too short" stay distinguishable.
 */
export function validatePassword(raw: unknown): PasswordCheck {
    if (typeof raw !== 'string' || raw === '') {
        return { valid: false, reason: 'Password is required' };
    }

    // Length is counted on the raw string: a password may legitimately open or
    // close with a space, and trimming would silently accept something shorter
    // than what the user typed.
    if (raw.length < PASSWORD_MIN_LENGTH) {
        return { valid: false, reason: PASSWORD_TOO_SHORT };
    }

    return { valid: true };
}

/** True when `raw` is an acceptable new password. For UI enable/disable state. */
export function isValidPassword(raw: unknown): boolean {
    return validatePassword(raw).valid;
}
