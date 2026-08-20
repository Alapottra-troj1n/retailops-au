import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Tests for the public holiday sync.
 *
 * WHY THESE EXIST
 *   The upsert declared `onConflict: 'date,state,business_id'` while the only
 *   unique index was `(date, state)`. Postgres rejects an ON CONFLICT list that
 *   matches no unique index (42P10), so every call inserted nothing — and the
 *   caller tested `if (!error)`, so the failure was invisible. Registration
 *   reported success, the cron reported success, and the table sat empty for
 *   seven businesses across five months.
 *
 *   The consequence is not cosmetic. `rateTypeFor` decides 'public Holiday'
 *   purely from whether the date is in this table, and `priceIntervals` then
 *   applies `public_holiday_multiplier` (2.5). No row means the day is paid at
 *   the ordinary rate — a 60% underpayment, applied silently.
 *
 *   So the tests that matter here are not "does it insert". They are: does a
 *   failure REACH the caller, and is the conflict target the one the database
 *   actually has.
 */

type UpsertCall = { rows: any[]; options: any };

let upsertCalls: UpsertCall[] = [];
let upsertResult: { error: { message: string } | null } = { error: null };

vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => ({
        from: () => ({
            upsert: (rows: any[], options: any) => {
                upsertCalls.push({ rows, options });
                return Promise.resolve(upsertResult);
            },
        }),
    }),
}));

import { syncBusinessHolidays, syncHolidaysForBusinesses } from '@/lib/holiday-sync';

/** Two national days and two state-specific ones, mirroring nager.at's shape. */
const NAGER_PAYLOAD = [
    { date: '2026-01-01', localName: "New Year's Day", name: "New Year's Day", counties: null },
    { date: '2026-11-03', localName: 'Melbourne Cup', name: 'Melbourne Cup', counties: ['AU-VIC'] },
    { date: '2026-10-05', localName: 'Labour Day', name: 'Labour Day', counties: ['AU-NSW', 'AU-QLD'] },
    { date: '2026-12-25', localName: 'Christmas Day', name: 'Christmas Day', counties: null },
];

beforeEach(() => {
    upsertCalls = [];
    upsertResult = { error: null };
    vi.stubGlobal('fetch', vi.fn(async () => ({
        ok: true,
        json: async () => NAGER_PAYLOAD,
    })));
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('the conflict target matches the database', () => {
    /**
     * Migration 015 made the key (business_id, date, state). If this string
     * drifts from that index by even one column, Postgres raises 42P10 and every
     * sync silently writes nothing — which is precisely the bug that hid here
     * for five months.
     */
    it('upserts on business_id,date,state', async () => {
        await syncBusinessHolidays('biz-1', 'NSW');

        expect(upsertCalls.length).toBeGreaterThan(0);
        for (const call of upsertCalls) {
            expect(call.options.onConflict).toBe('business_id,date,state');
        }
    });
});

describe('a save failure reaches the caller', () => {
    it('reports the error instead of returning a clean zero', async () => {
        upsertResult = {
            error: {
                message:
                    'there is no unique or exclusion constraint matching the ON CONFLICT specification',
            },
        };

        const { synced, problems } = await syncBusinessHolidays('biz-1', 'NSW');

        expect(synced).toBe(0);
        // The old code returned 0 with NOTHING to distinguish this from a run
        // where there was simply nothing to do.
        expect(problems.length).toBeGreaterThan(0);
        expect(problems.join(' ')).toContain('ON CONFLICT');
    });

    it('reports an unreachable holiday source', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => [] })));

        const { synced, problems } = await syncBusinessHolidays('biz-1', 'NSW');

        expect(synced).toBe(0);
        expect(problems.join(' ')).toMatch(/returned an error/i);
    });

    it('skips a business with no state rather than guessing one', async () => {
        const { problems } = await syncHolidaysForBusinesses([
            { business_id: 'biz-no-state', state: null },
        ]);

        expect(problems.join(' ')).toContain('no state set');
        expect(upsertCalls).toHaveLength(0);
    });
});

describe('state filtering', () => {
    it('gives a NSW business the national days plus NSW ones, and not Melbourne Cup', async () => {
        await syncBusinessHolidays('biz-nsw', 'NSW');

        const names = upsertCalls.flatMap((c) => c.rows).map((r) => r.name);
        expect(names).toContain("New Year's Day");
        expect(names).toContain('Christmas Day');
        expect(names).toContain('Labour Day');
        expect(names).not.toContain('Melbourne Cup');
    });

    it('gives a VIC business Melbourne Cup but not NSW Labour Day', async () => {
        await syncBusinessHolidays('biz-vic', 'VIC');

        const names = upsertCalls.flatMap((c) => c.rows).map((r) => r.name);
        expect(names).toContain('Melbourne Cup');
        expect(names).not.toContain('Labour Day');
    });

    it('marks only the county-less holidays as national', async () => {
        await syncBusinessHolidays('biz-nsw', 'NSW');

        const rows = upsertCalls.flatMap((c) => c.rows);
        const byName = new Map(rows.map((r) => [r.name, r]));
        expect(byName.get("New Year's Day")!.is_national).toBe(true);
        expect(byName.get('Labour Day')!.is_national).toBe(false);
    });
});

describe('one fetch per year, however many businesses', () => {
    /**
     * The cron used to loop businesses and re-fetch per business. Seven
     * businesses over two years is fourteen requests to a free community API for
     * the same two documents.
     */
    it('does not refetch the same year for each business', async () => {
        const businesses = Array.from({ length: 7 }, (_, i) => ({
            business_id: `biz-${i}`,
            state: 'NSW',
        }));

        await syncHolidaysForBusinesses(businesses);

        // Two years, one fetch each.
        expect((globalThis.fetch as any).mock.calls).toHaveLength(2);
    });

    it('writes every business in one upsert per year', async () => {
        const businesses = Array.from({ length: 7 }, (_, i) => ({
            business_id: `biz-${i}`,
            state: 'NSW',
        }));

        await syncHolidaysForBusinesses(businesses);

        expect(upsertCalls).toHaveLength(2);
        const businessIds = new Set(upsertCalls[0].rows.map((r) => r.business_id));
        expect(businessIds.size).toBe(7);
    });
});
