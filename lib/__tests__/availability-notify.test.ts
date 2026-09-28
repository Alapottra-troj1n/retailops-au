import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Marking a day unavailable used to be silent: the roster was built on top
 * of it without anyone being told. POST /api/availability now notifies the
 * owners and managers — on the transition into "unavailable" only.
 */

type Result = { data?: unknown; error?: { message: string } | null };
let tables: Record<string, Result> = {};
let tablesByOp: Record<string, Partial<Record<string, Result>>> = {};
let authUser: any;
let notifications: any[] = [];

function makeQuery(table: string, result: Result) {
    let op = 'select';
    const resultFor = () => tablesByOp[table]?.[op] ?? result;
    const q: Record<string, unknown> = {
        select: () => q,
        insert: () => { op = 'insert'; return q; },
        update: () => { op = 'update'; return q; },
        eq: () => q,
        in: () => q,
        gte: () => q,
        lte: () => q,
        single: () => Promise.resolve(resultFor()),
        maybeSingle: () => Promise.resolve(resultFor()),
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(resultFor()).then(res, rej),
    };
    return q;
}
const fromTable = (t: string) => makeQuery(t, tables[t] ?? { data: null, error: null });

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: fromTable }) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: fromTable }) }));
vi.mock('@/lib/auth', () => ({ getAuthUser: async () => authUser, requireRole: async () => authUser, getBusinessTimezone: async () => 'Australia/Sydney' }));
vi.mock('@/lib/notifications', () => ({
    createNotification: async (params: any) => { notifications.push(params); return { success: true }; },
}));

import { POST as UPSERT_AVAILABILITY } from '@/app/api/availability/route';
import { getNotificationRoute } from '@/lib/notification-routes';

const EMPLOYEE = { user_id: 'u-emp', role: 'employee', business_id: 'biz-1', employee_id: 'FRE0001' };

async function call(body: unknown) {
    const req = { json: async () => body, url: 'http://localhost/api', headers: new Headers() } as unknown as NextRequest;
    const res = await UPSERT_AVAILABILITY(req);
    return { status: res.status, body: (await res.json()) as any };
}

beforeEach(() => {
    // The fixtures are September 2026 dates; staff may not edit past days,
    // so the clock is pinned before them.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-01T00:00:00Z'));
    tables = {};
    tablesByOp = {};
    notifications = [];
    authUser = EMPLOYEE;
    tables.User = { data: [{ user_id: 'u-owner' }, { user_id: 'u-mgr' }], error: null };
    tables.Employee = { data: { first_name: 'Mia', last_name: 'Nguyen' }, error: null };
    tablesByOp.employee_availability = {
        insert: { data: { availability_id: 'av-1', is_available: false }, error: null },
        update: { data: { availability_id: 'av-1', is_available: false }, error: null },
    };
});

afterEach(() => { vi.useRealTimers(); });

describe('POST /api/availability — owners and managers hear about a new unavailability', () => {
    it('notifies owners and managers when a day is first marked unavailable', async () => {
        tables.employee_availability = { data: null, error: null }; // no prior record

        const res = await call({ employee_id: 'FRE0001', date: '2026-09-07', is_available: false, reason: 'Uni exam' });

        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ count: 1 });
        expect(notifications).toHaveLength(1);
        expect(notifications[0]).toMatchObject({
            type: 'AVAILABILITY_UNAVAILABLE',
            user_ids: ['u-owner', 'u-mgr'],
            actor_id: 'u-emp',
            business_id: 'biz-1',
        });
        // "Mon, 7 Sept" in en-AU; the comma is locale punctuation, not part of the contract.
        expect(notifications[0].title).toMatch(/^Mia Nguyen is unavailable on Mon,? 7 Sept?/);
        expect(notifications[0].message).toMatch(/Uni exam/);
    });

    it('notifies when an available day is switched to unavailable', async () => {
        tables.employee_availability = { data: [{ availability_id: 'av-1', date: '2026-09-07', is_available: true }], error: null };

        await call({ employee_id: 'FRE0001', date: '2026-09-07', is_available: false });

        expect(notifications).toHaveLength(1);
    });

    it('stays silent when the day was already unavailable', async () => {
        tables.employee_availability = { data: [{ availability_id: 'av-1', date: '2026-09-07', is_available: false }], error: null };

        const res = await call({ employee_id: 'FRE0001', date: '2026-09-07', is_available: false, reason: 'edited' });

        expect(res.status).toBe(200);
        expect(notifications).toHaveLength(0);
    });

    it('stays silent when a day is set back to available', async () => {
        tables.employee_availability = { data: [{ availability_id: 'av-1', date: '2026-09-07', is_available: false }], error: null };

        const res = await call({ employee_id: 'FRE0001', date: '2026-09-07', is_available: true });

        expect(res.status).toBe(200);
        expect(notifications).toHaveLength(0);
    });

    it('sends ONE notification for a multi-day save, naming the days', async () => {
        // "Every Wednesday for 4 weeks" is one decision, not four pings.
        tables.employee_availability = { data: [], error: null };

        const res = await call({
            employee_id: 'FRE0001',
            dates: ['2026-09-09', '2026-09-16', '2026-09-23', '2026-09-30'],
            is_available: false,
            reason: 'Uni',
        });

        expect(res.status).toBe(200);
        expect(res.body.data.count).toBe(4);
        expect(notifications).toHaveLength(1);
        expect(notifications[0].title).toBe('Mia Nguyen is unavailable on 4 days');
        expect(notifications[0].message).toMatch(/4 days \(/);
        expect(notifications[0].message).toMatch(/Uni/);
    });

    it('refuses malformed dates, too many dates, and an end time before the start', async () => {
        const bad = await call({ employee_id: 'FRE0001', date: '07/09/2026', is_available: false });
        expect(bad.status).toBe(400);

        const day = (offset: number) => new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10);
        const many = await call({
            employee_id: 'FRE0001',
            dates: Array.from({ length: 121 }, (_, i) => day(i)),
            is_available: false,
        });
        expect(many.status).toBe(400);
        expect(many.body.error).toMatch(/at most 120/);

        const times = await call({ employee_id: 'FRE0001', date: '2026-09-07', is_available: true, available_from: '17:00', available_to: '09:00' });
        expect(times.status).toBe(400);
        expect(times.body.error).toMatch(/End time/);
    });

    it('leaves the person who made the change out of the recipients', async () => {
        authUser = { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1', employee_id: 'FRE0002' };
        tables.employee_availability = { data: null, error: null };

        await call({ employee_id: 'FRE0002', date: '2026-09-07', is_available: false });

        expect(notifications[0].user_ids).toEqual(['u-owner']);
    });
});

describe('AVAILABILITY_UNAVAILABLE routes to the roster', () => {
    it('sends owners and managers to their roster, nobody else anywhere', () => {
        expect(getNotificationRoute('AVAILABILITY_UNAVAILABLE', 'av-1', 'owner')).toBe('/owner/roster');
        expect(getNotificationRoute('AVAILABILITY_UNAVAILABLE', 'av-1', 'manager')).toBe('/manager/roster');
        expect(getNotificationRoute('AVAILABILITY_UNAVAILABLE', 'av-1', 'employee')).toBeNull();
    });
});
