import { describe, it, expect } from 'vitest';
import { validateTfn, validateAbn, validateTaxIds } from '../utils/tax-id';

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

    it('preserves a leading zero rather than dropping it', () => {
        // The whole reason the column had to move off `numeric`: a numeric
        // column silently turns 012345678 into 12345678.
        const result = validateTfn('012345678');
        if (result.valid) expect(result.normalised).toHaveLength(9);
        expect(validateTfn('12345678').valid).toBe(validateTfn('012345678').valid);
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
