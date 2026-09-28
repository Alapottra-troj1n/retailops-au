import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * The timesheet cron, GET /api/cron/generate-timesheets, now an hourly tick
 * that asks each business "is your run due?" and generates everything since
 * the last one when it is.
 *
 * It ran every night from 17 July to 25 September, logged "succeeded" every
 * time, and wrote nothing — first because its own Business read went through
 * the cookie client, then because the engine built ITS own cookie client. So
 * the first thing pinned here is that the admin client is the one that
 * reaches the engine and the cookie client is never built. The rest pins the
 * schedule: due only past the owner's hour on a run day, a catch-up window
 * from the marker, the marker advanced only after a write.
 */

type Result = { data?: unknown; error?: { message: string } | null };

const state = vi.hoisted(() => ({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    admin: null as any,
    tables: {} as Record<string, Result>,
    upserts: [] as unknown[],
    upsertError: null as { message: string } | null,
    updates: [] as Array<{ table: string; payload: unknown }>,
    generate: vi.fn(),
}));

function makeQuery(table: string) {
    let upserted: unknown = null;
    const result = () => upserted !== null
        ? { data: state.upsertError ? null : upserted, error: state.upsertError }
        : state.tables[table] ?? { data: [], error: null };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
        select: () => q,
        eq: () => q,
        gte: () => q,
        lte: () => q,
        in: () => q,
        not: () => q,
        is: () => q,
        order: () => q,
        maybeSingle: () => Promise.resolve(result()),
        // The approved lock paginates with range(); nothing is approved here.
        range: () => Promise.resolve({ data: [], error: null }),
        // New rows are inserted with conflict-ignore and read back via select().
        upsert: (rows: unknown) => { state.upserts.push(rows); upserted = rows; return q; },
        update: (payload: unknown) => { state.updates.push({ table, payload }); return q; },
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) =>
            Promise.resolve(result()).then(res, rej),
    };
    return q;
}

vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => state.admin,
}));

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => {
        throw new Error('the cron has no session — the cookie client must never be built');
    },
}));

vi.mock('@/lib/timesheet-engine', () => ({
    generateTimesheets: (...args: unknown[]) => state.generate(...args),
}));

import { GET } from '@/app/api/cron/generate-timesheets/route';

const SECRET = 'test-cron-secret';

/** 03:00 Thursday 25 Sep 2026 in Sydney (AEST, UTC+10 — DST starts 4 Oct). */
const SYDNEY_0300 = new Date('2026-09-24T17:00:00Z');
/** 01:00 the same morning — before a 02:00 run hour. */
const SYDNEY_0100 = new Date('2026-09-24T15:00:00Z');

function cronRequest(secret = SECRET) {
    return new NextRequest('http://localhost/api/cron/generate-timesheets', {
        headers: { Authorization: `Bearer ${secret}` },
    });
}

const business = (over: Record<string, unknown> = {}) => ({
    business_id: 'biz-1',
    business_name: 'Fresh Drink',
    timezone: 'Australia/Sydney',
    timesheet_auto_generate: true,
    timesheet_generation_frequency: 'daily',
    timesheet_generation_day: 1,
    timesheet_generation_hour: 2,
    timesheet_generation_minute: 0,
    timesheet_generation_anchor: null,
    timesheet_generated_through: null,
    ...over,
});

async function tick(at: Date) {
    vi.setSystemTime(at);
    const res = await GET(cronRequest());
    const body = await res.json();
    return { res, data: body.data ?? body };
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    process.env.CRON_SECRET = SECRET;
    state.admin = { from: (t: string) => makeQuery(t) };
    state.upserts = [];
    state.upsertError = null;
    state.updates = [];
    state.tables = { Business: { data: [business()], error: null } };
    state.generate.mockReset();
    state.generate.mockResolvedValue([{ employee_id: 'EMP001', date: '2026-09-24', status: 'pending' }]);
});

afterEach(() => {
    vi.useRealTimers();
});

describe('cron/generate-timesheets — reads as the scheduler, not as nobody', () => {
    it('hands its admin client to the engine', async () => {
        const { res } = await tick(SYDNEY_0300);
        expect(res.status).toBe(200);

        expect(state.generate).toHaveBeenCalledTimes(1);
        const [businessId, start, end, target, client] = state.generate.mock.calls[0];
        expect(businessId).toBe('biz-1');
        expect(start).toBe('2026-09-24');
        expect(end).toBe('2026-09-24');
        expect(target).toBeUndefined();
        // The same object, not merely a client: identity is the guarantee.
        expect(client).toBe(state.admin);
    });

    it('writes what the engine produced, then records how far it got', async () => {
        const { data } = await tick(SYDNEY_0300);

        expect(state.upserts).toHaveLength(1);
        expect(state.updates).toEqual([{ table: 'Business', payload: { timesheet_generated_through: '2026-09-24' } }]);
        expect(data.totalGenerated).toBe(1);
        expect(data.due).toBe(1);
        expect(data.businesses[0]).toMatchObject({ ran: true, generated: 1, generated_through: '2026-09-24' });
    });

    it('still refuses a caller without the secret', async () => {
        vi.setSystemTime(SYDNEY_0300);
        const res = await GET(cronRequest('wrong'));
        expect(res.status).toBe(401);
        expect(state.generate).not.toHaveBeenCalled();
    });
});

describe('cron/generate-timesheets — each business runs on its own schedule', () => {
    it('before the run hour, nothing happens', async () => {
        state.tables.Business = { data: [business({ timesheet_generated_through: '2026-09-23' })], error: null };
        const { data } = await tick(SYDNEY_0100);
        expect(state.generate).not.toHaveBeenCalled();
        expect(data.due).toBe(0);
    });

    it('once yesterday is covered, later ticks the same day do nothing', async () => {
        state.tables.Business = { data: [business({ timesheet_generated_through: '2026-09-24' })], error: null };
        const { data } = await tick(SYDNEY_0300);
        expect(state.generate).not.toHaveBeenCalled();
        expect(data.due).toBe(0);
        expect(state.updates).toHaveLength(0);
    });

    it('switched off: never runs', async () => {
        state.tables.Business = { data: [business({ timesheet_auto_generate: false })], error: null };
        await tick(SYDNEY_0300);
        expect(state.generate).not.toHaveBeenCalled();
    });

    it('weekly on Monday: a Thursday tick is not a run', async () => {
        state.tables.Business = {
            data: [business({ timesheet_generation_frequency: 'weekly', timesheet_generation_day: 1, timesheet_generated_through: '2026-09-20' })],
            error: null,
        };
        await tick(SYDNEY_0300);
        expect(state.generate).not.toHaveBeenCalled();
    });

    it('catches up every day since the marker in one run', async () => {
        state.tables.Business = { data: [business({ timesheet_generated_through: '2026-09-20' })], error: null };
        await tick(SYDNEY_0300);
        const [, start, end] = state.generate.mock.calls[0];
        expect(start).toBe('2026-09-21');
        expect(end).toBe('2026-09-24');
        expect(state.updates[0].payload).toEqual({ timesheet_generated_through: '2026-09-24' });
    });

    it('a failed write leaves the marker alone so the next tick retries', async () => {
        state.upsertError = { message: 'disk full' };
        const { data } = await tick(SYDNEY_0300);
        expect(state.updates).toHaveLength(0);
        expect(data.businesses[0].error).toMatch(/Write failed: disk full/);
    });

    it('one business failing does not stop the next', async () => {
        state.tables.Business = {
            data: [business({ business_id: 'biz-bad' }), business({ business_id: 'biz-ok' })],
            error: null,
        };
        state.generate
            .mockRejectedValueOnce(new Error('Timesheet generation failed reading employees'))
            .mockResolvedValueOnce([{ employee_id: 'EMP002', date: '2026-09-24', status: 'pending' }]);
        const { data } = await tick(SYDNEY_0300);
        expect(data.businesses.map((b: { business_id: string }) => b.business_id)).toEqual(['biz-bad', 'biz-ok']);
        expect(data.businesses[0].error).toMatch(/failed reading/);
        expect(data.businesses[1].generated).toBe(1);
        expect(data.totalGenerated).toBe(1);
    });
});
