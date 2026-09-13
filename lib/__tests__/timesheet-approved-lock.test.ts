import { describe, it, expect } from 'vitest';
import { loadApprovedLock, withoutLocked, lockKey, yesterdayIn } from '@/lib/timesheet-approved-lock';

/**
 * The approved-row lock the manual Generate route and the nightly cron share,
 * and the per-business "yesterday" the cron now generates for.
 */

/** A PostgREST-shaped stub whose `.range()` pages through `rows`. */
function client(rows: Array<{ employee_id: string; date: string }>, error: { message: string } | null = null) {
    const calls: Array<[number, number]> = [];
    const q: any = {
        select: () => q, eq: () => q, gte: () => q, lte: () => q, in: () => q,
        range: (from: number, to: number) => {
            calls.push([from, to]);
            if (error) return Promise.resolve({ data: null, error });
            return Promise.resolve({ data: rows.slice(from, to + 1), error: null });
        },
    };
    return { from: () => q, calls };
}

describe('loadApprovedLock', () => {
    it('keys every approved row by employee and date', async () => {
        const c = client([
            { employee_id: 'e1', date: '2026-09-12' },
            { employee_id: 'e2', date: '2026-09-12T00:00:00' },
        ]);
        const r = await loadApprovedLock(c, 'biz', '2026-09-12', '2026-09-12');
        expect(r).toEqual({ locked: new Set(['e1|2026-09-12', 'e2|2026-09-12']) });
    });

    it('pages past the 1000-row cap', async () => {
        const rows = Array.from({ length: 1500 }, (_, i) => ({ employee_id: `e${i}`, date: '2026-09-01' }));
        const c = client(rows);
        const r = await loadApprovedLock(c, 'biz', '2026-09-01', '2026-09-30');
        expect('locked' in r && r.locked.size).toBe(1500);
        expect(c.calls).toEqual([[0, 999], [1000, 1999]]);
    });

    it('returns the read error rather than an empty lock', async () => {
        const c = client([], { message: 'boom' });
        expect(await loadApprovedLock(c, 'biz', '2026-09-12', '2026-09-12')).toEqual({ error: 'boom' });
    });
});

describe('withoutLocked', () => {
    it('drops locked rows and counts them', () => {
        const locked = new Set(['e1|2026-09-12']);
        const rows = [
            { employee_id: 'e1', date: '2026-09-12', x: 1 },
            { employee_id: 'e2', date: '2026-09-12', x: 2 },
        ];
        expect(withoutLocked(rows, locked)).toEqual({ rows: [rows[1]], skippedApproved: 1 });
    });

    it('lockKey trims a timestamp-shaped date to its day', () => {
        // PostgREST returns date columns as strings; a bare date and a
        // timestamp both key to the same day.
        expect(lockKey({ employee_id: 'e', date: '2026-09-12' })).toBe('e|2026-09-12');
        expect(lockKey({ employee_id: 'e', date: '2026-09-12T00:00:00' })).toBe('e|2026-09-12');
    });
});

describe('yesterdayIn', () => {
    it('is the business’s own yesterday, not UTC’s', () => {
        // The cron fires at 16:00 UTC on the 12th — which is 02:00 on the 13th
        // in Sydney. Sydney's yesterday is the 12th; UTC's would be the 11th.
        const cronInstant = new Date('2026-09-12T16:00:00Z');
        expect(yesterdayIn('Australia/Sydney', cronInstant)).toBe('2026-09-12');
        expect(yesterdayIn('Australia/Perth', cronInstant)).toBe('2026-09-12');   // 00:00 on the 13th in Perth
        expect(yesterdayIn('UTC', cronInstant)).toBe('2026-09-11');
    });

    it('falls back to Sydney for a business with no timezone', () => {
        expect(yesterdayIn(null, new Date('2026-09-12T16:00:00Z'))).toBe('2026-09-12');
    });

    it('steps across a month boundary', () => {
        expect(yesterdayIn('Australia/Sydney', new Date('2026-09-30T16:00:00Z'))).toBe('2026-09-30');
        expect(yesterdayIn('Australia/Sydney', new Date('2026-09-30T13:00:00Z'))).toBe('2026-09-29');
    });
});
