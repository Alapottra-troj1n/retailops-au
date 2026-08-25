/**
 * TFN and ABN validation.
 *
 * These are written from five places (employee create, employee update, join,
 * onboarding, profile) and none of them validated anything. Combined with the
 * old `numeric` column type that let any number through, three of the eight
 * TFNs in production are unusable — 6, 10 and 20 digits.
 *
 * Both numbers carry a checksum, so a typo is detectable rather than merely
 * being the wrong length. Neither is a secret-strength check: the point is to
 * reject data that could never be lodged, at the moment it is entered.
 */

/**
 * ATO TFN weighting — sum of digit*weight must be divisible by 11.
 *
 * An 8-digit TFN uses the FIRST EIGHT of these weights, which falls out of
 * indexing the list by digit position. It is not a 9-digit TFN with a zero in
 * front: padding shifts every digit one slot along and applies the wrong weight
 * to all of them.
 */
const TFN_WEIGHTS = [1, 4, 3, 7, 5, 8, 6, 9, 10];

/** ABN weighting — subtract 1 from the first digit, sum must be divisible by 89. */
const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];

export type TaxIdCheck = { valid: true; normalised: string } | { valid: false; reason: string };

/** Strip spaces and hyphens — people type TFNs as "123 456 789". */
function digitsOnly(raw: string): string {
    return raw.replace(/[\s-]/g, '');
}

/** Weighted sum of `digits` against the leading `digits.length` weights. */
function tfnWeightedSum(digits: string): number {
    return digits
        .split('')
        .reduce((acc, digit, i) => acc + Number(digit) * TFN_WEIGHTS[i], 0);
}

/**
 * Validate a Tax File Number.
 *
 * Accepts 8 or 9 digits. Nine is the modern length; eight is accepted for two
 * genuinely different reasons, and they need different arithmetic:
 *
 *   1. TFNs issued historically are eight digits, and are weighted with the
 *      FIRST EIGHT weights — 1,4,3,7,5,8,6,9.
 *   2. A nine-digit TFN beginning with 0 that passed through the old `numeric`
 *      column (see migration 010) comes back with the leading zero gone. Here
 *      the lost digit really was a 0, so re-padding to nine restores it.
 *
 * This used to handle case 2 only, while its comment claimed case 1: every
 * eight-digit input was left-padded and run against the nine weights, which
 * shifts each digit one slot and produces a different sum. That rejected around
 * nine in ten real legacy TFNs — and, failing in both directions, accepted a
 * similar share of numbers that are not TFNs at all.
 *
 * The two readings cannot be told apart from the digits alone, so an eight-digit
 * value is accepted if EITHER holds, and normalised to whichever matched.
 */
export function validateTfn(raw: unknown): TaxIdCheck {
    if (typeof raw !== 'string' && typeof raw !== 'number') {
        return { valid: false, reason: 'TFN must be text' };
    }

    const value = digitsOnly(String(raw));

    if (value.length === 0) return { valid: false, reason: 'TFN is empty' };
    if (!/^\d+$/.test(value)) return { valid: false, reason: 'TFN must contain digits only' };
    if (value.length !== 8 && value.length !== 9) {
        return { valid: false, reason: `TFN must be 8 or 9 digits, got ${value.length}` };
    }

    // All zeros divides by 11, so the modulus test alone lets it through. It is
    // not a TFN, and it is exactly what an empty `numeric` column produced.
    if (/^0+$/.test(value)) {
        return { valid: false, reason: 'TFN checksum failed — check for a typo' };
    }

    if (value.length === 9) {
        return tfnWeightedSum(value) % 11 === 0
            ? { valid: true, normalised: value }
            : { valid: false, reason: 'TFN checksum failed — check for a typo' };
    }

    // Reading 1: a genuine eight-digit TFN, weighted with the first eight.
    if (tfnWeightedSum(value) % 11 === 0) {
        return { valid: true, normalised: value };
    }

    // Reading 2: a nine-digit TFN that lost its leading zero to the old column.
    const padded = value.padStart(9, '0');
    if (tfnWeightedSum(padded) % 11 === 0) {
        return { valid: true, normalised: padded };
    }

    return { valid: false, reason: 'TFN checksum failed — check for a typo' };
}

/** Validate an ABN (11 digits, modulus 89). */
export function validateAbn(raw: unknown): TaxIdCheck {
    if (typeof raw !== 'string' && typeof raw !== 'number') {
        return { valid: false, reason: 'ABN must be text' };
    }

    const value = digitsOnly(String(raw));

    if (value.length === 0) return { valid: false, reason: 'ABN is empty' };
    if (!/^\d+$/.test(value)) return { valid: false, reason: 'ABN must contain digits only' };
    if (value.length !== 11) {
        return { valid: false, reason: `ABN must be 11 digits, got ${value.length}` };
    }

    const digits = value.split('').map(Number);
    digits[0] -= 1;

    const sum = digits.reduce((acc, digit, i) => acc + digit * ABN_WEIGHTS[i], 0);

    if (sum % 89 !== 0) {
        return { valid: false, reason: 'ABN checksum failed — check for a typo' };
    }

    return { valid: true, normalised: value };
}

/**
 * Validate whichever of tfn/abn are present on a payload, returning the first
 * error message or null. Blank/absent values are allowed through — these are
 * optional fields, and "not collected yet" is a legitimate state.
 */
export function validateTaxIds(payload: { tfn?: unknown; abn?: unknown }): string | null {
    const isBlank = (v: unknown) => v === undefined || v === null || String(v).trim() === '';

    if (!isBlank(payload.tfn)) {
        const result = validateTfn(payload.tfn);
        if (!result.valid) return result.reason;
    }

    if (!isBlank(payload.abn)) {
        const result = validateAbn(payload.abn);
        if (!result.valid) return result.reason;
    }

    return null;
}

/**
 * Validate AND canonicalise whichever of tfn/abn are present.
 *
 * `validateTaxIds` only answers "is this acceptable", which left every caller
 * storing whatever the user typed — "123 456 782" and "123456782" landing in
 * the same column as different strings. Anything writing these to the database
 * should use this instead, so the stored value is the digits-only form the
 * column comment promises.
 *
 * A key that was absent stays absent; a blank one becomes null, since "not
 * collected yet" is a legitimate state for both fields.
 */
export type TaxIdNormalisation =
    | { ok: true; values: { tfn?: string | null; abn?: string | null } }
    | { ok: false; reason: string };

export function normaliseTaxIds(payload: { tfn?: unknown; abn?: unknown }): TaxIdNormalisation {
    const isBlank = (v: unknown) => v === undefined || v === null || String(v).trim() === '';
    const values: { tfn?: string | null; abn?: string | null } = {};

    if (payload.tfn !== undefined) {
        if (isBlank(payload.tfn)) {
            values.tfn = null;
        } else {
            const result = validateTfn(payload.tfn);
            if (!result.valid) return { ok: false, reason: result.reason };
            values.tfn = result.normalised;
        }
    }

    if (payload.abn !== undefined) {
        if (isBlank(payload.abn)) {
            values.abn = null;
        } else {
            const result = validateAbn(payload.abn);
            if (!result.valid) return { ok: false, reason: result.reason };
            values.abn = result.normalised;
        }
    }

    return { ok: true, values };
}
