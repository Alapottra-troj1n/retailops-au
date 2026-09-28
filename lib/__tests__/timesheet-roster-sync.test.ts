import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * ROSTER_AUDIT 5.3 / 5.4 — timesheets follow the CURRENT roster, and payroll
 * records never move.
 *
 *  - planStaleRefresh: an unlocked row whose roster changed gets ONLY its
 *    rostered_* snapshot refreshed; a pending system "Absent" row whose shift
 *    is gone is removed; approved, rejected and paid rows are never touched.
 *  - Every write is guarded at write time, so a row approved mid-run survives.
 *  - Bulk match-roster pays from the current published shifts (paged), not
 *    from the snapshot on the row.
 *  - Manual Generate refuses today and future dates (business date).
 */

type Op = { table: string; op: string; payload?: unknown; opts?: unknown; filters: Array<[string, unknown]> };

const state = vi.hoisted(() => ({
    tables: {} as Record<string, { data?: unknown; error?: { message: string } | null; paged?: boolean }>,
    ops: [] as Op[],
    generate: vi.fn(),
    audit: vi.fn(),
    tz: 'Australia/Sydney',
}));

function makeQuery(table: string) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: unknown;
    let opts: unknown;
    const result = () => state.tables[`${table}:${op}`] ?? state.tables[table] ?? { data: [], error: null };
    const record = () => state.ops.push({ table, op, payload, opts, filters });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
        select: () => q,
        update: (p: unknown) => { op = 'update'; payload = p; return q; },
        upsert: (p: unknown, o?: unknown) => { op = 'upsert'; payload = p; opts = o; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        neq: (c: string, v: unknown) => { filters.push([`neq:${c}`, v]); return q; },
        not: (c: string, o: string, v: unknown) => { filters.push([`not:${c}:${o}`, v]); return q; },
        is: (c: string, v: unknown) => { filters.push([`is:${c}`, v]); return q; },
        in: (c: string, v: unknown) => { filters.push([`in:${c}`, v]); return q; },
        gte: (c: string, v: unknown) => { filters.push([`gte:${c}`, v]); return q; },
        lte: (c: string, v: unknown) => { filters.push([`lte:${c}`, v]); return q; },
        order: () => q,
        range: (from: number, to: number) => {
            record();
            const r = result();
            // Honour a status `in` filter (the approved/rejected lock read).
            const statusIn = filters.find(([c]) => c === 'in:status')?.[1] as string[] | undefined;
            if (statusIn && Array.isArray(r.data)) {
                return Promise.resolve({ ...r, data: (r.data as Array<{ status?: string }>).filter(x => statusIn.includes(String(x.status))) });
            }
            if (r.paged && Array.isArray(r.data)) return Promise.resolve({ data: r.data.slice(from, to + 1), error: null });
            return Promise.resolve(r);
        },
        single: () => { record(); return Promise.resolve(result()); },
        maybeSingle: () => { record(); return Promise.resolve(result()); },
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => { record(); return Promise.resolve(result()).then(res, rej); },
    };
    return q;
}

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({ from: (t: string) => makeQuery(t) }),
}));
vi.mock('@/lib/permissions', () => ({
    requirePermission: async () => ({ user_id: 'u1', role: 'owner', business_id: 'biz-1', first_name: 'O', last_name: 'W' }),
}));
vi.mock('@/lib/auth', () => ({
    requireRole: async () => null,
    getBusinessTimezone: async () => state.tz,
}));
vi.mock('@/lib/audit', () => ({ logAudit: async (...a: unknown[]) => { state.audit(...a); } }));
vi.mock('@/lib/timesheet-reprice', () => ({
    repriceTimesheet: async (_s: unknown, _c: unknown, updates: Record<string, unknown>) =>
        ({ values: { gross_pay: Number(updates.actual_hours) * 30 } }),
}));
vi.mock('@/lib/timesheet-engine', async (orig) => ({
    ...(await orig<typeof import('@/lib/timesheet-engine')>()),
    generateTimesheets: (...args: unknown[]) => state.generate(...args),
}));

import { planStaleRefresh, isSystemAbsentRow, type ExistingTimesheet } from '@/lib/timesheet-autorun';
import { summariseRosteredShifts } from '@/lib/timesheet-engine';
import { POST as MATCH } from '@/app/api/timesheets/bulk/match-roster/route';
import { POST as GENERATE } from '@/app/api/timesheets/generate/route';
import type { TimeSheetInsert } from '@/types/database';

const row = (over: Partial<ExistingTimesheet> = {}): ExistingTimesheet => ({
    timesheet_id: 'TS1',
    employee_id: 'EMP001',
    date: '2026-08-06',
    status: 'pending',
    paid_in_payroll_id: null,
    rostered_start: '07:00:00',
    rostered_end: '15:00:00',
    rostered_hours: 8,
    actual_hours: 8,
    flags: '',
    notes: 'System: Auto-generated from Roster',
    ...over,
});

const fresh = (over: Partial<TimeSheetInsert> = {}) => ({
    business_id: 'biz-1',
    employee_id: 'EMP001',
    date: '2026-08-06',
    rostered_start: '07:00:00',
    rostered_end: '15:00:00',
    rostered_hours: 8,
    status: 'pending',
    ...over,
}) as TimeSheetInsert;

const ABSENT = { flags: 'Absent', notes: 'System: Scheduled shift but no attendance logs found.', actual_hours: 0, gross_pay: 0 };
const NOT_LOCKED = '("approved","rejected")';

beforeEach(() => {
    state.tables = {};
    state.ops = [];
    state.generate.mockReset();
    state.audit.mockReset();
    state.tz = 'Australia/Sydney';
});

describe('planStaleRefresh — which old rows follow a roster change', () => {
    it('leaves a row alone when its roster did not change (manager edits survive)', () => {
        expect(planStaleRefresh([row({ actual_hours: 7.5 })], [fresh()])).toEqual({ refreshes: [], deletes: [] });
    });

    it('refreshes ONLY the rostered snapshot of an unapproved row whose shift was shortened', () => {
        const next = fresh({ rostered_end: '12:00:00', rostered_hours: 5, actual_hours: 5, gross_pay: 150, status: 'approved' });
        expect(planStaleRefresh([row()], [next]).refreshes).toEqual([{
            timesheet_id: 'TS1',
            before: { rostered_start: '07:00:00', rostered_end: '15:00:00', rostered_hours: 8 },
            after: { rostered_start: '07:00:00', rostered_end: '12:00:00', rostered_hours: 5 },
        }]);
    });

    it('never touches an APPROVED row, however stale', () => {
        const next = fresh({ rostered_end: '12:00:00', rostered_hours: 5 });
        expect(planStaleRefresh([row({ status: 'approved' })], [next])).toEqual({ refreshes: [], deletes: [] });
    });

    it('never touches a REJECTED row — rejection is a lock like approval', () => {
        const next = fresh({ rostered_start: '09:00:00', rostered_end: '17:00:00' });
        expect(planStaleRefresh([row({ status: 'rejected' })], [next])).toEqual({ refreshes: [], deletes: [] });
        expect(planStaleRefresh([row({ ...ABSENT, status: 'rejected' })], [])).toEqual({ refreshes: [], deletes: [] });
    });

    it('never rewrites or removes a PAID row, even if its status says pending', () => {
        const paid = row({ paid_in_payroll_id: 'PAY1', ...ABSENT });
        expect(planStaleRefresh([paid], [fresh({ rostered_hours: 4 })])).toEqual({ refreshes: [], deletes: [] });
        expect(planStaleRefresh([paid], [])).toEqual({ refreshes: [], deletes: [] });
    });

    it('removes a pending system Absent row whose shift no longer exists', () => {
        expect(planStaleRefresh([row(ABSENT)], []).deletes).toEqual(['TS1']);
    });

    it('does not remove an approved Absent row, or one carrying pay or a clock-in', () => {
        expect(planStaleRefresh([row({ ...ABSENT, status: 'approved' })], []).deletes).toEqual([]);
        expect(planStaleRefresh([row({ ...ABSENT, gross_pay: 12 })], []).deletes).toEqual([]);
        expect(planStaleRefresh([row({ ...ABSENT, actual_start: '07:00:00' })], []).deletes).toEqual([]);
    });

    it('does not remove a row with worked hours or a manager-written note', () => {
        expect(planStaleRefresh([row()], []).deletes).toEqual([]);
        expect(planStaleRefresh([row({ ...ABSENT, notes: 'Called in sick' })], []).deletes).toEqual([]);
        expect(isSystemAbsentRow({ ...ABSENT, actual_hours: 2 })).toBe(false);
    });
});

describe('summariseRosteredShifts', () => {
    it('sums a split day and keeps the outer edges', () => {
        expect(summariseRosteredShifts([
            { start_time: '2026-08-06T17:00:00', end_time: '2026-08-06T21:00:00' },
            { start_time: '2026-08-06T07:00:00', end_time: '2026-08-06T11:00:00' },
        ], 'Australia/Sydney')).toEqual({ rostered_start: '07:00:00', rostered_end: '21:00:00', rostered_hours: 8 });
    });

    it('reads an overnight shift by its real end', () => {
        expect(summariseRosteredShifts([
            { start_time: '2026-08-06T22:00:00', end_time: '2026-08-07T06:00:00' },
        ], 'Australia/Sydney')).toEqual({ rostered_start: '22:00:00', rostered_end: '06:00:00', rostered_hours: 8 });
    });

    it('is null with no shifts', () => {
        expect(summariseRosteredShifts([], 'Australia/Sydney')).toBeNull();
    });
});

describe('bulk match-roster pays from the current roster (5.3)', () => {
    const req = (body: unknown) => ({ json: async () => body }) as unknown as NextRequest;
    const TS = {
        timesheet_id: 'TS1', business_id: 'biz-1', employee_id: 'EMP001', date: '2026-08-06', status: 'pending',
        actual_start: '07:20:00', actual_end: '15:00:00', actual_hours: 7.67, break_hours: 0,
        // The stale snapshot: an 8-hour shift since cut to 07:00–12:00.
        rostered_start: '07:00:00', rostered_end: '15:00:00', rostered_hours: 8,
        gross_pay: 230, notes: null, paid_in_payroll_id: null,
    };
    const SHORT = { employee_id: 'EMP001', shift_date: '2026-08-06T00:00:00', start_time: '2026-08-06T07:00:00', end_time: '2026-08-06T12:00:00' };

    it('uses the shortened shift, not the 8-hour snapshot, with a guarded write', async () => {
        state.tables['TimeSheet:select'] = { data: [TS], error: null };
        state.tables['TimeSheet:update'] = { data: [{ timesheet_id: 'TS1' }], error: null };
        state.tables['Shift:select'] = { data: [SHORT], error: null };
        const res = await MATCH(req({ timesheet_ids: ['TS1'] }));
        const body = await res.json();
        expect(body.data.updated).toBe(1);

        const update = state.ops.find(o => o.table === 'TimeSheet' && o.op === 'update');
        expect(update?.payload).toMatchObject({
            actual_start: '07:00:00', actual_end: '12:00:00', actual_hours: 5,
            rostered_end: '12:00:00', rostered_hours: 5, gross_pay: 150,
        });
        expect(update?.filters).toContainEqual(['not:status:in', NOT_LOCKED]);
        expect(update?.filters).toContainEqual(['is:paid_in_payroll_id', null]);
        // Published shifts only.
        const shiftRead = state.ops.find(o => o.table === 'Shift');
        expect(shiftRead?.filters).toContainEqual(['shift_status', 'published']);
    });

    it('reports a row approved mid-run (guarded update matched nothing) as skipped', async () => {
        state.tables['TimeSheet:select'] = { data: [TS], error: null };
        state.tables['TimeSheet:update'] = { data: [], error: null };
        state.tables['Shift:select'] = { data: [SHORT], error: null };
        const body = await (await MATCH(req({ timesheet_ids: ['TS1'] }))).json();
        expect(body.data.updated).toBe(0);
        expect(body.data.skipped[0].reason).toMatch(/while this was running/);
        expect(state.audit).not.toHaveBeenCalled();
    });

    it('pages the roster past the 1000-row cap', async () => {
        // 1200 published shifts; the one that matters is past the first page.
        const filler = Array.from({ length: 1199 }, (_, i) => ({
            employee_id: `EMPX${i}`, shift_date: '2026-08-06T00:00:00', start_time: '2026-08-06T07:00:00', end_time: '2026-08-06T15:00:00',
        }));
        state.tables['TimeSheet:select'] = { data: [TS], error: null };
        state.tables['TimeSheet:update'] = { data: [{ timesheet_id: 'TS1' }], error: null };
        state.tables['Shift:select'] = { data: [...filler, SHORT], error: null, paged: true };
        const body = await (await MATCH(req({ timesheet_ids: ['TS1'] }))).json();
        expect(body.data.updated).toBe(1);
        expect(state.ops.filter(o => o.table === 'Shift').length).toBe(2);
        const update = state.ops.find(o => o.table === 'TimeSheet' && o.op === 'update');
        expect(update?.payload).toMatchObject({ actual_hours: 5, rostered_end: '12:00:00' });
    });

    it('refuses to pay a shift that has since been deleted', async () => {
        state.tables['TimeSheet:select'] = { data: [TS], error: null };
        state.tables['Shift:select'] = { data: [], error: null };
        const body = await (await MATCH(req({ timesheet_ids: ['TS1'] }))).json();
        expect(body.data.updated).toBe(0);
        expect(body.data.skipped[0].reason).toMatch(/removed/);
        expect(state.ops.some(o => o.op === 'update')).toBe(false);
    });

    it('never touches an approved, paid or rejected row', async () => {
        state.tables['TimeSheet:select'] = {
            data: [
                { ...TS, status: 'approved' },
                { ...TS, timesheet_id: 'TS2', paid_in_payroll_id: 'P1' },
                { ...TS, timesheet_id: 'TS3', status: 'rejected' },
            ],
            error: null,
        };
        const body = await (await MATCH(req({ timesheet_ids: ['TS1', 'TS2', 'TS3'] }))).json();
        expect(body.data.updated).toBe(0);
        expect(body.data.skipped.map((s: { reason: string }) => s.reason))
            .toEqual(['Approved and locked', 'Approved and locked', 'Rejected and locked']);
        expect(state.ops.some(o => o.table === 'Shift')).toBe(false);
        expect(state.ops.some(o => o.op === 'update')).toBe(false);
    });

    it('fails closed when the roster cannot be read', async () => {
        state.tables['TimeSheet:select'] = { data: [TS], error: null };
        state.tables['Shift:select'] = { data: null, error: { message: 'boom' } };
        const res = await MATCH(req({ timesheet_ids: ['TS1'] }));
        expect(res.status).toBe(500);
        expect(state.ops.some(o => o.op === 'update')).toBe(false);
    });
});

describe('manual Generate (5.3 / 5.4)', () => {
    const req = (body: unknown) => ({ json: async () => body }) as unknown as NextRequest;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        // 08:00 Sydney on 28 Sep 2026 is still 27 Sep in UTC.
        vi.setSystemTime(new Date('2026-09-27T22:00:00Z'));
    });
    afterEach(() => vi.useRealTimers());

    it('refuses today by the BUSINESS date, even while UTC is still on yesterday', async () => {
        const res = await GENERATE(req({ start_date: '2026-09-21', end_date: '2026-09-28' }));
        expect(res.status).toBe(400);
        expect((await res.json()).error ?? '').toMatch(/finished/);
        expect(state.generate).not.toHaveBeenCalled();
    });

    it('refuses a future date', async () => {
        const res = await GENERATE(req({ start_date: '2026-10-01', end_date: '2026-10-02' }));
        expect(res.status).toBe(400);
    });

    it('accepts yesterday, keeps paid and rejected rows and removes stale Absent rows', async () => {
        state.generate.mockResolvedValue([
            { employee_id: 'EMP001', date: '2026-09-26', status: 'pending' },
            { employee_id: 'EMP002', date: '2026-09-27', status: 'pending' },
            { employee_id: 'EMP004', date: '2026-09-27', status: 'pending' },
        ]);
        state.tables['TimeSheet:select'] = {
            data: [
                { timesheet_id: 'PAID', employee_id: 'EMP002', date: '2026-09-27', status: 'pending', paid_in_payroll_id: 'P1', flags: '', notes: '', actual_hours: 8 },
                { timesheet_id: 'REJ', employee_id: 'EMP004', date: '2026-09-27', status: 'rejected', paid_in_payroll_id: null, flags: '', notes: '', actual_hours: 8 },
                { timesheet_id: 'GONE', employee_id: 'EMP003', date: '2026-09-27', status: 'pending', paid_in_payroll_id: null, ...ABSENT },
            ],
            error: null,
        };
        state.tables['TimeSheet:upsert'] = { data: [{}], error: null };
        state.tables['TimeSheet:delete'] = { data: [{ timesheet_id: 'GONE' }], error: null };

        const res = await GENERATE(req({ start_date: '2026-09-26', end_date: '2026-09-27' }));
        expect(res.status).toBe(200);

        // Only the brand-new row is written, as a conflict-ignoring insert.
        const upsert = state.ops.find(o => o.op === 'upsert');
        expect((upsert?.payload as Array<{ employee_id: string }>).map(r => r.employee_id)).toEqual(['EMP001']);
        expect(upsert?.opts).toMatchObject({ ignoreDuplicates: true });
        expect(state.ops.some(o => o.op === 'update')).toBe(false);

        const del = state.ops.find(o => o.op === 'delete');
        expect(del?.filters).toContainEqual(['in:timesheet_id', ['GONE']]);
        expect(del?.filters).toContainEqual(['status', 'pending']);
        expect(del?.filters).toContainEqual(['is:paid_in_payroll_id', null]);
        expect(state.audit).toHaveBeenCalledWith(expect.objectContaining({ recordId: 'GONE', action: 'DELETE', changedBy: 'u1' }));
    });

    it('rewrites an existing pending row only through a guarded UPDATE', async () => {
        state.generate.mockResolvedValue([{ employee_id: 'EMP001', date: '2026-09-26', status: 'pending', actual_hours: 8 }]);
        state.tables['TimeSheet:select'] = {
            data: [{ timesheet_id: 'EX', employee_id: 'EMP001', date: '2026-09-26', status: 'pending', paid_in_payroll_id: null, flags: '', notes: '', actual_hours: 6 }],
            error: null,
        };
        // Approved between the lock read and the write: the guard matches nothing.
        state.tables['TimeSheet:update'] = { data: [], error: null };

        const res = await GENERATE(req({ start_date: '2026-09-26', end_date: '2026-09-26' }));
        const body = await res.json();
        expect(res.status).toBe(200);
        expect(state.ops.some(o => o.op === 'upsert')).toBe(false);
        const update = state.ops.find(o => o.op === 'update');
        expect(update?.filters).toContainEqual(['timesheet_id', 'EX']);
        expect(update?.filters).toContainEqual(['not:status:in', NOT_LOCKED]);
        expect(update?.filters).toContainEqual(['is:paid_in_payroll_id', null]);
        expect(body.data).toEqual([]);
        expect(body.message).toMatch(/1 already-approved, rejected or paid timesheet was left untouched/);
    });
});

describe('scheduled run re-checks the recent past (5.3)', () => {
    it('refreshes only the rostered snapshot, leaves locked rows alone and guards every write', async () => {
        const { runScheduledGeneration } = await import('@/lib/timesheet-autorun');
        const ops: Op[] = [];
        const existing = [
            // 20 Sep: shift cut to 5h after generation; a manager had corrected
            // the actual hours to 6.5. Only rostered_* may change.
            { timesheet_id: 'OLD', employee_id: 'EMP001', date: '2026-09-20', status: 'pending', paid_in_payroll_id: null, rostered_start: '07:00:00', rostered_end: '15:00:00', rostered_hours: 8, actual_hours: 6.5, gross_pay: 195, flags: '', notes: 'Adjusted by manager' },
            // 21 Sep: approved — must never be rewritten.
            { timesheet_id: 'APP', employee_id: 'EMP001', date: '2026-09-21', status: 'approved', paid_in_payroll_id: null, rostered_start: '07:00:00', rostered_end: '15:00:00', rostered_hours: 8, actual_hours: 8, flags: '', notes: '' },
            // 19 Sep: rejected, roster since changed — must never be rewritten.
            { timesheet_id: 'REJ', employee_id: 'EMP001', date: '2026-09-19', status: 'rejected', paid_in_payroll_id: null, rostered_start: '07:00:00', rostered_end: '15:00:00', rostered_hours: 8, actual_hours: 8, flags: '', notes: '' },
            // 22 Sep: an Absent row whose shift has been deleted.
            { timesheet_id: 'GONE', employee_id: 'EMP002', date: '2026-09-22', status: 'pending', paid_in_payroll_id: null, rostered_start: '07:00:00', rostered_end: '15:00:00', rostered_hours: 8, ...ABSENT },
            // 24 Sep (main window): exists, and is approved by a manager
            // between our read and our write.
            { timesheet_id: 'WIN', employee_id: 'EMP001', date: '2026-09-24', status: 'pending', paid_in_payroll_id: null, rostered_start: '07:00:00', rostered_end: '15:00:00', rostered_hours: 8, actual_hours: 8, flags: '', notes: '' },
        ];
        const client = {
            from: (table: string) => {
                const filters: Array<[string, unknown]> = [];
                let op = 'select';
                let payload: unknown;
                let opts: unknown;
                const settle = () => {
                    ops.push({ table, op, payload, opts, filters });
                    const id = filters.find(([c]) => c === 'timesheet_id')?.[1];
                    if (op === 'update' && table === 'TimeSheet') {
                        return { data: id === 'WIN' ? [] : [{ timesheet_id: id }], error: null };
                    }
                    if (op === 'delete') {
                        return { data: (filters.find(([c]) => c === 'in:timesheet_id')?.[1] as string[]).map(t => ({ timesheet_id: t })), error: null };
                    }
                    if (op === 'upsert') return { data: payload, error: null };
                    return { data: null, error: null };
                };
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const q: any = {
                    select: () => q, order: () => q,
                    eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
                    gte: () => q, lte: () => q, neq: () => q,
                    not: (c: string, o: string, v: unknown) => { filters.push([`not:${c}:${o}`, v]); return q; },
                    is: (c: string, v: unknown) => { filters.push([`is:${c}`, v]); return q; },
                    in: (c: string, v: unknown) => { filters.push([`in:${c}`, v]); return q; },
                    range: () => {
                        const lockRead = filters.find(([c]) => c === 'in:status');
                        if (lockRead) {
                            expect(lockRead[1]).toEqual(['approved', 'rejected']);
                            return Promise.resolve({ data: [], error: null });
                        }
                        return Promise.resolve({ data: existing, error: null });
                    },
                    upsert: (p: unknown, o: unknown) => { op = 'upsert'; payload = p; opts = o; return q; },
                    delete: () => { op = 'delete'; return q; },
                    update: (p: unknown) => { op = 'update'; payload = p; return q; },
                    then: (res: (v: unknown) => unknown) => Promise.resolve(settle()).then(res),
                };
                return q;
            },
        };
        state.generate.mockImplementation(async (_b: string, start: string) => start === '2026-09-24'
            ? [
                { employee_id: 'EMP001', date: '2026-09-24', status: 'pending', rostered_hours: 8 },
                { employee_id: 'EMP003', date: '2026-09-24', status: 'pending', rostered_hours: 6 },
            ]
            : [
                // Auto-approve fired on the regeneration: it must NOT reach the row.
                { employee_id: 'EMP001', date: '2026-09-20', status: 'approved', approved_at: 'x', actual_hours: 5, gross_pay: 150, notes: 'System', rostered_start: '07:00:00', rostered_end: '12:00:00', rostered_hours: 5 },
                { employee_id: 'EMP001', date: '2026-09-21', status: 'pending', rostered_start: '07:00:00', rostered_end: '12:00:00', rostered_hours: 5 },
                { employee_id: 'EMP001', date: '2026-09-19', status: 'pending', rostered_start: '09:00:00', rostered_end: '17:00:00', rostered_hours: 8 },
            ]);

        const outcome = await runScheduledGeneration(
            client as never,
            {
                business_id: 'biz-1', timezone: 'Australia/Sydney', timesheet_auto_generate: true,
                timesheet_generation_frequency: 'daily', timesheet_generation_day: 1, timesheet_generation_hour: 2,
                timesheet_generation_minute: 0, timesheet_generation_anchor: null, timesheet_generated_through: '2026-09-23',
            },
            { now: new Date('2026-09-24T17:00:00Z') }
        );

        expect(outcome.error).toBeUndefined();
        expect(state.generate.mock.calls[0].slice(1, 3)).toEqual(['2026-09-24', '2026-09-24']);
        expect(state.generate.mock.calls[1].slice(1, 3)).toEqual(['2026-09-10', '2026-09-23']);

        const tsOps = ops.filter(o => o.table === 'TimeSheet');
        const touched = (id: string) => tsOps.filter(o => o.filters.some(([c, v]) => c === 'timesheet_id' && v === id));

        // New row: insert with conflict-ignore, never an overwrite.
        const insert = tsOps.find(o => o.op === 'upsert');
        expect((insert?.payload as Array<{ employee_id: string }>).map(r => r.employee_id)).toEqual(['EMP003']);
        expect(insert?.opts).toMatchObject({ onConflict: 'employee_id,date', ignoreDuplicates: true });

        // Existing main-window row: guarded update, approved mid-run → skipped.
        const win = touched('WIN');
        expect(win).toHaveLength(1);
        expect(win[0].filters).toContainEqual(['not:status:in', NOT_LOCKED]);
        expect(win[0].filters).toContainEqual(['is:paid_in_payroll_id', null]);

        // Manager correction survives: only the rostered snapshot is written.
        const old = touched('OLD');
        expect(old).toHaveLength(1);
        expect(Object.keys(old[0].payload as object).sort()).toEqual(['rostered_end', 'rostered_hours', 'rostered_start', 'updated_at']);
        expect(old[0].payload).toMatchObject({ rostered_end: '12:00:00', rostered_hours: 5 });
        expect(old[0].filters).toContainEqual(['not:status:in', NOT_LOCKED]);

        // Approved and rejected rows: never touched.
        expect(touched('APP')).toHaveLength(0);
        expect(touched('REJ')).toHaveLength(0);

        const del = tsOps.find(o => o.op === 'delete');
        expect(del?.filters).toContainEqual(['in:timesheet_id', ['GONE']]);
        expect(del?.filters).toContainEqual(['status', 'pending']);

        // Audited per row.
        expect(state.audit).toHaveBeenCalledWith(expect.objectContaining({
            recordId: 'OLD', action: 'UPDATE', changedBy: null,
            beforeValue: { rostered_start: '07:00:00', rostered_end: '15:00:00', rostered_hours: 8 },
        }));
        expect(state.audit).toHaveBeenCalledWith(expect.objectContaining({ recordId: 'GONE', action: 'DELETE' }));
        expect(state.audit).toHaveBeenCalledTimes(2);

        expect(outcome).toMatchObject({ generated: 1, skippedApproved: 1, refreshed: 1, removedStale: 1 });
    });
});
