import { describe, it, expect } from 'vitest';
import {
    approvalStatusOf,
    approvedSalesQuery,
    fetchApprovedRows,
    isCountedSale,
    validateSalesDecision,
} from '@/lib/sales-approval';

describe('approvalStatusOf / isCountedSale', () => {
    it('reads a missing status (before 054, owner entries) as approved', () => {
        expect(approvalStatusOf({})).toBe('approved');
        expect(approvalStatusOf(null)).toBe('approved');
        expect(isCountedSale({ approval_status: null })).toBe(true);
    });
    it('keeps pending and rejected out of the totals', () => {
        expect(isCountedSale({ approval_status: 'pending' })).toBe(false);
        expect(isCountedSale({ approval_status: 'rejected' })).toBe(false);
        expect(isCountedSale({ approval_status: 'approved' })).toBe(true);
    });
});

describe('validateSalesDecision', () => {
    it('approves without a reason', () => {
        expect(validateSalesDecision({ decision: 'approve' })).toEqual({ decision: 'approve', reason: null });
    });
    it('needs a reason to reject', () => {
        expect(validateSalesDecision({ decision: 'reject', reason: '  ' })).toHaveProperty('error');
        expect(validateSalesDecision({ decision: 'reject', reason: ' Recount Clerk 2 ' })).toEqual({ decision: 'reject', reason: 'Recount Clerk 2' });
    });
    it('refuses anything else and over-long reasons', () => {
        expect(validateSalesDecision({ decision: 'maybe' })).toHaveProperty('error');
        expect(validateSalesDecision(null)).toHaveProperty('error');
        expect(validateSalesDecision({ decision: 'reject', reason: 'x'.repeat(501) })).toHaveProperty('error');
    });
});

/** A fake PostgREST builder that fails when filtered on a column the database lacks. */
function fakeBuilder(hasColumn: boolean, rows: unknown[]) {
    const filters: string[] = [];
    const b: Record<string, unknown> = {
        eq: (col: string) => { filters.push(col); return b; },
        range: () => b,
        then: (res: (v: unknown) => unknown) => Promise.resolve(
            !hasColumn && filters.includes('approval_status')
                ? { data: null, error: { message: 'column ShiftSale.approval_status does not exist' } }
                : { data: rows, error: null },
        ).then(res),
    };
    return { b, filters };
}

describe('approved-only reads', () => {
    it('filters on approval_status when the column exists', async () => {
        const made: string[][] = [];
        const r = await approvedSalesQuery(() => { const f = fakeBuilder(true, [{ id: 1 }]); made.push(f.filters); return f.b; });
        expect(r.data).toEqual([{ id: 1 }]);
        expect(made[0]).toContain('approval_status');
        expect(made).toHaveLength(1);
    });
    it('falls back to unfiltered before migration 054', async () => {
        const made: string[][] = [];
        const r = await approvedSalesQuery(() => { const f = fakeBuilder(false, [{ id: 2 }]); made.push(f.filters); return f.b; });
        expect(r.error).toBeNull();
        expect(r.data).toEqual([{ id: 2 }]);
        expect(made).toHaveLength(2);
        expect(made[1]).not.toContain('approval_status');
    });
    it('paginated reads fall back too', async () => {
        const rows = await fetchApprovedRows(() => fakeBuilder(false, [{ id: 3 }]).b, 'ShiftSale');
        expect(rows).toEqual([{ id: 3 }]);
    });
});
