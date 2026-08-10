import { describe, it, expect } from 'vitest';

/**
 * Tests for the pure visitor-log helpers.
 *
 * `sanitiseSearchTerm` is the one that guards a real hazard rather than a typo:
 * it is the injection guard for the PostgREST `.or()` filter string in
 * listVisits. app/api/employees/route.ts:77 interpolates raw user input into
 * `.or()`; this exists so the visitor log does not.
 */

import {
    DEFAULT_SORT_COLUMN,
    MAX_LENGTHS,
    isValidDateString,
    normaliseText,
    parseTimeSearch,
    resolveSortColumn,
    sanitiseSearchTerm,
    validateVisitorInput,
} from '@/lib/visitor-utils';

const NOW = new Date('2026-08-09T02:00:00.000Z');

/** The smallest input that should pass. */
const valid = () => ({
    visitor_name: 'Jordan Blake',
    visitor_type: 'contractor',
});

describe('validateVisitorInput', () => {
    it('accepts a minimal valid record', () => {
        expect(validateVisitorInput(valid(), { now: NOW })).toBeNull();
    });

    it('requires a visitor name', () => {
        expect(validateVisitorInput({ ...valid(), visitor_name: '   ' }, { now: NOW }))
            .toBe('Visitor name is required.');
    });

    it('caps the visitor name length', () => {
        expect(validateVisitorInput({ ...valid(), visitor_name: 'x'.repeat(121) }, { now: NOW }))
            .toBe(`Visitor name must be ${MAX_LENGTHS.visitor_name} characters or fewer.`);
    });

    it('rejects a visitor type outside the union', () => {
        expect(validateVisitorInput({ ...valid(), visitor_type: 'inspector' }, { now: NOW }))
            .toBe('Invalid visitor type.');
    });

    it('rejects an implausible phone number', () => {
        expect(validateVisitorInput({ ...valid(), visitor_phone: 'call me' }, { now: NOW }))
            .toBe('Visitor phone is not a valid phone number.');
    });

    it('accepts common AU phone formats', () => {
        for (const phone of ['0412 345 678', '+61 412 345 678', '(07) 3000 1234', '07-3000-1234']) {
            expect(validateVisitorInput({ ...valid(), visitor_phone: phone }, { now: NOW })).toBeNull();
        }
    });

    it('skips phone validation when the field is blank', () => {
        expect(validateVisitorInput({ ...valid(), visitor_phone: '' }, { now: NOW })).toBeNull();
    });

    it('caps purpose and notes', () => {
        expect(validateVisitorInput({ ...valid(), visit_purpose: 'x'.repeat(501) }, { now: NOW }))
            .toBe(`Purpose of visit must be ${MAX_LENGTHS.visit_purpose} characters or fewer.`);
        expect(validateVisitorInput({ ...valid(), notes: 'x'.repeat(1001) }, { now: NOW }))
            .toBe(`Notes must be ${MAX_LENGTHS.notes} characters or fewer.`);
    });

    // ── arrival window ──

    it('tolerates a small amount of clock skew into the future', () => {
        const arrived = new Date(NOW.getTime() + 4 * 60 * 1000).toISOString();
        expect(validateVisitorInput({ ...valid(), arrived_at: arrived }, { now: NOW })).toBeNull();
    });

    it('rejects an arrival an hour in the future', () => {
        const arrived = new Date(NOW.getTime() + 60 * 60 * 1000).toISOString();
        expect(validateVisitorInput({ ...valid(), arrived_at: arrived }, { now: NOW }))
            .toBe('Arrival time cannot be in the future.');
    });

    it('rejects an arrival more than 30 days back', () => {
        const arrived = new Date(NOW.getTime() - 31 * 24 * 60 * 60 * 1000).toISOString();
        expect(validateVisitorInput({ ...valid(), arrived_at: arrived }, { now: NOW }))
            .toBe('Arrival time cannot be more than 30 days in the past.');
    });

    it('rejects an unparseable arrival time', () => {
        expect(validateVisitorInput({ ...valid(), arrived_at: 'yesterday' }, { now: NOW }))
            .toBe('Arrival time is not a valid date and time.');
    });

    // ── patch mode ──

    it('skips absent identity fields when requireIdentity is false', () => {
        expect(validateVisitorInput({ notes: 'Left via the loading dock.' }, {
            now: NOW,
            requireIdentity: false,
        })).toBeNull();
    });

    it('still validates identity fields that ARE present in patch mode', () => {
        expect(validateVisitorInput({ visitor_type: 'nope' }, { now: NOW, requireIdentity: false }))
            .toBe('Invalid visitor type.');
    });
});

describe('sanitiseSearchTerm', () => {
    it('neutralises an attempt to inject an extra PostgREST condition', () => {
        const injected = 'a,visitor_name.neq.x';
        const cleaned = sanitiseSearchTerm(injected);
        expect(cleaned).not.toContain(',');
        expect(cleaned).not.toContain('.');
        expect(cleaned).not.toContain('visitor_name.neq');
    });

    it('strips LIKE wildcards so a search cannot match everything', () => {
        expect(sanitiseSearchTerm('%_%')).toBe('');
    });

    it('strips parentheses, asterisks and quotes', () => {
        expect(sanitiseSearchTerm(`(ac*me)"'`)).toBe('ac me');
    });

    it('keeps ordinary search text intact', () => {
        expect(sanitiseSearchTerm('  Acme  Refrigeration ')).toBe('Acme Refrigeration');
    });

    it('returns an empty string for non-strings', () => {
        expect(sanitiseSearchTerm(undefined)).toBe('');
        expect(sanitiseSearchTerm(null)).toBe('');
        expect(sanitiseSearchTerm(42)).toBe('');
    });
});

describe('parseTimeSearch', () => {
    it('normalises an hour:minute term to a zero-padded prefix', () => {
        expect(parseTimeSearch('14:30')).toBe('14:30');
        expect(parseTimeSearch('9:05')).toBe('09:05');
        expect(parseTimeSearch('  07:00  ')).toBe('07:00');
    });

    it('treats a bare 1-2 digit number as a whole hour', () => {
        expect(parseTimeSearch('14')).toBe('14');
        expect(parseTimeSearch('9')).toBe('09');
        expect(parseTimeSearch('0')).toBe('00');
    });

    it('tolerates a trailing colon mid-typing', () => {
        expect(parseTimeSearch('14:')).toBe('14');
    });

    it('rejects impossible clock values', () => {
        expect(parseTimeSearch('24')).toBeNull();
        expect(parseTimeSearch('25:00')).toBeNull();
        expect(parseTimeSearch('12:60')).toBeNull();
    });

    it('leaves non-time terms to the name/company search', () => {
        for (const term of ['Acme', '2026-08-09', '123', 'a14', '14:3', '', null, 14]) {
            expect(parseTimeSearch(term)).toBeNull();
        }
    });
});

describe('resolveSortColumn', () => {
    it('allows whitelisted columns', () => {
        expect(resolveSortColumn('visitor_name')).toBe('visitor_name');
        expect(resolveSortColumn('visit_date')).toBe('visit_date');
    });

    it('falls back for anything else', () => {
        for (const bad of ['business_id', '; drop table', '', undefined, null, 7]) {
            expect(resolveSortColumn(bad)).toBe(DEFAULT_SORT_COLUMN);
        }
    });
});

describe('normaliseText', () => {
    it('trims and collapses internal whitespace', () => {
        expect(normaliseText('  Acme   Pty   Ltd  ', 120)).toBe('Acme Pty Ltd');
    });

    it('returns null for blank input', () => {
        expect(normaliseText('   ', 120)).toBeNull();
        expect(normaliseText('', 120)).toBeNull();
        expect(normaliseText(undefined, 120)).toBeNull();
    });

    it('truncates at the cap', () => {
        expect(normaliseText('x'.repeat(200), 10)).toHaveLength(10);
    });
});

describe('isValidDateString', () => {
    it('accepts a real calendar date', () => {
        expect(isValidDateString('2026-08-09')).toBe(true);
    });

    it('rejects malformed or impossible dates', () => {
        for (const bad of ['2026-8-9', '09-08-2026', '2026-02-30', 'today', '', null]) {
            expect(isValidDateString(bad)).toBe(false);
        }
    });
});
