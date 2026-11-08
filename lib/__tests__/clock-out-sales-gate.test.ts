import { describe, it, expect, vi } from 'vitest';

/*
 * Clock-out and the Sales Entry task (2026-11-05 fixes):
 *   1. the clock-out checks the shift the person clocked IN for, not the one
 *      starting soonest (two shifts in a day);
 *   2. the sales gate trusts the saved sale, repairs a task left "pending",
 *      and says "sent back" (with the reason) for a rejected entry.
 */

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));
vi.mock('@/lib/notifications', () => ({ createNotification: async () => ({ success: true }) }));
vi.mock('@/lib/auth', () => ({ getBusinessTimezone: async () => 'Australia/Sydney' }));

import { resolveClockOutShift, resolveActiveOrClosestShift } from '@/lib/shift-utils';
import { validateClockOutSales, SALES_REQUIRED_MESSAGE } from '@/lib/sales-entry-server';

const SYD = 'Australia/Sydney';
const morning = { shift_id: 'am', start_time: '2026-11-03T05:00:00', end_time: '2026-11-03T13:00:00' };
const evening = { shift_id: 'pm', start_time: '2026-11-03T16:00:00', end_time: '2026-11-04T00:00:00' };
// 13:10 Sydney on 3 Nov 2026 (AEDT, UTC+11) = 02:10 UTC.
const at1310 = new Date('2026-11-03T02:10:00Z');

describe('resolveClockOutShift — two shifts in a day', () => {
    it('the old picker chose the evening shift at 13:10 (the bug)', () => {
        expect(resolveActiveOrClosestShift([morning, evening], SYD, at1310).shift_id).toBe('pm');
    });

    it('picks the shift the person clocked in for', () => {
        expect(resolveClockOutShift([morning, evening], SYD, '2026-11-03T04:58:00', at1310).shift_id).toBe('am');
        expect(resolveClockOutShift([morning, evening], SYD, '2026-11-03T15:55:00', at1310).shift_id).toBe('pm');
    });

    it('without a clock-in, measures to the nearer edge of each shift', () => {
        expect(resolveClockOutShift([morning, evening], SYD, null, at1310).shift_id).toBe('am');
    });

    it('handles an overnight shift and a single shift', () => {
        const overnight = { shift_id: 'night', start_time: '2026-11-01T21:00:00', end_time: '2026-11-02T05:00:00' };
        expect(resolveClockOutShift([overnight], SYD, '2026-11-01T21:00:00')).toBe(overnight);
        const early = { shift_id: 'early', start_time: '2026-11-01T06:00:00', end_time: '2026-11-01T10:00:00' };
        expect(resolveClockOutShift([early, overnight], SYD, '2026-11-01T23:30:00').shift_id).toBe('night');
    });
});

/** A tiny client: ShiftChecklistItem / ShiftSale reads, updates recorded. */
function client(tasks: Array<Record<string, unknown>>, sales: Array<Record<string, unknown>>, defaultClerks?: number) {
    const updates: Array<{ table: string; row: Record<string, unknown> }> = [];
    const from = (table: string) => {
        let row: Record<string, unknown> | null = null;
        // .is(column, null): the other clerks on the shift (no checklist_item_id).
        const isFilters: Array<[string, unknown]> = [];
        const q: Record<string, unknown> = {
            select: () => q,
            update: (r: Record<string, unknown>) => { row = r; return q; },
            eq: () => q,
            in: () => q,
            is: (c: string, v: unknown) => { isFilters.push([c, v]); return q; },
            maybeSingle: () => Promise.resolve({ data: table === 'Business' ? { sales_entry_default_clerks: defaultClerks ?? 2 } : null, error: null }),
            then: (res: (v: unknown) => unknown) => {
                if (row) { updates.push({ table, row }); return Promise.resolve({ error: null }).then(res); }
                const base = table === 'ShiftSale' ? sales : tasks;
                const data = base.filter((r) => isFilters.every(([c, v]) => (r[c] ?? null) === v));
                return Promise.resolve({ data, error: null }).then(res);
            },
        };
        return q;
    };
    return { db: { from }, updates };
}

const task = (status: string) => ({ checklist_item_id: 'i1', task_text: 'Sales Entry', status });

describe('validateClockOutSales', () => {
    it('lets a done task through', async () => {
        const { db } = client([task('done')], []);
        expect((await validateClockOutSales('s1', db)).blocked).toBe(false);
    });

    it('lets every clerk entered through while the owner has still to approve (the task stays pending)', async () => {
        const { db, updates } = client([task('pending')], [{ checklist_item_id: 'i1', shift_sale_id: 'sale-1', approval_status: 'pending', submitted_at: '2026-11-03T12:58:00Z' }]);
        const gate = await validateClockOutSales('s1', db);
        expect(gate.blocked).toBe(false);
        // 'done' means approved now: the clock-out does not tick it.
        expect(updates).toEqual([]);
    });

    describe('every clerk the shift needs (2026-11-08)', () => {
        const withBiz = { ...task('pending'), business_id: 'b1' };
        const clerk1 = { checklist_item_id: 'i1', shift_sale_id: 'c1', approval_status: 'approved' };
        const clerk2 = { checklist_item_id: null, shift_sale_id: 'c2', approval_status: 'pending' };

        it('blocks with only Clerk 1 entered when the shift has two, and says how many are left', async () => {
            const { db } = client([withBiz], [clerk1], 2);
            const gate = await validateClockOutSales('s1', db);
            expect(gate.blocked).toBe(true);
            expect(gate.rejected).toBe(false);
            expect(gate.message).toMatch(/^Sales Entry Required: enter 1 more clerk/);
        });

        it('lets both clerks through, one approved and one waiting', async () => {
            const { db } = client([withBiz], [clerk1, clerk2], 2);
            expect((await validateClockOutSales('s1', db)).blocked).toBe(false);
        });

        it('one clerk is enough when the owner set one', async () => {
            const { db } = client([withBiz], [clerk1], 1);
            expect((await validateClockOutSales('s1', db)).blocked).toBe(false);
        });
    });

    it('blocks a rejected entry and says why', async () => {
        const { db } = client([task('pending')], [{ checklist_item_id: 'i1', shift_sale_id: 'sale-1', approval_status: 'rejected', rejection_reason: 'Recount Clerk 2' }]);
        const gate = await validateClockOutSales('s1', db);
        expect(gate.blocked).toBe(true);
        expect(gate.rejected).toBe(true);
        expect(gate.message).toMatch(/^Sales Entry Required: the owner sent your sales back\. "Recount Clerk 2" Fix it/);
    });

    it('blocks when nothing was submitted', async () => {
        const { db } = client([task('pending')], []);
        const gate = await validateClockOutSales('s1', db);
        expect(gate).toMatchObject({ blocked: true, rejected: false, message: SALES_REQUIRED_MESSAGE });
    });
});
