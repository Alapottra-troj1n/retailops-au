import { describe, it, expect, beforeEach } from 'vitest';
import { syncDailySales, syncDailySalesForDates } from '@/lib/sales-rollup';

/**
 * Tests for lib/sales-rollup.ts — the app-code sync that keeps the daily
 * SalesData row in step with the ShiftSale rows beneath it.
 *
 * This module exists instead of a Postgres trigger specifically so that it can
 * be tested here. The three cases that matter are the ones where deleting or
 * moving a shift could silently corrupt a daily total that other parts of the
 * app (dashboard, labour analytics) read as fact.
 *
 * The Supabase client is hand-mocked as a chainable query builder recording
 * every operation, matching lib/__tests__/timesheet-routes.test.ts.
 */

type Result = { data?: unknown; error?: { message: string } | null };
type Op = { table: string; op: string; payload?: any; filters: Array<[string, unknown]> };

let ops: Op[] = [];
let tables: Record<string, Result> = {};

function makeQuery(table: string, result: Result) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: any;
    const record = () => { ops.push({ table, op, payload, filters }); };

    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        upsert: (p: any) => { op = 'upsert'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        order: () => q,
        single: () => { record(); return Promise.resolve(result); },
        maybeSingle: () => { record(); return Promise.resolve(result); },
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => {
            record();
            return Promise.resolve(result).then(res, rej);
        },
    };
    return q;
}

const supabase = {
    from: (t: string) => makeQuery(t, tables[t] ?? { data: [], error: null }),
} as any;

const opsFor = (table: string, op: string) => ops.filter((o) => o.table === table && o.op === op);

beforeEach(() => {
    ops = [];
    tables = {};
});

describe('syncDailySales — with shifts', () => {
    it('sums cash and card across the day into one total', () => {
        tables.ShiftSale = {
            data: [
                { cash_sales: 33.65, eftpos_sales: 372.30 },
                { cash_sales: 20.00, eftpos_sales: 100.00 },
            ],
            error: null,
        };
        tables.SalesData = { data: null, error: null };

        return syncDailySales(supabase, 'biz-1', '2026-08-23').then((result) => {
            expect(result.action).toBe('upserted');
            expect(result.total_sales).toBe(525.95);
            expect(result.shift_count).toBe(2);
        });
    });

    it('marks the day as owned by the rollup', async () => {
        tables.ShiftSale = { data: [{ cash_sales: 10, eftpos_sales: 5 }], error: null };
        tables.SalesData = { data: null, error: null };

        await syncDailySales(supabase, 'biz-1', '2026-08-23');

        const [upsert] = opsFor('SalesData', 'upsert');
        expect(upsert.payload.source).toBe('shift_rollup');
        expect(upsert.payload.business_id).toBe('biz-1');
        expect(upsert.payload.sales_date).toBe('2026-08-23');
        expect(upsert.payload.updated_at).toBeTruthy();
    });

    it('preserves cogs and top_skus, which no shift can supply', async () => {
        // Blanking these would silently destroy the owner's margin data every
        // time a shift was saved.
        tables.ShiftSale = { data: [{ cash_sales: 100, eftpos_sales: 400 }], error: null };
        tables.SalesData = {
            data: { Sales_id: 'S1', total_sales: 0, cogs: 200, top_skus: { milk: 12 }, source: 'shift_rollup' },
            error: null,
        };

        await syncDailySales(supabase, 'biz-1', '2026-08-23');

        const [upsert] = opsFor('SalesData', 'upsert');
        expect(upsert.payload.cogs).toBe(200);
        expect(upsert.payload.top_skus).toEqual({ milk: 12 });
        expect(upsert.payload.gross_profit).toBe(300);
    });

    it('scopes both reads to the business', async () => {
        tables.ShiftSale = { data: [{ cash_sales: 1, eftpos_sales: 1 }], error: null };
        tables.SalesData = { data: null, error: null };

        await syncDailySales(supabase, 'biz-1', '2026-08-23');

        for (const op of ops.filter((o) => o.op === 'select')) {
            expect(op.filters).toContainEqual(['business_id', 'biz-1']);
        }
    });

    it('rounds the total once rather than per shift', async () => {
        tables.ShiftSale = {
            data: Array.from({ length: 10 }, () => ({ cash_sales: 0.1, eftpos_sales: 0 })),
            error: null,
        };
        tables.SalesData = { data: null, error: null };

        const result = await syncDailySales(supabase, 'biz-1', '2026-08-23');
        expect(result.total_sales).toBe(1);
    });
});

describe('syncDailySales — when the last shift goes', () => {
    it('deletes a rollup-owned day so no stale total survives', async () => {
        // The case that makes "delete a mis-keyed shift" safe. Leaving the row
        // would strand a total for shifts that no longer exist and quietly
        // inflate every weekly and monthly figure downstream.
        tables.ShiftSale = { data: [], error: null };
        tables.SalesData = { data: { Sales_id: 'S1', total_sales: 405.95, source: 'shift_rollup' }, error: null };

        const result = await syncDailySales(supabase, 'biz-1', '2026-08-23');

        expect(result.action).toBe('deleted');
        expect(opsFor('SalesData', 'delete')).toHaveLength(1);
        expect(opsFor('SalesData', 'delete')[0].filters).toContainEqual(['business_id', 'biz-1']);
    });

    it('leaves a manually entered day completely alone', async () => {
        // That row belongs to the quick-entry form and is how pre-launch
        // history is backfilled. This module never owned it.
        tables.ShiftSale = { data: [], error: null };
        tables.SalesData = { data: { Sales_id: 'S1', total_sales: 900, source: 'manual' }, error: null };

        const result = await syncDailySales(supabase, 'biz-1', '2026-08-23');

        expect(result.action).toBe('skipped_manual');
        expect(result.total_sales).toBe(900);
        expect(opsFor('SalesData', 'delete')).toHaveLength(0);
        expect(opsFor('SalesData', 'upsert')).toHaveLength(0);
    });

    it('does nothing when there is no row and no shifts', async () => {
        tables.ShiftSale = { data: [], error: null };
        tables.SalesData = { data: null, error: null };

        const result = await syncDailySales(supabase, 'biz-1', '2026-08-23');

        expect(result.action).toBe('noop');
        expect(opsFor('SalesData', 'delete')).toHaveLength(0);
    });
});

describe('syncDailySales — failures surface', () => {
    it('throws rather than silently reporting a zero total', async () => {
        tables.ShiftSale = { data: null, error: { message: 'connection reset' } };

        await expect(syncDailySales(supabase, 'biz-1', '2026-08-23')).rejects.toThrow(/connection reset/);
    });
});

describe('syncDailySalesForDates', () => {
    it('syncs both dates when a shift moves day', async () => {
        // If only the new date were synced, the old day would keep a total
        // that includes a shift no longer on it.
        tables.ShiftSale = { data: [], error: null };
        tables.SalesData = { data: null, error: null };

        const results = await syncDailySalesForDates(supabase, 'biz-1', ['2026-08-23', '2026-08-24']);

        expect(results.map((r) => r.trading_date)).toEqual(['2026-08-23', '2026-08-24']);
    });

    it('dedupes, so an unchanged date costs one sync not two', async () => {
        tables.ShiftSale = { data: [], error: null };
        tables.SalesData = { data: null, error: null };

        const results = await syncDailySalesForDates(supabase, 'biz-1', ['2026-08-23', '2026-08-23']);

        expect(results).toHaveLength(1);
    });

    it('ignores null dates', async () => {
        tables.ShiftSale = { data: [], error: null };
        tables.SalesData = { data: null, error: null };

        const results = await syncDailySalesForDates(supabase, 'biz-1', [null, '2026-08-23', undefined]);

        expect(results).toHaveLength(1);
    });
});
