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
            AuditLog: { data: [], error: null },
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
            AuditLog: { data: [], error: null },
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result.blocked).toBe(true);
    });

    it('allows an "issue" task once a reason is recorded', async () => {
        const client = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: [task('issue', 'Supplier out of stock')], error: null },
            AuditLog: { data: [], error: null },
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result.blocked).toBe(false);
    });

    it('does not block once the category has a confirmed order report', async () => {
        const client = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: [task('pending')], error: null },
            AuditLog: { data: [{ record_id: 'cat-1' }], error: null },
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
            AuditLog: { data: null, error: { message: 'connection reset' } },
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result.blocked).toBe(true);
        expect(result.systemError).toBe(true);
    });
});

describe('fetchOrderReports — JSONB filter fallback', () => {
    // The date filter uses `after_value->>date`, which is only valid if the column
    // is jsonb. That is unverified against the live schema, and the result feeds a
    // FAIL-CLOSED gate — so an unsupported filter must degrade, not block everyone.
    it('falls back to in-memory filtering when the SQL date filter is rejected', async () => {
        const client = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: [task('pending')], error: null },
            AuditLog: [
                // 1st call: the JSONB accessor is rejected by the database
                { data: null, error: { message: 'operator does not exist: text ->> unknown' } },
                // 2nd call: unfiltered fetch succeeds, filtered in memory afterwards
                {
                    data: [
                        { record_id: 'cat-1', after_value: { date: '2026-08-06' } },
                        { record_id: 'cat-9', after_value: { date: '2020-01-01' } },
                    ],
                    error: null,
                },
            ],
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);

        // cat-1 was reported for this date, so the pending task no longer blocks —
        // the same answer the fast path would have produced.
        expect(result.blocked).toBe(false);
        expect(result.systemError).toBeFalsy();
    });

    it('does not let stale-dated reports through the in-memory filter', async () => {
        const client = makeClient({
            ...ORDERING_SHIFT,
            DailyOrderTask: { data: [task('pending')], error: null },
            AuditLog: [
                { data: null, error: { message: 'operator does not exist' } },
                // Only an old report exists — must not satisfy today's requirement.
                { data: [{ record_id: 'cat-1', after_value: { date: '2020-01-01' } }], error: null },
            ],
        });

        const result = await validateOrderCompletion('biz-1', '2026-08-06', 'shift-1', client);
        expect(result.blocked).toBe(true);
        expect(result.systemError).toBeFalsy();
    });
});
