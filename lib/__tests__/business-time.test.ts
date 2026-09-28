import { describe, it, expect } from 'vitest';
import { businessNow, buildShiftTimes, moveShiftToDate, hasShiftStarted, hasShiftEnded, normalizeLocalTimestamp, minutesBetweenLocal } from '@/lib/business-time';

describe('business-time', () => {
    it('reads "now" on the business clock, not the server clock', () => {
        // 2026-09-07 23:30 UTC is 09:30 on the 8th in Sydney (AEST, +10).
        expect(businessNow('Australia/Sydney', new Date('2026-09-07T23:30:00Z'))).toBe('2026-09-08T09:30:00');
    });

    it('builds an overnight shift ending the next morning', () => {
        expect(buildShiftTimes('2026-09-07', '22:00', '06:00')).toEqual({
            start_time: '2026-09-07T22:00:00',
            end_time: '2026-09-08T06:00:00',
        });
    });

    it('moves an overnight shift keeping its span', () => {
        expect(moveShiftToDate({ start_time: '2026-09-07T22:00:00', end_time: '2026-09-08T06:00:00' }, '2026-09-10'))
            .toEqual({ shift_date: '2026-09-10', start_time: '2026-09-10T22:00:00', end_time: '2026-09-11T06:00:00' });
    });

    it('compares started/ended on local wall-clock strings', () => {
        const shift = { start_time: '2026-09-08 09:00:00', end_time: '2026-09-08T17:00:00' };
        expect(hasShiftStarted(shift, '2026-09-08T08:59:00')).toBe(false);
        expect(hasShiftStarted(shift, '2026-09-08T09:00:00')).toBe(true);
        expect(hasShiftEnded(shift, '2026-09-08T16:59:00')).toBe(false);
        expect(hasShiftEnded(shift, '2026-09-08T17:00:00')).toBe(true);
    });

    it('normalises stored formats', () => {
        expect(normalizeLocalTimestamp('2026-09-08 9:05')).toBe('2026-09-08T09:05:00');
        expect(normalizeLocalTimestamp('2026-09-08T09:05:00.000Z')).toBe('2026-09-08T09:05:00');
    });

    it('measures wall-clock minutes the same across a DST change', () => {
        // Sydney clocks go forward on 2026-10-04; rostered 8h stays 8h.
        expect(minutesBetweenLocal('2026-10-03T22:00:00', '2026-10-04T06:00:00')).toBe(480);
    });
});
