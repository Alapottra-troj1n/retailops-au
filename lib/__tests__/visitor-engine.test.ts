import { describe, it, expect } from 'vitest';

/**
 * Tests for the visitor log engine.
 *
 * The behaviours worth protecting here are evidentiary, not cosmetic:
 *
 *   * `visit_date` must be the BUSINESS-LOCAL day. vitest.config.ts pins
 *     TZ=UTC precisely so a server-local-time implementation fails these tests
 *     rather than passing on a developer's machine and misfiling every evening
 *     visit in production.
 *
 *   * A signature URL and the time it was given must travel together, matching
 *     visitor_log_signature_chk, so the engine can never offer the database a
 *     row it must reject.
 *
 *   * Every read and write is scoped by business_id. These routes use the
 *     service-role client, so that filter is the ONLY tenant isolation.
 */

type Result = { data?: any; error?: any; count?: number };

interface Op {
    table: string;
    op: 'select' | 'insert' | 'update' | 'delete';
    payload?: any;
    filters: string[];
    order?: string;
}

/**
 * Chainable Supabase fake, extended from the one in order-guide-engine.test.ts
 * with insert/update/delete recording, range/order, and an exact `count`.
 *
 * Every call is appended to `ops` so a test can assert on WHICH writes were
 * issued and with what payload — the same approach compliance-engine.test.ts
 * takes.
 */
function makeClient(results: Record<string, Result | Result[]>, ops: Op[] = []) {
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

            const op: Op = { table, op: 'select', filters: [] };
            ops.push(op);

            const q: any = {
                select: () => q,
                insert: (payload: any) => { op.op = 'insert'; op.payload = payload; return q; },
                update: (payload: any) => { op.op = 'update'; op.payload = payload; return q; },
                delete: () => { op.op = 'delete'; return q; },
                eq: (col: string, val: any) => { op.filters.push(`eq:${col}=${val}`); return q; },
                gte: (col: string, val: any) => { op.filters.push(`gte:${col}=${val}`); return q; },
                lte: (col: string, val: any) => { op.filters.push(`lte:${col}=${val}`); return q; },
                ilike: (col: string, val: any) => { op.filters.push(`ilike:${col}=${val}`); return q; },
                like: (col: string, val: any) => { op.filters.push(`like:${col}=${val}`); return q; },
                or: (expr: string) => { op.filters.push(`or:${expr}`); return q; },
                in: (col: string, vals: any[]) => { op.filters.push(`in:${col}=${vals.join('|')}`); return q; },
                is: () => q,
                not: (col: string, op2: string, val: any) => {
                    op.filters.push(`not:${col}:${op2}=${val}`);
                    return q;
                },
                order: (col: string, opts?: any) => {
                    op.order = `${col}:${opts?.ascending ? 'asc' : 'desc'}`;
                    return q;
                },
                range: (from: number, to: number) => { op.filters.push(`range:${from}-${to}`); return q; },
                limit: () => q,
                single: () => Promise.resolve(result),
                maybeSingle: () => Promise.resolve(result),
                then: (res: any, rej: any) => Promise.resolve(result).then(res, rej),
            };
            return q;
        },
    } as any;
}

import {
    getVisit,
    hydrateUserNames,
    listVisits,
    recordVisit,
    updateVisit,
    voidVisit,
} from '@/lib/visitor-engine';

const BUSINESS = 'biz-1';

/** A recordVisit input with only the required fields filled in. */
const input = (over: Record<string, any> = {}) => ({
    business_id: BUSINESS,
    recorded_by: 'user-1',
    visitor_name: 'Jordan Blake',
    visitor_type: 'contractor' as const,
    ...over,
});

const stored = { VisitorLog: { data: { visit_id: 'v-1' }, error: null } };

// ═══════════════════════ recording a visit ═══════════════════════

describe('recordVisit', () => {
    it('writes the row under the business_id it was given', async () => {
        const ops: Op[] = [];
        await recordVisit(input(), 'Australia/Sydney', makeClient(stored, ops));

        // The route supplies this from authUser, never from the request body.
        expect(ops.find(o => o.op === 'insert')!.payload.business_id).toBe(BUSINESS);
    });

    it('throws when the insert fails, rather than reporting success', async () => {
        const client = makeClient({
            VisitorLog: { data: null, error: { message: 'connection reset' } },
        });

        await expect(recordVisit(input(), 'Australia/Sydney', client)).rejects.toThrow(
            'Could not save the visitor record. Nothing has been recorded.'
        );
    });

    it('trims the visitor name', async () => {
        const ops: Op[] = [];
        await recordVisit(
            input({ visitor_name: '  Jordan Blake  ' }),
            'Australia/Sydney',
            makeClient(stored, ops)
        );

        expect(ops.find(o => o.op === 'insert')!.payload.visitor_name).toBe('Jordan Blake');
    });

    // ── timezone: the process runs at TZ=UTC, so a naive impl fails these ──

    it('files a late-evening Brisbane arrival under the LOCAL day, not the UTC one', async () => {
        const ops: Op[] = [];
        // 14:30Z = 00:30 the NEXT day in Brisbane (+10).
        await recordVisit(
            input({ arrived_at: '2026-08-09T14:30:00.000Z' }),
            'Australia/Brisbane',
            makeClient(stored, ops)
        );

        const { payload } = ops.find(o => o.op === 'insert')!;
        expect(payload.visit_date).toBe('2026-08-10');
        // arrived_time is business-local too, and 24-hour.
        expect(payload.arrived_time).toBe('00:30');
    });

    it('files a late-evening Perth arrival under the LOCAL day', async () => {
        const ops: Op[] = [];
        // 16:30Z = 00:30 the NEXT day in Perth (+8).
        await recordVisit(
            input({ arrived_at: '2026-08-09T16:30:00.000Z' }),
            'Australia/Perth',
            makeClient(stored, ops)
        );

        expect(ops.find(o => o.op === 'insert')!.payload.visit_date).toBe('2026-08-10');
    });

    it('handles the Sydney DST boundary', async () => {
        const ops: Op[] = [];
        // AEDT ends 2026-04-05. This instant is early on the 5th either way.
        await recordVisit(
            input({ arrived_at: '2026-04-04T16:30:00.000Z' }),
            'Australia/Sydney',
            makeClient(stored, ops)
        );

        expect(ops.find(o => o.op === 'insert')!.payload.visit_date).toBe('2026-04-05');
    });

    // ── signature ──

    it('stores the signature with the time it was given', async () => {
        const ops: Op[] = [];
        await recordVisit(
            input({
                visitor_signature_url: 'https://example.test/sig.png',
                visitor_signature_path: 'visitor/biz-1/sig.png',
            }),
            'Australia/Sydney',
            makeClient(stored, ops)
        );

        const { payload } = ops.find(o => o.op === 'insert')!;
        expect(payload.visitor_signature_url).toBe('https://example.test/sig.png');
        expect(payload.visitor_signature_path).toBe('visitor/biz-1/sig.png');
        expect(payload.visitor_signed_at).toBeTruthy();
    });

    it('leaves all three signature columns null when the visitor did not sign', async () => {
        const ops: Op[] = [];
        await recordVisit(input(), 'Australia/Sydney', makeClient(stored, ops));

        const { payload } = ops.find(o => o.op === 'insert')!;
        expect(payload.visitor_signature_url).toBeNull();
        expect(payload.visitor_signature_path).toBeNull();
        expect(payload.visitor_signed_at).toBeNull();
    });

    it('never records a signature path without a URL', async () => {
        // Half a signature record is not evidence of anything, and
        // visitor_log_signature_chk would reject it. Drop the orphan path.
        const ops: Op[] = [];
        await recordVisit(
            input({ visitor_signature_path: 'visitor/biz-1/orphan.png' }),
            'Australia/Sydney',
            makeClient(stored, ops)
        );

        const { payload } = ops.find(o => o.op === 'insert')!;
        expect(payload.visitor_signature_url).toBeNull();
        expect(payload.visitor_signature_path).toBeNull();
        expect(payload.visitor_signed_at).toBeNull();
    });
});

// ═══════════════════════ reading ═══════════════════════

describe('listVisits', () => {
    const page = { data: [{ visit_id: 'v-1' }], error: null, count: 57 };

    it('always scopes to the business', async () => {
        const ops: Op[] = [];
        await listVisits({ business_id: BUSINESS }, makeClient({ VisitorLog: page }, ops));

        expect(ops[0].filters).toContain(`eq:business_id=${BUSINESS}`);
    });

    it('hides voided rows by default', async () => {
        const ops: Op[] = [];
        await listVisits({ business_id: BUSINESS }, makeClient({ VisitorLog: page }, ops));

        expect(ops[0].filters).toContain('eq:record_status=active');
    });

    it('can include every record status', async () => {
        const ops: Op[] = [];
        await listVisits(
            { business_id: BUSINESS, record_status: 'all' },
            makeClient({ VisitorLog: page }, ops)
        );

        expect(ops[0].filters.some(f => f.startsWith('eq:record_status'))).toBe(false);
    });

    it('applies an inclusive business-local date range against visit_date', async () => {
        const ops: Op[] = [];
        await listVisits(
            { business_id: BUSINESS, date_from: '2026-08-01', date_to: '2026-08-09' },
            makeClient({ VisitorLog: page }, ops)
        );

        expect(ops[0].filters).toContain('gte:visit_date=2026-08-01');
        expect(ops[0].filters).toContain('lte:visit_date=2026-08-09');
    });

    it('falls back to arrived_at desc for a non-whitelisted sort column', async () => {
        const ops: Op[] = [];
        await listVisits(
            { business_id: BUSINESS, sortBy: 'business_id' },
            makeClient({ VisitorLog: page }, ops)
        );

        expect(ops[0].order).toBe('arrived_at:desc');
    });

    it('sanitises the search term before it reaches the or() filter', async () => {
        const ops: Op[] = [];
        await listVisits(
            { business_id: BUSINESS, search: 'a,visitor_name.neq.x' },
            makeClient({ VisitorLog: page }, ops)
        );

        const orFilter = ops[0].filters.find(f => f.startsWith('or:'))!;

        // The word "neq" surviving as literal search text is harmless. What
        // must not survive is the SYNTAX: a `.` turning it into an operator, or
        // a `,` splitting the expression into an extra condition. The filter
        // has exactly two conditions — the two this code wrote.
        expect(orFilter).not.toContain('.neq.');
        expect(orFilter.slice('or:'.length).split(',')).toHaveLength(2);
    });

    it('matches a time term against the business-local arrived_time column', async () => {
        const ops: Op[] = [];
        await listVisits(
            { business_id: BUSINESS, search: '14:30' },
            makeClient({ VisitorLog: page }, ops)
        );

        // A real .like() filter, not an .or() string — that keeps the colon out
        // of a structurally-parsed expression.
        expect(ops[0].filters).toContain('like:arrived_time=14:30%');
        expect(ops[0].filters.some(f => f.startsWith('or:'))).toBe(false);
        // Never arrived_at: that column is UTC, so a local-time term would
        // match the wrong visits for every business outside UTC.
        expect(ops[0].filters.some(f => f.includes('arrived_at'))).toBe(false);
    });

    it('expands a bare hour into a whole-hour prefix', async () => {
        const ops: Op[] = [];
        await listVisits(
            { business_id: BUSINESS, search: '9' },
            makeClient({ VisitorLog: page }, ops)
        );

        expect(ops[0].filters).toContain('like:arrived_time=09%');
    });

    it('matches a date term against visit_date', async () => {
        const ops: Op[] = [];
        await listVisits(
            { business_id: BUSINESS, search: '2026-08-09' },
            makeClient({ VisitorLog: page }, ops)
        );

        expect(ops[0].filters).toContain('eq:visit_date=2026-08-09');
        expect(ops[0].filters.some(f => f.startsWith('or:'))).toBe(false);
    });

    it('still searches name and company for an ordinary term', async () => {
        const ops: Op[] = [];
        await listVisits(
            { business_id: BUSINESS, search: 'Acme' },
            makeClient({ VisitorLog: page }, ops)
        );

        const orFilter = ops[0].filters.find(f => f.startsWith('or:'))!;
        expect(orFilter).toContain('visitor_name.ilike.%Acme%');
        expect(orFilter).toContain('visitor_company.ilike.%Acme%');
        expect(orFilter).not.toContain('arrived_time');
        expect(orFilter).not.toContain('visit_date');
    });

    it('takes total from the exact count, not the page length', async () => {
        const result = await listVisits({ business_id: BUSINESS }, makeClient({ VisitorLog: page }));

        expect(result.visits).toHaveLength(1);
        expect(result.total).toBe(57);
    });

    it('pages with a zero-based inclusive range', async () => {
        const ops: Op[] = [];
        await listVisits(
            { business_id: BUSINESS, page: 3, limit: 20 },
            makeClient({ VisitorLog: page }, ops)
        );

        expect(ops[0].filters).toContain('range:40-59');
    });

    it('clamps an absurd page size', async () => {
        const ops: Op[] = [];
        await listVisits(
            { business_id: BUSINESS, limit: 5000 },
            makeClient({ VisitorLog: page }, ops)
        );

        expect(ops[0].filters).toContain('range:0-99');
    });
});

describe('getVisit', () => {
    it('scopes the lookup to the business so a cross-tenant id reads as missing', async () => {
        const ops: Op[] = [];
        const client = makeClient({ VisitorLog: { data: null, error: null } }, ops);

        const result = await getVisit('v-1', BUSINESS, client);

        expect(result).toBeNull();
        expect(ops[0].filters).toContain(`eq:business_id=${BUSINESS}`);
    });
});

// ═══════════════════════ correcting and voiding ═══════════════════════

describe('updateVisit', () => {
    it('recomputes visit_date AND arrived_time when arrived_at moves', async () => {
        const ops: Op[] = [];
        await updateVisit(
            'v-1',
            BUSINESS,
            { arrived_at: '2026-08-09T14:30:00.000Z' },
            'Australia/Brisbane',
            makeClient(stored, ops)
        );

        // Both are derived from arrived_at; leaving either behind would let the
        // register disagree with itself.
        expect(ops[0].payload.visit_date).toBe('2026-08-10');
        expect(ops[0].payload.arrived_time).toBe('00:30');
    });

    it('never writes a signature, status or tenant column, even if one is passed', async () => {
        const ops: Op[] = [];
        await updateVisit(
            'v-1',
            BUSINESS,
            {
                visitor_name: 'Corrected Name',
                // Deliberately smuggled in past the type.
                visitor_signature_url: 'https://example.test/other.png',
                visitor_signed_at: '2026-01-01T00:00:00.000Z',
                record_status: 'voided',
                business_id: 'someone-else',
            } as any,
            'Australia/Sydney',
            makeClient(stored, ops)
        );

        const keys = Object.keys(ops[0].payload);
        expect(keys.some(k => k.startsWith('visitor_signature'))).toBe(false);
        expect(keys).not.toContain('visitor_signed_at');
        expect(keys).not.toContain('record_status');
        expect(keys).not.toContain('business_id');
        expect(ops[0].payload.visitor_name).toBe('Corrected Name');
    });

    it('returns null when the row belongs to another business', async () => {
        const client = makeClient({ VisitorLog: { data: null, error: null } });
        expect(await updateVisit('v-1', BUSINESS, { notes: 'x' }, 'Australia/Sydney', client)).toBeNull();
    });
});

describe('hydrateUserNames', () => {
    /**
     * Regression guard. recorded_by holds a Supabase auth uid, and an employee
     * who signs a visitor in has NO "User" row — they exist only in "Employee"
     * (lib/auth.ts:174-186). Looking in "User" alone left every
     * employee-recorded visit showing a dash, and the matching FK on the column
     * rejected the insert outright.
     */
    const visits = [
        { recorded_by: 'emp-uid', voided_by: null },
        { recorded_by: 'mgr-uid', voided_by: null },
    ] as any[];

    it('resolves a name that only exists in Employee, as role employee', async () => {
        const client = makeClient({
            User: { data: [], error: null },
            Employee: { data: [{ user_id: 'emp-uid', first_name: 'Sam', last_name: 'Doe' }], error: null },
        });

        const names = await hydrateUserNames(visits, BUSINESS, client);

        // Mirrors getAuthUser(): no "User" row means the effective role is employee.
        expect(names['emp-uid']).toEqual({ name: 'Sam Doe', role: 'employee' });
    });

    it('resolves names and roles from both tables in one pass', async () => {
        const client = makeClient({
            User: { data: [{ user_id: 'mgr-uid', first_name: 'Alex', last_name: 'Ng', role: 'manager' }], error: null },
            Employee: { data: [{ user_id: 'emp-uid', first_name: 'Sam', last_name: 'Doe' }], error: null },
        });

        const names = await hydrateUserNames(visits, BUSINESS, client);

        expect(names).toEqual({
            'emp-uid': { name: 'Sam Doe', role: 'employee' },
            'mgr-uid': { name: 'Alex Ng', role: 'manager' },
        });
    });

    it('lets the User row win for an account present in both tables', async () => {
        const client = makeClient({
            User: { data: [{ user_id: 'dual-uid', first_name: 'Pat', last_name: 'Lee', role: 'manager' }], error: null },
            Employee: { data: [{ user_id: 'dual-uid', first_name: 'Pat', last_name: 'Lee' }], error: null },
        });

        const names = await hydrateUserNames(
            [{ recorded_by: 'dual-uid', voided_by: null }] as any[],
            BUSINESS,
            client
        );

        expect(names['dual-uid'].role).toBe('manager');
    });

    it('scopes both lookups to the business', async () => {
        const ops: Op[] = [];
        await hydrateUserNames(visits, BUSINESS, makeClient({
            User: { data: [], error: null },
            Employee: { data: [], error: null },
        }, ops));

        expect(ops).toHaveLength(2);
        for (const op of ops) {
            expect(op.filters).toContain(`eq:business_id=${BUSINESS}`);
        }
    });

    it('degrades to an empty map instead of throwing when a lookup fails', async () => {
        const client = makeClient({
            User: { data: null, error: { message: 'boom' } },
            Employee: { data: null, error: { message: 'boom' } },
        });

        await expect(hydrateUserNames(visits, BUSINESS, client)).resolves.toEqual({});
    });

    it('issues no query when there is nobody to resolve', async () => {
        const ops: Op[] = [];
        const names = await hydrateUserNames(
            [{ recorded_by: null, voided_by: null }] as any[],
            BUSINESS,
            makeClient({}, ops)
        );

        expect(names).toEqual({});
        expect(ops).toHaveLength(0);
    });
});

describe('voidVisit', () => {
    it('soft-voids with a reason and never issues a delete', async () => {
        const ops: Op[] = [];
        const client = makeClient(stored, ops);

        await voidVisit('v-1', BUSINESS, 'user-1', '  duplicate entry  ', client);

        expect(ops[0].op).toBe('update');
        expect(ops.some(o => o.op === 'delete')).toBe(false);
        expect(ops[0].payload.record_status).toBe('voided');
        expect(ops[0].payload.void_reason).toBe('duplicate entry');
        expect(ops[0].payload.voided_by).toBe('user-1');
        expect(ops[0].payload.voided_at).toBeTruthy();
    });

    it('scopes the void to the business and returns null on a miss', async () => {
        const ops: Op[] = [];
        const client = makeClient({ VisitorLog: { data: null, error: null } }, ops);

        const result = await voidVisit('v-1', BUSINESS, 'user-1', 'reason', client);

        expect(result).toBeNull();
        expect(ops[0].filters).toContain(`eq:business_id=${BUSINESS}`);
    });
});
