import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Leave ↔ roster rules (lib/leave-logic.ts).
 *
 * Until 2026-09-10 the only test touching this module mocked
 * `checkLeaveConflicts` to `[]`, so the rule was never exercised — and the
 * real function answered `[]` on a database error too, which is "no
 * conflict". Pinned here:
 *   - both reads throw on failure instead of failing open;
 *   - draft AND published shifts count as conflicts for a leave request;
 *   - only APPROVED leave blocks a shift;
 *   - the batching helpers used by GET /api/leave bucket correctly.
 */

type Result = { data?: unknown; error?: { message: string } | null };
type Call = { table: string; filters: Array<[string, string, unknown]> };

let tables: Record<string, Result> = {};
let calls: Call[] = [];

function makeQuery(table: string) {
    const call: Call = { table, filters: [] };
    calls.push(call);
    const result = () => tables[table] ?? { data: [], error: null };
    const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => { call.filters.push(['eq', c, v]); return q; },
        gte: (c: string, v: unknown) => { call.filters.push(['gte', c, v]); return q; },
        lte: (c: string, v: unknown) => { call.filters.push(['lte', c, v]); return q; },
        order: () => q,
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej),
    };
    return q;
}

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({ from: (t: string) => makeQuery(t) }),
}));

import {
    checkLeaveConflicts,
    checkShiftConflictWithLeave,
    attachShiftConflicts,
    conflictLookupBounds,
    formatLeaveRange,
    describeConflictDates,
    describeLeaveBlock,
    LeaveConflictCheckError,
    type ShiftConflict,
} from '@/lib/leave-logic';

const shift = (over: Partial<ShiftConflict>): ShiftConflict => ({
    shift_id: 's-1',
    employee_id: 'BVL0002',
    shift_date: '2026-09-07',
    start_time: '2026-09-07T09:00:00',
    end_time: '2026-09-07T17:00:00',
    shift_status: 'published',
    ...over,
});

beforeEach(() => {
    tables = {};
    calls = [];
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('checkLeaveConflicts — shifts inside the leave range', () => {
    it('returns every shift in the range, draft or published, scoped to the business and employee', async () => {
        tables.Shift = {
            data: [
                shift({ shift_id: 's-draft', shift_date: '2026-09-07', shift_status: 'draft' }),
                shift({ shift_id: 's-pub', shift_date: '2026-09-08', shift_status: 'published' }),
            ],
            error: null,
        };

        const out = await checkLeaveConflicts('biz-1', 'BVL0002', '2026-09-07', '2026-09-09');

        expect(out.map(s => s.shift_id)).toEqual(['s-draft', 's-pub']);
        expect(calls[0].filters).toEqual(expect.arrayContaining([
            ['eq', 'business_id', 'biz-1'],
            ['eq', 'employee_id', 'BVL0002'],
            // From the day before: an overnight shift starting that evening
            // ends on the first day of leave.
            ['gte', 'shift_date', '2026-09-06'],
            ['lte', 'shift_date', '2026-09-09'],
        ]));
        // No status filter — a draft is exactly what the reviewer should see.
        expect(calls[0].filters.find(f => f[1] === 'shift_status')).toBeUndefined();
    });

    it('answers "no conflicts" only when the read actually said so', async () => {
        tables.Shift = { data: [], error: null };
        expect(await checkLeaveConflicts('biz-1', 'BVL0002', '2026-09-07', '2026-09-09')).toEqual([]);
    });

    it('THROWS when the read fails — it used to return [] and let the leave through', async () => {
        tables.Shift = { data: null, error: { message: 'connection reset' } };

        await expect(checkLeaveConflicts('biz-1', 'BVL0002', '2026-09-07', '2026-09-09'))
            .rejects.toBeInstanceOf(LeaveConflictCheckError);
    });
});

describe('checkShiftConflictWithLeave — can this person be rostered on this day?', () => {
    it('only APPROVED leave blocks a shift, and the refusal names the leave type', async () => {
        tables.LeaveRequest = {
            data: [{ request_id: 'lr-1', status: 'approved', start_date: '2026-09-07', end_date: '2026-09-09', LeaveType: { name: 'Annual Leave' } }],
            error: null,
        };

        const out = await checkShiftConflictWithLeave('biz-1', 'BVL0002', '2026-09-08');

        expect(out).toHaveLength(1);
        // Used to read `.leave_type` off the row — a column that does not
        // exist — and told the manager "approved leave (undefined)".
        expect(describeLeaveBlock(out[0], '2026-09-08')).toMatch(
            /^This employee is on approved Annual Leave on 8 Sep\w* 2026 \(7 Sep\w* – 9 Sep\w* 2026\)\. Cancel the leave first, or roster someone else\.$/
        );
        expect(describeLeaveBlock({ LeaveType: null }, '2026-09-08')).toMatch(/on approved leave on 8 Sep\w* 2026\./);
        expect(calls[0].filters).toEqual(expect.arrayContaining([
            ['eq', 'status', 'approved'],
            ['lte', 'start_date', '2026-09-08'],
            ['gte', 'end_date', '2026-09-08'],
        ]));
    });

    it('throws when the read fails rather than rostering someone who may be on leave', async () => {
        tables.LeaveRequest = { data: null, error: { message: 'timeout' } };
        await expect(checkShiftConflictWithLeave('biz-1', 'BVL0002', '2026-09-08'))
            .rejects.toBeInstanceOf(LeaveConflictCheckError);
    });
});

describe('attachShiftConflicts — one batched read bucketed onto many requests', () => {
    const requests = [
        { request_id: 'lr-a', employee_id: 'BVL0002', start_date: '2026-09-07', end_date: '2026-09-08' },
        { request_id: 'lr-b', employee_id: 'BVL0003', start_date: '2026-09-08', end_date: '2026-09-10' },
        { request_id: 'lr-c', employee_id: 'BVL0002', start_date: '2026-09-20', end_date: '2026-09-21' },
    ];
    const shifts = [
        shift({ shift_id: 's-2', employee_id: 'BVL0002', shift_date: '2026-09-08' }),
        shift({ shift_id: 's-1', employee_id: 'BVL0002', shift_date: '2026-09-07' }),
        shift({ shift_id: 's-3', employee_id: 'BVL0003', shift_date: '2026-09-09' }),
        shift({ shift_id: 's-x', employee_id: 'BVL0009', shift_date: '2026-09-08' }), // someone else
        shift({ shift_id: 's-out', employee_id: 'BVL0002', shift_date: '2026-09-15' }), // nobody's range
    ];

    it('gives each request only its own employee\'s shifts inside its own dates, in date order', () => {
        const out = attachShiftConflicts(requests, shifts);
        expect(out.find(r => r.request_id === 'lr-a')!.conflicting_shifts.map(s => s.shift_id)).toEqual(['s-1', 's-2']);
        expect(out.find(r => r.request_id === 'lr-b')!.conflicting_shifts.map(s => s.shift_id)).toEqual(['s-3']);
        expect(out.find(r => r.request_id === 'lr-c')!.conflicting_shifts).toEqual([]);
    });

    it('accepts the timestamp shape PostgREST returns for shift_date, and keeps the end-day shift', () => {
        // Shift.shift_date is `timestamp without time zone`: rows arrive as
        // '2026-09-08T00:00:00'. Compared raw against '2026-09-08' that string
        // is GREATER, so the last day of every range vanished from the card.
        const out = attachShiftConflicts(
            [{ request_id: 'lr-a', employee_id: 'BVL0002', start_date: '2026-09-07', end_date: '2026-09-08' }],
            [
                shift({ shift_id: 's-first', shift_date: '2026-09-07T00:00:00' }),
                shift({ shift_id: 's-last', shift_date: '2026-09-08T00:00:00' }),
                shift({ shift_id: 's-after', shift_date: '2026-09-09T00:00:00' }),
            ]
        );
        const got = out[0].conflicting_shifts;
        expect(got.map(s => s.shift_id)).toEqual(['s-first', 's-last']);
        // …and what comes out is the plain date key, ready for the UI.
        expect(got.map(s => s.shift_date)).toEqual(['2026-09-07', '2026-09-08']);
    });

    it('computes the single read that covers every request', () => {
        expect(conflictLookupBounds(requests)).toEqual({
            employeeIds: ['BVL0002', 'BVL0003'],
            start: '2026-09-07',
            end: '2026-09-21',
        });
        expect(conflictLookupBounds([])).toBeNull();
    });
});

describe('date wording', () => {
    it('formats a range and a single day without shifting the date', () => {
        expect(formatLeaveRange('2026-09-07', '2026-09-09')).toMatch(/^7 Sep\w* – 9 Sep\w* 2026$/);
        expect(formatLeaveRange('2026-09-07', '2026-09-07')).toMatch(/^7 Sep\w* 2026$/);
    });

    it('lists the distinct dates a set of shifts falls on', () => {
        const text = describeConflictDates([
            shift({ shift_date: '2026-09-08' }),
            shift({ shift_date: '2026-09-07' }),
            shift({ shift_id: 's-dup', shift_date: '2026-09-07' }),
        ]);
        expect(text).toMatch(/^7 Sep\w*, 8 Sep\w*$/);
    });

    it('never says "Invalid Date" for a timestamp-shaped value', () => {
        expect(describeConflictDates([shift({ shift_date: '2026-09-07T00:00:00' })])).toMatch(/^7 Sep\w*$/);
        expect(formatLeaveRange('2026-09-07T00:00:00', '2026-09-07T00:00:00')).toMatch(/^7 Sep\w* 2026$/);
    });
});

describe('checkLeaveConflicts — output shape', () => {
    it('hands back plain YYYY-MM-DD dates whatever the column returned', async () => {
        tables.Shift = { data: [shift({ shift_date: '2026-09-07T00:00:00' })], error: null };
        const out = await checkLeaveConflicts('biz-1', 'BVL0002', '2026-09-07', '2026-09-09');
        expect(out[0].shift_date).toBe('2026-09-07');
    });
});

describe('overnight shifts that END on a leave day (ROSTER_AUDIT.md §6)', () => {
    it('checkShiftConflictWithLeave looks at every day the shift touches', async () => {
        tables.LeaveRequest = { data: [], error: null };
        await checkShiftConflictWithLeave('biz-1', 'BVL0002', '2026-09-07', '2026-09-08');
        expect(calls[0].filters).toEqual(expect.arrayContaining([
            ['lte', 'start_date', '2026-09-08'],
            ['gte', 'end_date', '2026-09-07'],
        ]));
    });

    it('attachShiftConflicts counts a 22:00–06:00 shift the night before the leave', () => {
        const out = attachShiftConflicts(
            [{ request_id: 'lr-a', employee_id: 'BVL0002', start_date: '2026-09-08', end_date: '2026-09-09' }],
            [
                shift({ shift_id: 's-overnight', shift_date: '2026-09-07', start_time: '2026-09-07T22:00:00', end_time: '2026-09-08T06:00:00' }),
                shift({ shift_id: 's-to-midnight', shift_date: '2026-09-07', start_time: '2026-09-07T16:00:00', end_time: '2026-09-08T00:00:00' }),
            ]
        );
        expect(out[0].conflicting_shifts.map(s => s.shift_id)).toEqual(['s-overnight']);
    });
});
