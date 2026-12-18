import { describe, it, expect } from 'vitest';
import { businessDetailsError, isAbnError } from '../utils/registration';

/**
 * Step 1 of /register only checked the ABN field was not empty. The checksum
 * ran on the server after step 2, so a typo came back on a screen without the
 * ABN field, and every try spent one of five registration attempts an hour.
 */
describe('businessDetailsError — step 1 of /register', () => {
    const GOOD_ABN = '51824753556'; // the ATO's documented example

    it('lets a valid business through, in the spaced format ABN Lookup shows', () => {
        expect(businessDetailsError({ businessName: 'Café Luna', abn: GOOD_ABN })).toBeNull();
        expect(businessDetailsError({ businessName: 'Café Luna', abn: '51 824 753 556' })).toBeNull();
    });

    it('asks for both fields when either is missing or blank', () => {
        expect(businessDetailsError({ businessName: '', abn: GOOD_ABN })).toMatch(/business name and ABN/);
        expect(businessDetailsError({ businessName: 'Café Luna', abn: '   ' })).toMatch(/business name and ABN/);
    });

    it('catches an ABN typo before the person leaves the step', () => {
        expect(businessDetailsError({ businessName: 'Café Luna', abn: '51824753557' })).toMatch(/checksum/);
        expect(businessDetailsError({ businessName: 'Café Luna', abn: '5182475355' })).toMatch(/11 digits/);
    });
});

describe('isAbnError — which server errors send the form back to step 1', () => {
    it('recognises the ABN refusals the register route gives', () => {
        expect(isAbnError('ABN checksum failed — check for a typo')).toBe(true);
        expect(isAbnError('A business with this ABN is already registered. If it is yours, sign in instead.')).toBe(true);
    });

    it('leaves the person on step 2 for anything else', () => {
        expect(isAbnError('An account with this email address already exists.')).toBe(false);
        expect(isAbnError('Too many attempts. Please try again in 3600 seconds.')).toBe(false);
        expect(isAbnError(undefined)).toBe(false);
    });
});
