import { describe, it, expect } from 'vitest';
import { normaliseEmployeeIds, MAX_EMPLOYEE_IDS } from '@/lib/employee-ids';

describe('normaliseEmployeeIds', () => {
    it('reads nothing as "everyone"', () => {
        expect(normaliseEmployeeIds(undefined, undefined)).toEqual({ ids: undefined });
        expect(normaliseEmployeeIds('', [])).toEqual({ ids: undefined });
        expect(normaliseEmployeeIds(null, null)).toEqual({ ids: undefined });
    });

    it('keeps the historical single id working', () => {
        expect(normaliseEmployeeIds('e1', undefined)).toEqual({ ids: ['e1'] });
    });

    it('accepts a bulk list, de-duplicated and trimmed', () => {
        expect(normaliseEmployeeIds(undefined, ['e1', ' e2 ', 'e1'])).toEqual({ ids: ['e1', 'e2'] });
    });

    it('unions both forms when a body sends both', () => {
        expect(normaliseEmployeeIds('e1', ['e2'])).toEqual({ ids: ['e1', 'e2'] });
    });

    it('refuses malformed input in words', () => {
        expect(normaliseEmployeeIds(42, undefined)).toMatchObject({ error: expect.stringContaining('employee_id') });
        expect(normaliseEmployeeIds(undefined, 'e1')).toMatchObject({ error: expect.stringContaining('array') });
        expect(normaliseEmployeeIds(undefined, ['e1', ''])).toMatchObject({ error: expect.stringContaining('non-empty') });
        expect(normaliseEmployeeIds(undefined, ['e1', 3])).toMatchObject({ error: expect.stringContaining('non-empty') });
    });

    it('caps the selection', () => {
        const ids = Array.from({ length: MAX_EMPLOYEE_IDS + 1 }, (_, i) => `e${i}`);
        expect(normaliseEmployeeIds(undefined, ids)).toMatchObject({ error: expect.stringContaining('at most') });
    });
});
