import { describe, it, expect } from 'vitest';
import { validateTfn, validateAbn, validateTaxIds, normaliseTaxIds } from '../utils/tax-id';

describe('TFN validation', () => {
    it('accepts a checksum-valid 9-digit TFN', () => {
        // 123456782 — the ATO's documented test TFN. Weighted sum is 253 = 11 x 23.
        const result = validateTfn('123456782');
        expect(result.valid).toBe(true);
        expect(result.valid && result.normalised).toBe('123456782');
    });

    it('accepts spaces and hyphens, because that is how people type it', () => {
        expect(validateTfn('123 456 782').valid).toBe(true);
        expect(validateTfn('123-456-782').valid).toBe(true);
    });

    it('rejects a single-digit typo that has the right length', () => {
        // Length checks alone would pass this. The checksum is the point.
        expect(validateTfn('123456789').valid).toBe(false);
    });

    it('accepts a genuine 8-digit TFN, weighted with the first eight weights', () => {
        // 10000006 → 1x1 + 6x9 = 55 = 11 x 5.
        // The old code left-padded a '0' and used all nine weights, which scores
        // this 64 and rejects it. Around nine in ten real legacy TFNs failed here.
        const result = validateTfn('10000006');

        expect(result.valid).toBe(true);
        // Returned as typed: a value that is already valid must not be rewritten.
        expect(result.valid && result.normalised).toBe('10000006');
    });

    it('accepts 8 digits under EITHER reading, since they cannot be told apart', () => {
        // 10000004 fails as an 8-digit TFN (37) but holds once padded (44), so it
        // is the zero-stripped 010000004 and is normalised back to nine.
        const result = validateTfn('10000004');

        expect(result.valid).toBe(true);
        expect(result.valid && result.normalised).toBe('010000004');
    });

    it('rejects 8 digits that satisfy neither reading', () => {
        // 10000005 scores 46 as an 8-digit TFN and 54 padded. Neither divides by
        // 11, so there is no reading of it that is a TFN.
        expect(validateTfn('10000005').valid).toBe(false);
    });

    it('still recovers a 9-digit TFN whose leading zero the numeric column ate', () => {
        // The other legitimate reading of 8 digits, and the reason the column had
        // to move off `numeric`. 00000001 9 → padded to 000000019, sum 99.
        const result = validateTfn('00000019');

        expect(result.valid).toBe(true);
        expect(result.valid && result.normalised).toBe('000000019');
    });

    it('preserves a leading zero that was typed', () => {
        const result = validateTfn('000000019');

        expect(result.valid).toBe(true);
        expect(result.valid && result.normalised).toHaveLength(9);
    });

    it('rejects an all-zero TFN, which divides by 11 but is not a number', () => {
        // Exactly what an empty `numeric` column produced.
        expect(validateTfn('000000000').valid).toBe(false);
        expect(validateTfn('00000000').valid).toBe(false);
    });

    it('rejects the three lengths found in production', () => {
        // 6, 10 and 20 digits — all accepted by the old numeric column.
        expect(validateTfn('123456').valid).toBe(false);
        expect(validateTfn('1234567890').valid).toBe(false);
        expect(validateTfn('12345678901234567890').valid).toBe(false);
    });

    it('rejects non-digits and empty input', () => {
        expect(validateTfn('abcdefghi').valid).toBe(false);
        expect(validateTfn('').valid).toBe(false);
        expect(validateTfn(null).valid).toBe(false);
    });
});

describe('ABN validation', () => {
    it('accepts a checksum-valid ABN', () => {
        // 51 824 753 556 — the ATO's documented example. Weighted sum 534 = 89 x 6.
        const result = validateAbn('51824753556');
        expect(result.valid).toBe(true);
        expect(result.valid && result.normalised).toBe('51824753556');
    });

    it('accepts the spaced format people copy from ABN Lookup', () => {
        expect(validateAbn('51 824 753 556').valid).toBe(true);
    });

    it('rejects a typo of the right length', () => {
        expect(validateAbn('51824753557').valid).toBe(false);
    });

    it('rejects the wrong number of digits', () => {
        expect(validateAbn('5182475355').valid).toBe(false);
        expect(validateAbn('518247535567').valid).toBe(false);
    });
});

describe('validateTaxIds — the shape the routes use', () => {
    it('treats absent and blank as acceptable, since these are optional fields', () => {
        expect(validateTaxIds({})).toBeNull();
        expect(validateTaxIds({ tfn: '', abn: null })).toBeNull();
        expect(validateTaxIds({ tfn: '   ' })).toBeNull();
    });

    it('reports the first failure', () => {
        expect(validateTaxIds({ tfn: '123456' })).toMatch(/TFN/);
        expect(validateTaxIds({ abn: '123' })).toMatch(/ABN/);
    });

    it('passes a valid pair', () => {
        expect(validateTaxIds({ tfn: '123456782', abn: '51824753556' })).toBeNull();
    });
});

describe('normaliseTaxIds — validate AND canonicalise, for anything that writes', () => {
    it('returns the digits-only form of a value typed with separators', () => {
        const result = normaliseTaxIds({ tfn: '123 456 782', abn: '51 824 753 556' });

        expect(result.ok && result.values).toEqual({ tfn: '123456782', abn: '51824753556' });
    });

    it('turns a blank value into null, not an empty string', () => {
        // '' would read as "already collected" in every IS NULL report.
        const result = normaliseTaxIds({ tfn: '', abn: '   ' });

        expect(result.ok && result.values).toEqual({ tfn: null, abn: null });
    });

    it('leaves an absent key absent, so a partial update stays partial', () => {
        const result = normaliseTaxIds({ tfn: '123456782' });

        expect(result.ok && result.values).toEqual({ tfn: '123456782' });
        expect(result.ok && 'abn' in result.values).toBe(false);
    });

    it('reports the reason instead of a value when the checksum fails', () => {
        const result = normaliseTaxIds({ tfn: '123456789' });

        expect(result.ok).toBe(false);
        expect(!result.ok && result.reason).toMatch(/TFN/);
    });

    it('accepts a payload with neither field', () => {
        expect(normaliseTaxIds({})).toEqual({ ok: true, values: {} });
    });
});
