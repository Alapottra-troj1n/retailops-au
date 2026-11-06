import { describe, it, expect } from 'vitest';
import {
    bucketsFor,
    dayCount,
    grainFor,
    normaliseCustomRange,
    parsePeriod,
    rangeTitle,
    resolveDashboardRange,
    resolvePresetRange,
    stepAnchor,
    trendBuckets,
} from '@/lib/dashboard-period';

// 2026-11-06 is a Friday.
const FRI = '2026-11-06';

describe('resolvePresetRange', () => {
    it('daily is the anchor day', () => {
        expect(resolvePresetRange('daily', FRI)).toEqual({ from: FRI, to: FRI });
    });

    it('weekly is the Monday-start week containing the anchor', () => {
        expect(resolvePresetRange('weekly', FRI)).toEqual({ from: '2026-11-02', to: '2026-11-08' });
    });

    it('weekly follows the pay-week start day', () => {
        // Wednesday start: Fri 6 Nov sits in Wed 4 – Tue 10.
        expect(resolvePresetRange('weekly', FRI, 3)).toEqual({ from: '2026-11-04', to: '2026-11-10' });
        // Sunday start
        expect(resolvePresetRange('weekly', FRI, 0)).toEqual({ from: '2026-11-01', to: '2026-11-07' });
    });

    it('fortnightly is the anchor week and the week before', () => {
        expect(resolvePresetRange('fortnightly', FRI)).toEqual({ from: '2026-10-26', to: '2026-11-08' });
    });

    it('monthly, quarterly and yearly are calendar periods', () => {
        expect(resolvePresetRange('monthly', FRI)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
        expect(resolvePresetRange('monthly', '2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
        expect(resolvePresetRange('quarterly', FRI)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
        expect(resolvePresetRange('quarterly', '2026-01-01')).toEqual({ from: '2026-01-01', to: '2026-03-31' });
        expect(resolvePresetRange('yearly', FRI)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    });

    it('a week spanning a year boundary stays whole', () => {
        expect(resolvePresetRange('weekly', '2027-01-01')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
    });
});

describe('stepAnchor', () => {
    it('steps whole periods', () => {
        expect(stepAnchor('daily', FRI, -1)).toBe('2026-11-05');
        expect(stepAnchor('weekly', FRI, 1)).toBe('2026-11-13');
        expect(stepAnchor('fortnightly', FRI, -1)).toBe('2026-10-23');
        expect(stepAnchor('yearly', FRI, -1)).toBe('2025-11-06');
    });

    it('month steps never skip a short month', () => {
        // From 31 Jan, a naive +1 month lands in March.
        expect(stepAnchor('monthly', '2026-01-31', 1)).toBe('2026-02-01');
        expect(stepAnchor('monthly', '2026-01-15', -1)).toBe('2025-12-01');
        expect(stepAnchor('quarterly', FRI, 1)).toBe('2027-02-01');
    });

    it('yearly from 29 Feb lands on 28 Feb', () => {
        expect(stepAnchor('yearly', '2028-02-29', 1)).toBe('2029-02-28');
    });

    it('stepped fortnights do not overlap', () => {
        const now = resolvePresetRange('fortnightly', FRI);
        const prev = resolvePresetRange('fortnightly', stepAnchor('fortnightly', FRI, -1));
        expect(prev.to < now.from).toBe(true);
        expect(dayCount(prev.from, now.to)).toBe(28);
    });
});

describe('custom ranges', () => {
    it('swaps an inverted pair', () => {
        expect(normaliseCustomRange('2026-11-10', '2026-11-01')).toEqual({ from: '2026-11-01', to: '2026-11-10' });
    });

    it('rejects malformed and impossible dates', () => {
        expect(normaliseCustomRange('2026-02-30', '2026-03-01')).toBeNull();
        expect(normaliseCustomRange('nope', '2026-03-01')).toBeNull();
    });

    it('caps at a year and a day', () => {
        const r = normaliseCustomRange('2020-01-01', '2026-01-01')!;
        expect(dayCount(r.from, r.to)).toBe(366);
    });

    it('falls back to this week when custom dates are missing', () => {
        expect(resolveDashboardRange({ period: 'custom', anchor: FRI })).toEqual({ from: '2026-11-02', to: '2026-11-08' });
    });

    it('parsePeriod defaults to weekly', () => {
        expect(parsePeriod('quarterly')).toBe('quarterly');
        expect(parsePeriod('hourly')).toBe('weekly');
        expect(parsePeriod(null)).toBe('weekly');
    });
});

describe('grain and buckets', () => {
    it('picks the grain the brief asks for', () => {
        const r = { from: '2026-11-01', to: '2026-11-30' };
        expect(grainFor('daily', r)).toBe('day');
        expect(grainFor('weekly', r)).toBe('day');
        expect(grainFor('fortnightly', r)).toBe('day');
        expect(grainFor('monthly', r)).toBe('week');
        expect(grainFor('quarterly', r)).toBe('month');
        expect(grainFor('yearly', r)).toBe('month');
        expect(grainFor('custom', { from: '2026-11-01', to: '2026-11-20' })).toBe('day');
        expect(grainFor('custom', { from: '2026-09-01', to: '2026-11-20' })).toBe('week');
        expect(grainFor('custom', { from: '2026-01-01', to: '2026-11-20' })).toBe('month');
    });

    it('weekly shows all seven days', () => {
        const b = bucketsFor(resolvePresetRange('weekly', FRI), 'day');
        expect(b.map((x) => x.key)).toEqual([
            '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08',
        ]);
        expect(b[0].label).toBe('Mon 2');
    });

    it('monthly shows the weeks of the month, clipped to the month', () => {
        const b = bucketsFor(resolvePresetRange('monthly', FRI), 'week');
        // Nov 2026 starts on a Sunday: Sun 1 alone, then four full weeks, then Mon 30.
        expect(b.map((x) => [x.from, x.to])).toEqual([
            ['2026-11-01', '2026-11-01'],
            ['2026-11-02', '2026-11-08'],
            ['2026-11-09', '2026-11-15'],
            ['2026-11-16', '2026-11-22'],
            ['2026-11-23', '2026-11-29'],
            ['2026-11-30', '2026-11-30'],
        ]);
    });

    it('week bars are labelled by their start date, the range stays in the long label', () => {
        const b = bucketsFor(resolvePresetRange('monthly', FRI), 'week');
        expect(b[1].label).toBe('2 Nov');
        expect(b[1].fullLabel).toContain('2 Nov 2026');
    });

    it('week buckets cover every day of the range exactly once', () => {
        const range = { from: '2026-09-03', to: '2026-11-20' };
        const b = bucketsFor(range, 'week');
        const total = b.reduce((n, x) => n + dayCount(x.from, x.to), 0);
        expect(total).toBe(dayCount(range.from, range.to));
        expect(b[0].from).toBe(range.from);
        expect(b.at(-1)!.to).toBe(range.to);
    });

    it('quarterly and yearly are grouped by month', () => {
        expect(bucketsFor(resolvePresetRange('quarterly', FRI), 'month').map((x) => x.label)).toEqual(['Oct', 'Nov', 'Dec']);
        const y = bucketsFor(resolvePresetRange('yearly', FRI), 'month');
        expect(y).toHaveLength(12);
        expect(y[1]).toMatchObject({ from: '2026-02-01', to: '2026-02-28' });
    });

    it('a partial month says so in its long label', () => {
        const b = bucketsFor({ from: '2026-10-15', to: '2026-11-30' }, 'month');
        expect(b[0].fullLabel).toContain('15–31 Oct');
        expect(b[1].fullLabel).toBe('November 2026');
    });
});

describe('trendBuckets', () => {
    it('12 whole weeks ending with the anchor week', () => {
        const b = trendBuckets('week', FRI, 12);
        expect(b).toHaveLength(12);
        expect(b.at(-1)).toMatchObject({ from: '2026-11-02', to: '2026-11-08' });
        expect(b[0]).toMatchObject({ from: '2026-08-17', to: '2026-08-23' });
    });

    it('12 whole months ending with the anchor month, across a year boundary', () => {
        const b = trendBuckets('month', FRI, 12);
        expect(b).toHaveLength(12);
        expect(b[0].from).toBe('2025-12-01');
        expect(b.at(-1)).toMatchObject({ from: '2026-11-01', to: '2026-11-30' });
    });
});

describe('rangeTitle', () => {
    it('reads naturally per period', () => {
        expect(rangeTitle('weekly', { from: '2026-11-02', to: '2026-11-08' })).toBe('2–8 Nov 2026');
        expect(rangeTitle('fortnightly', { from: '2026-10-26', to: '2026-11-08' })).toBe('26 Oct – 8 Nov 2026');
        expect(rangeTitle('monthly', { from: '2026-11-01', to: '2026-11-30' })).toBe('November 2026');
        expect(rangeTitle('quarterly', { from: '2026-10-01', to: '2026-12-31' })).toBe('Q4 2026 (Oct – Dec)');
        expect(rangeTitle('yearly', { from: '2026-01-01', to: '2026-12-31' })).toBe('2026');
        expect(rangeTitle('custom', { from: '2026-12-28', to: '2027-01-03' })).toBe('28 Dec 2026 – 3 Jan 2027');
    });
});
