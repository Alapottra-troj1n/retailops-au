import { describe, it, expect } from 'vitest';
import { whenLabel, dayLabel } from '@/lib/relative-when';

/** Labels are relative to the device's own day; `now` is injected. */
const NOW = new Date(2026, 8, 26, 14, 0, 0); // Sat 26 Sep 2026, 14:00 local

describe('whenLabel', () => {
    it('names today and yesterday with the time', () => {
        expect(whenLabel(new Date(2026, 8, 26, 21, 43).toISOString(), NOW)).toBe('Today 21:43');
        expect(whenLabel(new Date(2026, 8, 25, 9, 5).toISOString(), NOW)).toBe('Yesterday 09:05');
    });

    it('drops the time for older days and adds the year only when it differs', () => {
        expect(whenLabel(new Date(2026, 8, 18, 9, 5).toISOString(), NOW)).toBe('Fri 18 Sept');
        expect(whenLabel(new Date(2025, 11, 31, 9, 5).toISOString(), NOW)).toMatch(/31 Dec 25$/);
    });

    it('is empty for nothing or garbage rather than "Invalid Date"', () => {
        expect(whenLabel(null, NOW)).toBe('');
        expect(whenLabel('not a date', NOW)).toBe('');
    });
});

describe('dayLabel', () => {
    it('gives the day only, never the time', () => {
        expect(dayLabel(new Date(2026, 8, 26, 21, 43).toISOString(), NOW)).toBe('Today');
        expect(dayLabel(new Date(2026, 8, 25, 9, 5).toISOString(), NOW)).toBe('Yesterday');
        expect(dayLabel(new Date(2026, 8, 18, 9, 5).toISOString(), NOW)).toBe('Fri 18 Sept');
        expect(dayLabel(new Date(2025, 11, 31, 9, 5).toISOString(), NOW)).toMatch(/31 Dec 25$/);
        expect(dayLabel(null, NOW)).toBe('');
    });
});
