import { validateAbn } from './tax-id';

/**
 * Step 1 of /register — the business details — checked before moving on.
 *
 * This used to check only that the ABN field was not empty. The checksum ran
 * on the server when "Create Account" was pressed on step 2, so a typo came
 * back on a screen that no longer showed the ABN, and each try spent one of
 * the five registration attempts an hour. Same rule as the server
 * (validateAbn), run where the field is.
 *
 * Returns the message to show, or null when the step may continue.
 */
export function businessDetailsError(details: { businessName: string; abn: string }): string | null {
    if (!details.businessName.trim() || !details.abn.trim()) {
        return 'Please fill in business name and ABN';
    }

    const abnCheck = validateAbn(details.abn);
    if (!abnCheck.valid) return abnCheck.reason;

    return null;
}

/**
 * True when a registration error from the server is about the ABN, so the form
 * can send the person back to the step where they can fix it.
 */
export function isAbnError(message: unknown): boolean {
    return typeof message === 'string' && /\bABN\b/.test(message);
}
