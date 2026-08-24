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

/** ATO TFN weighting — sum of digit*weight must be divisible by 11. */
const TFN_WEIGHTS = [1, 4, 3, 7, 5, 8, 6, 9, 10];

/** ABN weighting — subtract 1 from the first digit, sum must be divisible by 89. */
const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];

export type TaxIdCheck = { valid: true; normalised: string } | { valid: false; reason: string };

/** Strip spaces and hyphens — people type TFNs as "123 456 789". */
function digitsOnly(raw: string): string {
    return raw.replace(/[\s-]/g, '');
}

/**
 * Validate a Tax File Number.
 *
 * Accepts 8 or 9 digits: 8-digit TFNs were issued historically and are still
 * valid, so rejecting them would lock out long-tenured employees.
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

    // Left-pad an 8-digit TFN so the weights line up. This is also why the
    // column is text: padding a number back to 9 digits is only possible
    // because the leading zero survived.
    const padded = value.padStart(9, '0');

    const sum = padded
        .split('')
        .reduce((acc, digit, i) => acc + Number(digit) * TFN_WEIGHTS[i], 0);

    if (sum % 11 !== 0) {
        return { valid: false, reason: 'TFN checksum failed — check for a typo' };
    }

    return { valid: true, normalised: padded };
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
