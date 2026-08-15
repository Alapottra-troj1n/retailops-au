import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/** Only what these tests assert on — the real one carries more. */
type AuditEntry = {
    businessId: string; tableName: string; recordId: string;
    action: string; changedBy: string | null;
    beforeValue?: Record<string, unknown>; afterValue?: Record<string, unknown>;
    reason?: string;
};
type AuthUser = { user_id: string; role: string; business_id: string; employee_id?: string };
type TsRow = { timesheet_id: string; employee_id: string; status: string };

/**
 * Tests for the timesheet ROUTES (plan section 9.2).
 *
 * The engine was fixed in phases 7 and 8; these cover the module around it —
 * who may change what, and whether the list a manager reads is complete.
 *
 * Three defects are pinned here:
 *   1. `PUT` spread the whole request body into the update, so a manager could
 *      rewrite `business_id`, `employee_id` or `approved_by`.
 *   2. Approval did not lock the record — the route carried a TODO saying it
 *      should and never did.
 *   3. The list was unpaginated, so a 90-day window across a full roster lost
 *      everything past 1000 rows with no indication.
 */

type Result = { data?: unknown; error?: { message: string } | null };
type Op = { table: string; op: string; payload?: Record<string, unknown>; filters: Array<[string, unknown]> };

let ops: Op[] = [];
let tables: Record<string, Result> = {};
/**
 * Per-operation overrides, for routes that read and then write the SAME table.
 * The bulk route selects the candidate rows and then updates a subset, so one
 * shared result would make "how many were updated" mirror "how many were read"
 * and the skip logic would look correct no matter what it did.
 */
let tablesByOp: Record<string, Partial<Record<string, Result>>> = {};
let authUser: AuthUser | null;

/** Audit entries written during a test — see the `@/lib/audit` mock below. */
const { auditEntries } = vi.hoisted(() => ({ auditEntries: [] as AuditEntry[] }));

function makeQuery(table: string, result: Result) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: Record<string, unknown> | undefined;
    const record = () => { ops.push({ table, op, payload, filters }); };
    /** Resolved late, because `op` is only known once the chain ends. */
    const resultFor = () => tablesByOp[table]?.[op] ?? result;

    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: Record<string, unknown>) => { op = 'insert'; payload = p; return q; },
        update: (p: Record<string, unknown>) => { op = 'update'; payload = p; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        in: (c: string, v: unknown[]) => { filters.push([`in:${c}`, v]); return q; },
        gte: (c: string, v: unknown) => { filters.push([`gte:${c}`, v]); return q; },
        lte: (c: string, v: unknown) => { filters.push([`lte:${c}`, v]); return q; },
        order: () => q,
        range: (from: number, to: number) => {
            filters.push(['range', `${from}-${to}`]);
            record();
            const all = result.data;
            if (result.error || !Array.isArray(all)) return Promise.resolve(result);
            return Promise.resolve({ data: all.slice(from, to + 1), error: null });
        },
        single: () => { record(); return Promise.resolve(resultFor()); },
        maybeSingle: () => { record(); return Promise.resolve(resultFor()); },
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => { record(); return Promise.resolve(resultFor()).then(res, rej); },
    };
    return q;
}

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({
        from: (t: string) => makeQuery(t, tables[t] ?? { data: [], error: null }),
    }),
}));

vi.mock('@/lib/auth', () => ({
    requireRole: async (...roles: string[]) =>
        authUser && roles.includes(authUser.role) ? authUser : null,
    getAuthUser: async () => authUser,
}));

/**
 * Captured rather than executed. The real one reaches for the ADMIN Supabase
 * client, which these tests have no business constructing — and capturing lets
 * the trail itself be asserted, which is the point of writing it.
 */
vi.mock('@/lib/audit', () => ({
    logAudit: async (entry: AuditEntry) => { auditEntries.push(entry); },
}));

import { PUT } from '@/app/api/timesheets/[id]/route';
import { GET as LIST } from '@/app/api/timesheets/route';
import { PATCH as BULK } from '@/app/api/timesheets/bulk/route';

const OWNER = { user_id: 'u-owner', role: 'owner', business_id: 'biz-1', employee_id: 'EMP-OWNER' };
const MANAGER = { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1', employee_id: 'EMP-MGR' };

const existing = (over: Record<string, unknown> = {}) => ({
    timesheet_id: 'TS1',
    business_id: 'biz-1',
    employee_id: 'EMP001',
    date: '2026-08-06',
    actual_hours: 8,
    status: 'pending',
    ...over,
});

/** Drives PUT /api/timesheets/[id] with an arbitrary body. */
async function put(body: unknown) {
    const req = { json: async () => body } as unknown as NextRequest;
    const res = await PUT(req, { params: Promise.resolve({ id: 'TS1' }) });
    return { status: res.status, body: await res.json() };
}

const updateOp = () => ops.find(o => o.table === 'TimeSheet' && o.op === 'update');

beforeEach(() => {
    ops = [];
    auditEntries.length = 0;
    tablesByOp = {};
    authUser = MANAGER;
    tables = { TimeSheet: { data: existing(), error: null } };
});

describe('9.2a — the edit route writes an allowlist, not the request body', () => {
    it('applies the fields a manager is meant to correct', async () => {
        const res = await put({ actual_hours: 7.5, notes: 'Left early, agreed' });

        expect(res.status).toBe(200);
        expect(updateOp()!.payload).toMatchObject({ actual_hours: 7.5, notes: 'Left early, agreed' });
    });

    it('IGNORES employee_id — hours cannot be reassigned to another person', async () => {
        await put({ actual_hours: 8, employee_id: 'EMP-SOMEONE-ELSE' });

        expect(updateOp()!.payload).not.toHaveProperty('employee_id');
    });

    it('IGNORES business_id — a record cannot be moved to another tenant', async () => {
        await put({ actual_hours: 8, business_id: 'biz-2' });

        expect(updateOp()!.payload).not.toHaveProperty('business_id');
    });

    it('IGNORES a forged approver', async () => {
        await put({ actual_hours: 8, approved_by: 'u-someone', approved_at: '2020-01-01T00:00:00Z' });

        const payload = updateOp()!.payload!;
        expect(payload.approved_by).toBeUndefined();
        expect(payload.approved_at).toBeUndefined();
    });

    it('IGNORES gross_pay and hourly_rate', async () => {
        await put({ actual_hours: 8, gross_pay: 99999, hourly_rate: 999 });

        const payload = updateOp()!.payload!;
        expect(payload).not.toHaveProperty('gross_pay');
        expect(payload).not.toHaveProperty('hourly_rate');
    });

    it('scopes the write to the business, not just the preceding fetch', async () => {
        // The fetch validated ownership and the update did not, which is
        // check-then-act.
        await put({ actual_hours: 8 });

        expect(updateOp()!.filters).toContainEqual(['business_id', 'biz-1']);
    });

    it('rejects an unknown status', async () => {
        const res = await put({ status: 'locked' });

        expect(res.status).toBe(400);
        expect(updateOp()).toBeUndefined();
    });

    it('stamps the approver on approval', async () => {
        const res = await put({ status: 'approved' });

        expect(res.status).toBe(200);
        expect(updateOp()!.payload!.approved_by).toBe('u-mgr');
        expect(updateOp()!.payload!.approved_at).toEqual(expect.any(String));
    });

    it('still blocks a manager approving their own timesheet', async () => {
        tables.TimeSheet = { data: existing({ employee_id: 'EMP-MGR' }), error: null };

        const res = await put({ status: 'approved' });

        expect(res.status).toBe(403);
        expect(updateOp()).toBeUndefined();
    });
});

describe('9.2b — approval locks the record', () => {
    beforeEach(() => {
        tables.TimeSheet = { data: existing({ status: 'approved', approved_by: 'u-owner' }), error: null };
    });

    it('refuses to edit an approved timesheet', async () => {
        // Regeneration already refuses to overwrite an approved timesheet, so a
        // direct PUT doing it left the front door locked and the side door open.
        const res = await put({ actual_hours: 99 });

        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/approved/i);
        expect(updateOp()).toBeUndefined();
    });

    it('lets an owner return it to pending, clearing the approval', async () => {
        authUser = OWNER;

        const res = await put({ status: 'pending' });

        expect(res.status).toBe(200);
        expect(updateOp()!.payload).toMatchObject({
            status: 'pending',
            approved_by: null,
            approved_at: null,
        });
    });

    it('does not let a manager un-approve', async () => {
        const res = await put({ status: 'pending' });

        expect(res.status).toBe(403);
        expect(updateOp()).toBeUndefined();
    });

    it('allows editing once it is back to pending', async () => {
        tables.TimeSheet = { data: existing({ status: 'pending' }), error: null };

        const res = await put({ actual_hours: 7 });

        expect(res.status).toBe(200);
        expect(updateOp()!.payload!.actual_hours).toBe(7);
    });
});

describe('9.2c — the list is paginated', () => {
    async function list() {
        const req = { url: 'https://example.test/api/timesheets' } as unknown as NextRequest;
        const res = await LIST(req);
        return { status: res.status, body: await res.json() };
    }

    it('keeps requesting pages while a full page comes back', async () => {
        // 90 days x 14 staff is ~1,260 rows against a 1000-row cap, and the
        // overflow vanished silently — the list looked complete and was not.
        const many = Array.from({ length: 1200 }, (_, i) => ({
            timesheet_id: `TS${i}`,
            business_id: 'biz-1',
            employee_id: 'EMP001',
            date: '2026-08-06',
        }));
        tables.TimeSheet = { data: many, error: null };
        authUser = OWNER;

        const res = await list();

        const pages = ops.filter(o => o.table === 'TimeSheet' && o.filters.some(([k]) => k === 'range'));
        expect(pages.length).toBeGreaterThanOrEqual(2);
        expect(res.body.data).toHaveLength(1200);
    });

    it('stops after one page when the result is short', async () => {
        tables.TimeSheet = { data: [existing()], error: null };
        authUser = OWNER;

        await list();

        expect(ops.filter(o => o.table === 'TimeSheet' && o.filters.some(([k]) => k === 'range'))).toHaveLength(1);
    });

    it('surfaces a read failure instead of returning an empty list', async () => {
        tables.TimeSheet = { data: null, error: { message: 'connection reset' } };
        authUser = OWNER;

        const res = await list();

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/connection reset/i);
    });
});

/* ============================================================
   PATCH /api/timesheets/bulk

   This route re-implements every guard that PUT /[id] carries, because one
   request has to decide about many records independently. Duplicated rules are
   exactly the ones that drift, so each guard is pinned here against the
   single-record behaviour above — the two must not disagree about who may
   approve what.
   ============================================================ */

describe('9.2d — the bulk route decides per record', () => {
    /** Drives PATCH /api/timesheets/bulk. */
    async function bulk(body: unknown) {
        const req = { json: async () => body } as unknown as NextRequest;
        const res = await BULK(req);
        return { status: res.status, body: await res.json() };
    }

    /** Rows the business-scoped read returns, and what the write reports back. */
    function given(rows: TsRow[], updatedIds = rows.map(r => r.timesheet_id)) {
        tablesByOp.TimeSheet = {
            select: { data: rows, error: null },
            update: { data: updatedIds.map(id => ({ timesheet_id: id })), error: null },
        };
    }

    const row = (id: string, over: Record<string, unknown> = {}) => ({
        timesheet_id: id,
        employee_id: 'EMP001',
        status: 'pending',
        ...over,
    });

    const skipReason = (body: { data: { skipped: Array<{ timesheet_id: string; reason: string }> } }, id: string) =>
        body.data.skipped.find(s => s.timesheet_id === id)?.reason;

    beforeEach(() => { authUser = OWNER; });

    it('approves the eligible records and stamps the approver', async () => {
        given([row('TS1'), row('TS2')]);

        const res = await bulk({ timesheet_ids: ['TS1', 'TS2'], status: 'approved' });

        expect(res.status).toBe(200);
        expect(res.body.data.updated).toBe(2);
        expect(updateOp()!.payload).toMatchObject({
            status: 'approved',
            approved_by: 'u-owner',
        });
    });

    it('scopes BOTH the read and the write to the business', async () => {
        // A write filtered only on the ids would let one tenant's request touch
        // another tenant's rows, whatever the preceding read returned.
        given([row('TS1')]);

        await bulk({ timesheet_ids: ['TS1'], status: 'approved' });

        const read = ops.find(o => o.table === 'TimeSheet' && o.op === 'select')!;
        expect(read.filters).toContainEqual(['business_id', 'biz-1']);
        expect(updateOp()!.filters).toContainEqual(['business_id', 'biz-1']);
    });

    it('treats another tenant\'s id as not found rather than touching it', async () => {
        // The scoped read simply does not return it.
        given([row('TS1')], ['TS1']);

        const res = await bulk({ timesheet_ids: ['TS1', 'TS-OTHER-TENANT'], status: 'approved' });

        expect(res.body.data.updated).toBe(1);
        expect(skipReason(res.body, 'TS-OTHER-TENANT')).toMatch(/not found/i);
        expect(updateOp()!.filters).toContainEqual(['in:timesheet_id', ['TS1']]);
    });

    it('will not re-decide an approved record, and says why', async () => {
        given([row('TS1', { status: 'approved' })], []);

        const res = await bulk({ timesheet_ids: ['TS1'], status: 'rejected' });

        expect(res.body.data.updated).toBe(0);
        expect(skipReason(res.body, 'TS1')).toMatch(/locked/i);
        expect(updateOp()).toBeUndefined();
    });

    it('lets an owner reopen an approved record, clearing the approval', async () => {
        given([row('TS1', { status: 'approved' })]);

        const res = await bulk({ timesheet_ids: ['TS1'], status: 'pending' });

        expect(res.status).toBe(200);
        expect(updateOp()!.payload).toMatchObject({
            status: 'pending',
            approved_by: null,
            approved_at: null,
        });
    });

    it('does not let a manager reopen an approved record', async () => {
        authUser = MANAGER;
        given([row('TS1', { status: 'approved' })], []);

        const res = await bulk({ timesheet_ids: ['TS1'], status: 'pending' });

        expect(res.body.data.updated).toBe(0);
        expect(skipReason(res.body, 'TS1')).toMatch(/only an owner/i);
        expect(updateOp()).toBeUndefined();
    });

    it('does not let a manager decide on their own timesheet', async () => {
        // Mirrors the 403 on PUT /[id]; here it is a skip, because the rest of
        // the batch is still valid.
        authUser = MANAGER;
        given([row('TS1'), row('TS2', { employee_id: 'EMP-MGR' })], ['TS1']);

        const res = await bulk({ timesheet_ids: ['TS1', 'TS2'], status: 'approved' });

        expect(res.body.data.updated).toBe(1);
        expect(skipReason(res.body, 'TS2')).toMatch(/your own/i);
        expect(updateOp()!.filters).toContainEqual(['in:timesheet_id', ['TS1']]);
    });

    it('reports partial success rather than a flattering total', async () => {
        given(
            [row('TS1'), row('TS2', { status: 'approved' }), row('TS3', { status: 'approved' })],
            ['TS1']
        );

        const res = await bulk({ timesheet_ids: ['TS1', 'TS2', 'TS3'], status: 'approved' });

        expect(res.body.data.updated).toBe(1);
        expect(res.body.data.skipped).toHaveLength(2);
        expect(res.body.message).toMatch(/1 timesheet approved\. 2 skipped\./i);
    });

    it('rejects an unknown status before touching anything', async () => {
        given([row('TS1')]);

        const res = await bulk({ timesheet_ids: ['TS1'], status: 'locked' });

        expect(res.status).toBe(400);
        expect(updateOp()).toBeUndefined();
    });

    it('rejects an empty selection and an oversized batch', async () => {
        expect((await bulk({ timesheet_ids: [], status: 'approved' })).status).toBe(400);

        const tooMany = Array.from({ length: 201 }, (_, i) => `TS${i}`);
        expect((await bulk({ timesheet_ids: tooMany, status: 'approved' })).status).toBe(400);
        expect(updateOp()).toBeUndefined();
    });

    it('de-duplicates repeated ids so one record is decided once', async () => {
        given([row('TS1')]);

        await bulk({ timesheet_ids: ['TS1', 'TS1', 'TS1'], status: 'approved' });

        expect(updateOp()!.filters).toContainEqual(['in:timesheet_id', ['TS1']]);
    });

    it('refuses an employee outright', async () => {
        authUser = { user_id: 'u-emp', role: 'employee', business_id: 'biz-1' };

        const res = await bulk({ timesheet_ids: ['TS1'], status: 'approved' });

        expect(res.status).toBe(401);
        expect(ops).toHaveLength(0);
    });
});

describe('9.2e — approving leaves an audit trail', () => {
    async function bulk(body: unknown) {
        const req = { json: async () => body } as unknown as NextRequest;
        const res = await BULK(req);
        return { status: res.status, body: await res.json() };
    }

    it('records a single approval with its before and after', async () => {
        // Payroll, Leave and Employee all write one; timesheets wrote none, so
        // "who approved these hours" had no answer once approved_by was
        // overwritten by a later change.
        authUser = OWNER;
        tables.TimeSheet = { data: existing({ status: 'pending' }), error: null };
        // The write returns the row as it now stands — `afterValue` is read from
        // the update's own RETURNING, not from the request body, so that the
        // trail records what was stored rather than what was asked for.
        tablesByOp.TimeSheet = {
            update: { data: existing({ status: 'approved', approved_by: 'u-owner' }), error: null },
        };

        await put({ status: 'approved' });

        expect(auditEntries).toHaveLength(1);
        expect(auditEntries[0]).toMatchObject({
            businessId: 'biz-1',
            tableName: 'TimeSheet',
            recordId: 'TS1',
            action: 'UPDATE',
            changedBy: 'u-owner',
            beforeValue: { status: 'pending' },
            afterValue: { status: 'approved' },
        });
        expect(auditEntries[0].reason).toMatch(/pending → approved/);
    });

    it('records one entry PER RECORD on a bulk approval, not one for the batch', async () => {
        // A batch-level entry cannot answer "who approved this person's hours on
        // the 14th" without hunting for a batch that happens to contain the id.
        authUser = OWNER;
        tablesByOp.TimeSheet = {
            select: { data: [{ timesheet_id: 'TS1', employee_id: 'E1', status: 'pending' },
                             { timesheet_id: 'TS2', employee_id: 'E2', status: 'rejected' }], error: null },
            update: { data: [{ timesheet_id: 'TS1' }, { timesheet_id: 'TS2' }], error: null },
        };

        await bulk({ timesheet_ids: ['TS1', 'TS2'], status: 'approved' });

        expect(auditEntries).toHaveLength(2);
        expect(auditEntries.map(e => e.recordId).sort()).toEqual(['TS1', 'TS2']);
        expect(auditEntries.every(e => e.tableName === 'TimeSheet')).toBe(true);
        expect(auditEntries.every(e => e.changedBy === 'u-owner')).toBe(true);
        // Each carries its OWN previous status, not the batch's.
        expect(auditEntries.find(e => e.recordId === 'TS1')!.beforeValue).toEqual({ status: 'pending' });
        expect(auditEntries.find(e => e.recordId === 'TS2')!.beforeValue).toEqual({ status: 'rejected' });
    });

    it('writes nothing for records that were skipped', async () => {
        authUser = MANAGER;
        tablesByOp.TimeSheet = {
            select: { data: [{ timesheet_id: 'TS1', employee_id: 'E1', status: 'pending' },
                             { timesheet_id: 'TS2', employee_id: 'E2', status: 'approved' }], error: null },
            update: { data: [{ timesheet_id: 'TS1' }], error: null },
        };

        await bulk({ timesheet_ids: ['TS1', 'TS2'], status: 'approved' });

        expect(auditEntries.map(e => e.recordId)).toEqual(['TS1']);
    });
});
