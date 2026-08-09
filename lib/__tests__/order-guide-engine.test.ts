import { describe, it, expect, vi } from 'vitest';

/**
 * Tests for validateOrderCompletion (plan 3.5).
 *
 * This gate decides whether an employee may clock out with ordering tasks
 * outstanding. It previously returned `blocked: false` from its catch block, so
 * any transient database error waved them straight through.
 */

type Result = { data?: any; error?: any };

function makeQuery(result: Result) {
    const q: any = {
        select: () => q,
        eq: () => q,
        in: () => q,
        is: () => q,
        not: () => q,
        gt: () => q,
        single: () => Promise.resolve(result),
        maybeSingle: () => Promise.resolve(result),
        then: (res: any, rej: any) => Promise.resolve(result).then(res, rej),
    };
    return q;
}

/**
 * Table results may be a single Result, or an array consumed in order — the
 * latter lets a test model "first query fails, retry succeeds".
 */
function makeClient(results: Record<string, Result | Result[]>) {
    const counters: Record<string, number> = {};
    return {
        from: (table: string) => {
            const entry = results[table];
            let result: Result;
            if (Array.isArray(entry)) {
                const i = counters[table] ?? 0;
                counters[table] = i + 1;
                result = entry[Math.min(i, entry.length - 1)] ?? { data: [], error: null };
            } else {
                result = entry ?? { data: [], error: null };
            }
            return makeQuery(result);
        },
    } as any;
}

vi.mock('../notifications', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
}));

import { validateOrderCompletion } from '@/lib/order-guide-engine';

/** A shift whose checklist draws on a template categorised as 'ordering'. */
const ORDERING_SHIFT = {
    ShiftChecklistItem: { data: [{ source_template_id: 'tpl-1' }], error: null },
    ChecklistTemplate: { data: [{ template_id: 'tpl-1', category: 'ordering' }], error: null },
};

const task = (order_status: string, comment_reason: string | null = null) => ({
    order_status,
    comment_reason,
    category_id: 'cat-1',
    category: { category_name: 'Fruit & Veg' },
});

describe('validateOrderCompletion', () => {
    it('does not block a shift with no ordering responsibility', async () => {
        const client = makeClient({
            ShiftChecklistItem: { data: [{ source_template_id: 'tpl-1' }], error: null },
            ChecklistTemplate: { data: [{ template_id: 'tpl-1', category: 'cleaning' }], error: null },
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result).toMatchObject({ hasOrderingTasks: false, blocked: false });
    });

    it('blocks when an ordering task is still pending', async () => {
        const client = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: [task('pending')], error: null },
            OrderReport: { data: [], error: null },
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result.blocked).toBe(true);
        expect(result.pendingCount).toBe(1);
        expect(result.pendingCategories).toEqual(['Fruit & Veg']);
        expect(result.systemError).toBeFalsy();
    });

    it('blocks an "issue" task that has no reason recorded', async () => {
        const client = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: [task('issue', '   ')], error: null },
            OrderReport: { data: [], error: null },
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result.blocked).toBe(true);
    });

    it('allows an "issue" task once a reason is recorded', async () => {
        const client = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: [task('issue', 'Supplier out of stock')], error: null },
            OrderReport: { data: [], error: null },
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result.blocked).toBe(false);
    });

    it('does not block once the category has a confirmed order report', async () => {
        const client = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: [task('pending')], error: null },
            OrderReport: { data: [{ category_id: 'cat-1', order_date: '2026-08-06', shift_id: 'shift-1' }], error: null },
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result.blocked).toBe(false);
    });

    it('3.5 — FAILS CLOSED when the check itself errors', async () => {
        const client = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: null, error: { message: 'connection reset' } },
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result.blocked).toBe(true);
        // Flagged as a system fault so the caller phrases it as such rather than
        // reporting phantom outstanding tasks to the employee.
        expect(result.systemError).toBe(true);
        expect(result.pendingCategories).toEqual([]);
    });

    it('3.5 — fails closed when the order-report lookup errors on BOTH attempts', async () => {
        const client = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: [task('pending')], error: null },
            OrderReport: { data: null, error: { message: 'connection reset' } },
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result.blocked).toBe(true);
        expect(result.systemError).toBe(true);
    });
});

describe('fetchOrderReports — reads the OrderReport table (3.1/3.2)', () => {
    // Was: AuditLog rows with table_name = 'OrderReport', with the date dug out
    // of a jsonb payload. The audit log doubling as a primary store meant routine
    // log pruning would silently un-complete historical orders. Migration 001
    // moved this to a real table with indexed order_date and shift_id columns —
    // which also removed the jsonb-accessor fallback this used to need.

    it('queries OrderReport, not AuditLog', async () => {
        const seen: string[] = [];
        const base = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: [task('pending')], error: null },
            OrderReport: { data: [], error: null },
        });
        const client = { from: (t: string) => { seen.push(t); return base.from(t); } } as any;

        await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);

        expect(seen).toContain('OrderReport');
        expect(seen).not.toContain('AuditLog');
    });

    it('treats a confirmed category as satisfied', async () => {
        const client = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: [task('pending')], error: null },
            OrderReport: {
                data: [{ category_id: 'cat-1', order_date: '2026-08-06', shift_id: 'shift-1' }],
                error: null,
            },
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result.blocked).toBe(false);
        expect(result.systemError).toBeFalsy();
    });

    it('does not treat another category as satisfying this one', async () => {
        const client = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: [task('pending')], error: null },
            OrderReport: {
                data: [{ category_id: 'cat-9', order_date: '2026-08-06', shift_id: 'shift-1' }],
                error: null,
            },
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result.blocked).toBe(true);
        expect(result.systemError).toBeFalsy();
    });
});
