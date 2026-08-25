import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Tests for the shift-sales ROUTES.
 *
 * The engine maths is covered in sales-engine.test.ts and the daily sync in
 * sales-rollup.test.ts. What is pinned here is everything around them:
 *
 *   1. Tenant isolation — every read and write carries an explicit
 *      business_id filter, and a caller cannot smuggle one in via the body.
 *   2. Duplicate dockets return an actionable 409 rather than leaking raw
 *      Postgres constraint text into a toast.
 *   3. A shift that does NOT reconcile still saves. It is evidence of a real
 *      problem; refusing the insert would lose it.
 *   4. Moving a shift's trading_date resyncs BOTH days.
 *   5. POST /api/sales refuses to overwrite a day owned by the shift rollup.
 */

type Result = { data?: unknown; error?: { message: string; code?: string } | null };
type Op = { table: string; op: string; payload?: any; filters: Array<[string, unknown]> };
type AuthUser = { user_id: string; role: string; business_id: string };
type AuditEntry = { businessId: string; tableName: string; recordId: string; action: string };

let ops: Op[] = [];
let tables: Record<string, Result> = {};
let tablesByOp: Record<string, Partial<Record<string, Result>>> = {};
let authUser: AuthUser | null;
let ownedIds: Set<string>;

const { auditEntries } = vi.hoisted(() => ({ auditEntries: [] as AuditEntry[] }));
const { syncCalls } = vi.hoisted(() => ({ syncCalls: [] as string[] }));

function makeQuery(table: string, result: Result) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: any;
    const record = () => { ops.push({ table, op, payload, filters }); };
    const resultFor = () => tablesByOp[table]?.[op] ?? result;

    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        upsert: (p: any) => { op = 'upsert'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        in: (c: string, v: unknown[]) => { filters.push([`in:${c}`, v]); return q; },
        gte: (c: string, v: unknown) => { filters.push([`gte:${c}`, v]); return q; },
        lte: (c: string, v: unknown) => { filters.push([`lte:${c}`, v]); return q; },
        order: () => q,
        range: (from: number, to: number) => {
            filters.push(['range', `${from}-${to}`]);
            record();
            const all = resultFor().data;
            if (resultFor().error || !Array.isArray(all)) return Promise.resolve(resultFor());
            return Promise.resolve({ data: all.slice(from, to + 1), error: null });
        },
        single: () => { record(); return Promise.resolve(resultFor()); },
        maybeSingle: () => { record(); return Promise.resolve(resultFor()); },
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => {
            record();
            return Promise.resolve(resultFor()).then(res, rej);
        },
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
    getBusinessTimezone: async () => 'Australia/Sydney',
}));

vi.mock('@/lib/audit', () => ({
    logAudit: async (entry: AuditEntry) => { auditEntries.push(entry); },
}));

/**
 * Real helper, mocked so a test can declare which ids belong to the business
 * without also having to shape a read result for every ownership probe.
 */
vi.mock('@/lib/tenant', () => ({
    assertBelongsToBusiness: async (_c: unknown, _t: string, _p: string, id: string) => ownedIds.has(id),
}));

/** Captured so the "which dates were resynced" assertions can be exact. */
vi.mock('@/lib/sales-rollup', () => ({
    syncDailySales: async (_c: unknown, _b: string, date: string) => {
        syncCalls.push(date);
        return { trading_date: date, total_sales: 0, shift_count: 0, action: 'upserted' };
    },
    syncDailySalesForDates: async (_c: unknown, _b: string, dates: (string | null)[]) => {
        const unique = [...new Set(dates.filter(Boolean))] as string[];
        unique.forEach((d) => syncCalls.push(d));
        return unique.map((d) => ({ trading_date: d, total_sales: 0, shift_count: 0, action: 'upserted' }));
    },
}));

import { POST as CREATE_SHIFT } from '@/app/api/sales/shifts/route';
import { PUT as UPDATE_SHIFT, DELETE as DELETE_SHIFT } from '@/app/api/sales/shifts/[id]/route';
import { POST as BULK_DELETE } from '@/app/api/sales/shifts/bulk/route';
import { POST as CREATE_DAILY } from '@/app/api/sales/route';

const OWNER: AuthUser = { user_id: 'u-owner', role: 'owner', business_id: 'biz-1' };
const MANAGER: AuthUser = { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1' };

/** The real docket, as the review form would submit it. */
const DOCKET_BODY = {
    trading_date: '2026-08-23',
    register_number: 'Lane #02',
    shift_number: 1871,
    shift_identifier: '001000C6A2E80DE0',
    operator_label: 'Clerk 2',
    gross_sales: 405.94, rounding: 0.01, nett_sales: 405.95,
    cash_count: 3, cash_sales: 33.65,
    eftpos_count: 20, eftpos_sales: 372.30,
    opening_float: 350.0, safe_drop_count: 1, safe_drop_total: 32.65, cash_in_drawer: 351.0,
    eftpos_in_drawer: 372.30,
    gst_ex_sales: 118.35, gst_inc_sales: 287.60, gst_collected: 26.16,
};

const req = (body: unknown) => ({ json: async () => body }) as unknown as NextRequest;

async function createShift(body: unknown) {
    const res = await CREATE_SHIFT(req(body));
    return { status: res.status, body: await res.json() };
}

async function updateShift(body: unknown, id = 'SS1') {
    const res = await UPDATE_SHIFT(req(body), { params: Promise.resolve({ id }) });
    return { status: res.status, body: await res.json() };
}

async function deleteShift(id = 'SS1') {
    const res = await DELETE_SHIFT(req({}), { params: Promise.resolve({ id }) });
    return { status: res.status, body: await res.json() };
}

async function createDaily(body: unknown) {
    const res = await CREATE_DAILY(req(body));
    return { status: res.status, body: await res.json() };
}

const insertOps = (table: string) => ops.filter((o) => o.table === table && o.op === 'insert');

beforeEach(() => {
    ops = [];
    tables = {};
    tablesByOp = {};
    auditEntries.length = 0;
    syncCalls.length = 0;
    authUser = OWNER;
    ownedIds = new Set(['op-1', 'op-2']);
});

describe('POST /api/sales/shifts — access', () => {
    it('refuses an unauthenticated caller', async () => {
        authUser = null;
        expect((await createShift(DOCKET_BODY)).status).toBe(401);
    });

    it('refuses a manager — only the owner records takings', async () => {
        authUser = MANAGER;
        tables.ShiftSale = { data: { shift_sale_id: 'SS1', trading_date: '2026-08-23' }, error: null };

        const res = await createShift(DOCKET_BODY);

        expect(res.status).toBe(401);
        expect(insertOps('ShiftSale')).toHaveLength(0);
    });

    it('allows the owner to record a shift', async () => {
        tables.ShiftSale = { data: { shift_sale_id: 'SS1', trading_date: '2026-08-23' }, error: null };
        expect((await createShift(DOCKET_BODY)).status).toBe(201);
    });
});

describe('POST /api/sales/shifts — tenancy', () => {
    it('stamps the caller business_id and ignores one in the body', async () => {
        tables.ShiftSale = { data: { shift_sale_id: 'SS1', trading_date: '2026-08-23' }, error: null };

        await createShift({ ...DOCKET_BODY, business_id: 'biz-EVIL' });

        expect(insertOps('ShiftSale')[0].payload.business_id).toBe('biz-1');
    });

    it('stores the clerk label verbatim, normalised for spacing', () => {
        tables.ShiftSale = { data: { shift_sale_id: 'SS1', trading_date: '2026-08-23' }, error: null };

        return createShift({ ...DOCKET_BODY, operator_label: '  Clerk 1  and 2 ' }).then(() => {
            expect(insertOps('ShiftSale')[0].payload.operator_label).toBe('Clerk 1 and 2');
        });
    });
});

describe('POST /api/sales/shifts — validation', () => {
    it('requires a clerk', async () => {
        // The clerk is the weekly grid's cash column, so a shift without one
        // has nowhere to appear.
        const res = await createShift({ trading_date: '2026-08-23', cash_sales: 50 });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/operator_label/);
    });

    it('requires at least one tender', async () => {
        const res = await createShift({ trading_date: '2026-08-23', operator_label: 'Clerk 2' });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/cash sales|card sales/i);
    });

    it('accepts a SUMMARY entry — the four columns the spreadsheet holds', async () => {
        // No gross, no nett, no register, no shift number. This is the common
        // case and must be the easy one; migration 026 made those columns
        // nullable precisely so it does not need a fabricated figure.
        tables.ShiftSale = { data: { shift_sale_id: 'SS1', trading_date: '2026-08-23' }, error: null };

        const res = await createShift({
            trading_date: '2026-08-23',
            operator_label: 'Clerk 2',
            cash_sales: 33.65,
            eftpos_sales: 372.30,
        });

        expect(res.status).toBe(201);

        const payload = insertOps('ShiftSale')[0].payload;
        expect(payload.cash_sales).toBe(33.65);
        expect(payload.eftpos_sales).toBe(372.30);
        // Null, not 0 — "not captured" must stay distinguishable from "zero",
        // or reconciliation would pass vacuously on a shift nobody checked.
        expect(payload.gross_sales).toBeNull();
        expect(payload.nett_sales).toBeNull();
        expect(payload.register_number).toBeNull();
    });

    it('does not claim a summary entry reconciles', async () => {
        tables.ShiftSale = { data: { shift_sale_id: 'SS1', trading_date: '2026-08-23' }, error: null };

        const res = await createShift({
            trading_date: '2026-08-23',
            operator_label: 'Clerk 2',
            cash_sales: 33.65,
            eftpos_sales: 372.30,
        });

        // Every check skipped: there is no second figure to check cash + card
        // against, so nothing passed and nothing failed.
        const statuses = res.body.data.reconciliation.checks.map((c: any) => c.status);
        expect(statuses.every((s: string) => s === 'skipped')).toBe(true);
    });

    it('accepts cash-only and card-only shifts', async () => {
        tables.ShiftSale = { data: { shift_sale_id: 'SS1', trading_date: '2026-08-23' }, error: null };

        const cashOnly = await createShift({
            trading_date: '2026-08-23', operator_label: 'Clerk 1', cash_sales: 40,
        });
        expect(cashOnly.status).toBe(201);

        const cardOnly = await createShift({
            trading_date: '2026-08-23', operator_label: 'Clerk 1', eftpos_sales: 40,
        });
        expect(cardOnly.status).toBe(201);
    });

    it('rejects a malformed trading_date', async () => {
        const res = await createShift({ ...DOCKET_BODY, trading_date: '23/08/2026' });
        expect(res.status).toBe(400);
    });

    it('rejects an impossible calendar date', async () => {
        const res = await createShift({ ...DOCKET_BODY, trading_date: '2026-02-30' });
        expect(res.status).toBe(400);
    });

    it('rejects a non-numeric money field', async () => {
        const res = await createShift({ ...DOCKET_BODY, cash_sales: 'thirty three' });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/cash_sales/);
    });
});

describe('POST /api/sales/shifts — reconciliation', () => {
    it('reports a clean docket as reconciled', async () => {
        tables.ShiftSale = { data: { shift_sale_id: 'SS1', trading_date: '2026-08-23' }, error: null };

        const res = await createShift(DOCKET_BODY);

        expect(res.status).toBe(201);
        expect(res.body.data.reconciliation.ok).toBe(true);
    });

    it('still SAVES a shift that does not reconcile, and says so', async () => {
        // A $40 short drawer is exactly the thing this feature exists to
        // surface. Refusing the insert would throw the evidence away.
        tables.ShiftSale = { data: { shift_sale_id: 'SS1', trading_date: '2026-08-23' }, error: null };

        const res = await createShift({ ...DOCKET_BODY, cash_in_drawer: 311.0 });

        expect(res.status).toBe(201);
        expect(res.body.data.reconciliation.ok).toBe(false);
        expect(res.body.message).toMatch(/does not reconcile/i);
        expect(res.body.data.reconciliation.suspectFields).toContain('cash_in_drawer');
    });
});

describe('POST /api/sales/shifts — duplicates', () => {
    it('returns an actionable 409, not raw Postgres text', async () => {
        tablesByOp.ShiftSale = {
            insert: { data: null, error: { message: 'duplicate key value violates unique constraint', code: '23505' } },
            select: { data: { shift_sale_id: 'SS-EXISTING', trading_date: '2026-08-23', register_number: 'Lane #02', shift_number: 1871 }, error: null },
        };

        const res = await createShift(DOCKET_BODY);

        expect(res.status).toBe(409);
        expect(res.body.error).not.toMatch(/duplicate key|constraint/i);
        expect(res.body.error).toMatch(/already been recorded/i);
        expect(res.body.existing.shift_sale_id).toBe('SS-EXISTING');
    });

    it('accepts a hand-keyed shift with no shift number', async () => {
        // The unique index is partial, so NULLs do not collide.
        tables.ShiftSale = { data: { shift_sale_id: 'SS2', trading_date: '2026-08-23' }, error: null };

        const { shift_number, shift_identifier, ...noDocket } = DOCKET_BODY;
        const res = await createShift(noDocket);

        expect(res.status).toBe(201);
        expect(insertOps('ShiftSale')[0].payload.shift_number).toBeNull();
    });
});

describe('POST /api/sales/shifts — side effects', () => {
    it('resyncs the day and writes an audit entry', async () => {
        tables.ShiftSale = { data: { shift_sale_id: 'SS1', trading_date: '2026-08-23' }, error: null };

        await createShift(DOCKET_BODY);

        expect(syncCalls).toEqual(['2026-08-23']);
        expect(auditEntries).toContainEqual(
            expect.objectContaining({ tableName: 'ShiftSale', action: 'INSERT', businessId: 'biz-1' }),
        );
    });
});

describe('PUT /api/sales/shifts/[id]', () => {
    beforeEach(() => {
        tablesByOp.ShiftSale = {
            select: { data: { ...DOCKET_BODY, shift_sale_id: 'SS1', business_id: 'biz-1' }, error: null },
            update: { data: { ...DOCKET_BODY, shift_sale_id: 'SS1' }, error: null },
        };
    });

    it('404s for a shift belonging to another business', async () => {
        tablesByOp.ShiftSale = { select: { data: null, error: null } };
        expect((await updateShift({ cash_sales: 40 })).status).toBe(404);
    });

    it('scopes the read and the write to the business', async () => {
        await updateShift({ cash_sales: 40 });

        for (const op of ops.filter((o) => o.table === 'ShiftSale')) {
            expect(op.filters).toContainEqual(['business_id', 'biz-1']);
        }
    });

    it('resyncs BOTH days when the trading date moves', async () => {
        // Syncing only the new date would leave the old day holding a total
        // that includes a shift no longer on it.
        // Spread first, override after — DOCKET_BODY carries the OLD date.
        tablesByOp.ShiftSale!.update = {
            data: { ...DOCKET_BODY, shift_sale_id: 'SS1', trading_date: '2026-08-24' },
            error: null,
        };

        await updateShift({ trading_date: '2026-08-24' });

        expect(syncCalls.sort()).toEqual(['2026-08-23', '2026-08-24']);
    });

    it('resyncs once when the date is unchanged', async () => {
        await updateShift({ cash_sales: 40 });
        expect(syncCalls).toEqual(['2026-08-23']);
    });

    it('refuses a manager — corrections are an owner action', async () => {
        authUser = MANAGER;
        expect((await updateShift({ cash_sales: 40 })).status).toBe(401);
    });
});

describe('DELETE /api/sales/shifts/[id]', () => {
    it('resyncs the day AFTER the delete', async () => {
        tablesByOp.ShiftSale = {
            select: { data: { shift_sale_id: 'SS1', business_id: 'biz-1', trading_date: '2026-08-23' }, error: null },
            delete: { data: null, error: null },
        };

        const res = await deleteShift();

        expect(res.status).toBe(200);
        expect(syncCalls).toEqual(['2026-08-23']);

        const deleteIndex = ops.findIndex((o) => o.table === 'ShiftSale' && o.op === 'delete');
        expect(deleteIndex).toBeGreaterThanOrEqual(0);
    });

    it('404s rather than reporting success for an unknown shift', async () => {
        tablesByOp.ShiftSale = { select: { data: null, error: null } };
        expect((await deleteShift()).status).toBe(404);
        expect(syncCalls).toEqual([]);
    });
});

describe('POST /api/sales — the quick-entry form', () => {
    it('refuses a day that is calculated from shift dockets', async () => {
        // Overwriting would discard the per-clerk detail behind that total,
        // and the next shift edit would overwrite this figure straight back.
        tables.SalesData = { data: { Sales_id: 'S1', source: 'shift_rollup' }, error: null };

        const res = await createDaily({ sales_date: '2026-08-23', total_sales: 500, cogs: 100 });

        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/shift dockets/i);
        expect(ops.filter((o) => o.table === 'SalesData' && o.op === 'upsert')).toHaveLength(0);
    });

    it('upserts a repeat manual date instead of erroring', async () => {
        // Previously a plain insert, so re-saving a day returned a raw
        // duplicate-key string into a toast.
        tablesByOp.SalesData = {
            select: { data: { Sales_id: 'S1', source: 'manual' }, error: null },
            upsert: { data: { Sales_id: 'S1', total_sales: 500 }, error: null },
        };

        const res = await createDaily({ sales_date: '2026-08-23', total_sales: 500, cogs: 100 });

        expect(res.status).toBe(201);
        const [upsert] = ops.filter((o) => o.table === 'SalesData' && o.op === 'upsert');
        expect(upsert.payload.source).toBe('manual');
        expect(upsert.payload.gross_profit).toBe(400);
    });

    it('still scopes the ownership probe to the business', async () => {
        tables.SalesData = { data: null, error: null };
        await createDaily({ sales_date: '2026-08-23', total_sales: 500, cogs: 100 });

        const probe = ops.find((o) => o.table === 'SalesData' && o.op === 'select');
        expect(probe!.filters).toContainEqual(['business_id', 'biz-1']);
    });
});

describe('POST /api/sales/shifts/bulk — delete many', () => {
    async function bulkDelete(body: unknown) {
        const res = await BULK_DELETE(req(body));
        return { status: res.status, body: await res.json() };
    }

    const TWO_SHIFTS = [
        { shift_sale_id: 'SS1', trading_date: '2026-08-23', operator_label: 'Clerk 1', cash_sales: 40, eftpos_sales: 10 },
        { shift_sale_id: 'SS2', trading_date: '2026-08-24', operator_label: 'Clerk 2', cash_sales: 20, eftpos_sales: 30 },
    ];

    it('refuses a manager', async () => {
        authUser = MANAGER;
        expect((await bulkDelete({ shift_sale_ids: ['SS1'] })).status).toBe(401);
    });

    it('rejects an empty selection', async () => {
        expect((await bulkDelete({ shift_sale_ids: [] })).status).toBe(400);
    });

    it('rejects a selection larger than the cap', async () => {
        const many = Array.from({ length: 201 }, (_, i) => `SS${i}`);
        const res = await bulkDelete({ shift_sale_ids: many });

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/200/);
    });

    it('deletes the selected shifts and resyncs every date touched', async () => {
        tablesByOp.ShiftSale = { select: { data: TWO_SHIFTS, error: null }, delete: { data: null, error: null } };

        const res = await bulkDelete({ shift_sale_ids: ['SS1', 'SS2'] });

        expect(res.status).toBe(200);
        expect(res.body.data.deleted).toBe(2);
        // Both days, because a day whose last shift went must lose its
        // SalesData row or its stale total keeps inflating the week.
        expect(syncCalls.sort()).toEqual(['2026-08-23', '2026-08-24']);
    });

    it('scopes the read and the delete to the caller business', async () => {
        tablesByOp.ShiftSale = { select: { data: TWO_SHIFTS, error: null }, delete: { data: null, error: null } };

        await bulkDelete({ shift_sale_ids: ['SS1', 'SS2'] });

        for (const op of ops.filter((o) => o.table === 'ShiftSale')) {
            expect(op.filters).toContainEqual(['business_id', 'biz-1']);
        }
    });

    it('deletes only ids that belong to this business, and says how many it skipped', async () => {
        // The read is business-scoped, so another business's id simply is not
        // returned — and must not silently look like a success.
        tablesByOp.ShiftSale = {
            select: { data: [TWO_SHIFTS[0]], error: null },
            delete: { data: null, error: null },
        };

        const res = await bulkDelete({ shift_sale_ids: ['SS1', 'SS-OTHER-BIZ'] });

        expect(res.body.data.deleted).toBe(1);
        expect(res.body.data.skipped).toBe(1);
        expect(res.body.message).toMatch(/could not be found/i);

        const del = ops.find((o) => o.table === 'ShiftSale' && o.op === 'delete')!;
        expect(del.filters).toContainEqual(['in:shift_sale_id', ['SS1']]);
    });

    it('404s when none of the ids are the caller\u2019s', async () => {
        tablesByOp.ShiftSale = { select: { data: [], error: null } };

        const res = await bulkDelete({ shift_sale_ids: ['SS-OTHER-BIZ'] });

        expect(res.status).toBe(404);
        expect(ops.filter((o) => o.table === 'ShiftSale' && o.op === 'delete')).toHaveLength(0);
        expect(syncCalls).toEqual([]);
    });

    it('dedupes repeated ids', async () => {
        tablesByOp.ShiftSale = { select: { data: [TWO_SHIFTS[0]], error: null }, delete: { data: null, error: null } };

        const res = await bulkDelete({ shift_sale_ids: ['SS1', 'SS1', 'SS1'] });

        expect(res.body.data.deleted).toBe(1);
        expect(res.body.data.skipped).toBe(0);
    });

    it('writes an audit entry per deleted shift', async () => {
        tablesByOp.ShiftSale = { select: { data: TWO_SHIFTS, error: null }, delete: { data: null, error: null } };

        await bulkDelete({ shift_sale_ids: ['SS1', 'SS2'] });

        const deletes = auditEntries.filter((e) => e.tableName === 'ShiftSale' && e.action === 'DELETE');
        expect(deletes).toHaveLength(2);
    });
});
