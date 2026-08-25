/**
 * Per-business self-registration codes.
 *
 * /api/employees/join creates a working staff account for an anonymous caller,
 * so the code is the only thing standing in front of it. It used to be
 * EMPLOYEE_JOIN_CODE — one deployment-wide secret, no expiry, revocable only by
 * editing an environment variable and redeploying. That forced the join route
 * to refuse to run at all once a second Business row existed, because a shared
 * secret cannot say which tenant the caller meant.
 *
 * A code that belongs to a business identifies the tenant, rotates from the UI,
 * and expires on its own. Columns come from migration 017.
 */

/**
 * Unambiguous alphabet: no O/0, I/1/L, or U (which turns codes into words more
 * often than you would like). These get read aloud and typed off a screen.
 */
const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';

/** Length 10 over a 30-character alphabet ≈ 49 bits — far past guessable at 5 attempts/hour. */
const CODE_LENGTH = 10;

/** How long a freshly issued code lasts unless the caller says otherwise. */
export const DEFAULT_JOIN_CODE_DAYS = 30;

/**
 * A new code, using the platform CSPRNG.
 *
 * `Math.random()` is not acceptable here: this is a credential, and the
 * previous implementation of this endpoint generated codes with it — then
 * stored them nowhere, so what it displayed was never checked against anything.
 */
export function generateJoinCode(): string {
    const bytes = new Uint8Array(CODE_LENGTH);
    crypto.getRandomValues(bytes);

    // Rejection-free modulo bias is not worth chasing here: the alphabet is 30
    // and the bias across 256 is under 7%, which costs a fraction of a bit.
    let code = '';
    for (const byte of bytes) code += ALPHABET[byte % ALPHABET.length];
    return code;
}

/** Codes are stored and compared uppercase; people type them however they like. */
export function normaliseJoinCode(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;

    const value = raw.trim().toUpperCase().replace(/[\s-]/g, '');
    return value === '' ? null : value;
}

export function joinCodeExpiry(days = DEFAULT_JOIN_CODE_DAYS, from = new Date()): string {
    return new Date(from.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

/** True once `expiresAt` has passed. A null expiry never expires. */
export function isJoinCodeExpired(expiresAt: string | null | undefined, now = new Date()): boolean {
    if (!expiresAt) return false;

    const parsed = Date.parse(expiresAt);
    // An unparseable expiry is treated as expired: failing closed on a value
    // nobody can read is the only safe reading for a credential.
    if (Number.isNaN(parsed)) return true;

    return parsed <= now.getTime();
}

/**
 * True when a Postgres error is "that column does not exist".
 *
 * Both routes work before migration 017 is applied by falling back to the old
 * environment-variable path, so deploy order does not matter.
 */
export function isMissingJoinCodeColumn(error: { code?: string; message?: string } | null): boolean {
    if (!error) return false;

    return (
        error.code === '42703' ||
        (error.message ?? '').includes('join_code')
    );
}
