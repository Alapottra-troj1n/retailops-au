import { describe, it, expect } from 'vitest';
import {
    roundWorkedMinutes,
    isWithinTolerance,
    calculateSuper,
    validateTimesheetSettings,
    normaliseTimesheetSettings,
    TIMESHEET_SETTINGS_DEFAULTS,
} from '@/lib/timesheet-settings';

/**
 * The pure rules behind the owner's timesheet settings. The engine tests cover
 * how they combine with the roster; these pin the arithmetic on its own.
 */

describe('roundWorkedMinutes', () => {
    it('rounds up to the next block — "5 minutes becomes 10"', () => {
        expect(roundWorkedMinutes(425, 10, 'up')).toBe(430);   // 7h05 → 7h10
        expect(roundWorkedMinutes(433, 10, 'up')).toBe(440);   // 7h13 → 7h20
        expect(roundWorkedMinutes(1, 10, 'up')).toBe(10);
    });

    it('leaves a duration already on the block alone', () => {
        expect(roundWorkedMinutes(420, 10, 'up')).toBe(420);
        expect(roundWorkedMinutes(450, 15, 'up')).toBe(450);
        expect(roundWorkedMinutes(420, 10, 'nearest')).toBe(420);
    });

    it('rounds to nearest when asked, splitting the block', () => {
        expect(roundWorkedMinutes(424, 10, 'nearest')).toBe(420); // 7h04 → 7h00
        expect(roundWorkedMinutes(425, 10, 'nearest')).toBe(430); // 7h05 → 7h10
        expect(roundWorkedMinutes(427, 15, 'nearest')).toBe(420); // 7h07 → 7h00
        expect(roundWorkedMinutes(428, 15, 'nearest')).toBe(435); // 7h08 → 7h15
    });

    it('is a no-op with rounding off', () => {
        expect(roundWorkedMinutes(427, 0, 'up')).toBe(427);
        expect(roundWorkedMinutes(427, -5, 'up')).toBe(427);
    });

    it('never produces a negative duration', () => {
        expect(roundWorkedMinutes(0, 10, 'up')).toBe(0);
        expect(roundWorkedMinutes(-3, 10, 'up')).toBe(0);
    });

    it('survives floating-point hours that are a hair under a block', () => {
        // 8h as 479.99999 minutes must not become 8h10.
        expect(roundWorkedMinutes(479.9999999999, 10, 'up')).toBe(480);
    });
});

describe('isWithinTolerance', () => {
    const at = (hhmm: string) => new Date(`2026-08-06T${hhmm}:00Z`);

    it('accepts an exact match at tolerance 0', () => {
        expect(isWithinTolerance(at('07:00'), at('07:00'), 0)).toBe(true);
    });

    it('rejects a one-minute difference at tolerance 0', () => {
        expect(isWithinTolerance(at('07:01'), at('07:00'), 0)).toBe(false);
    });

    it('is inclusive at the boundary, in both directions', () => {
        expect(isWithinTolerance(at('07:10'), at('07:00'), 10)).toBe(true);
        expect(isWithinTolerance(at('06:50'), at('07:00'), 10)).toBe(true);
        expect(isWithinTolerance(at('07:11'), at('07:00'), 10)).toBe(false);
    });
});

describe('calculateSuper', () => {
    it('is 12% of gross to the cent', () => {
        expect(calculateSuper(1000, 12)).toBe(120);
        expect(calculateSuper(1234.56, 12)).toBe(148.15);
    });

    it('follows the configured rate', () => {
        expect(calculateSuper(1000, 11.5)).toBe(115);
    });

    it('is zero for a zero gross or a zero rate', () => {
        expect(calculateSuper(0, 12)).toBe(0);
        expect(calculateSuper(1000, 0)).toBe(0);
        expect(calculateSuper(-50, 12)).toBe(0);
    });
});

describe('normaliseTimesheetSettings', () => {
    it('fills a missing or empty row with the defaults', () => {
        expect(normaliseTimesheetSettings(null)).toEqual(TIMESHEET_SETTINGS_DEFAULTS);
        expect(normaliseTimesheetSettings({})).toEqual(TIMESHEET_SETTINGS_DEFAULTS);
    });

    it('coerces numeric strings from PostgREST and rejects junk', () => {
        const s = normaliseTimesheetSettings({
            super_rate: '11.5',
            timesheet_grace_minutes: 'nope',
            timesheet_rounding_mode: 'sideways',
            timesheet_auto_approve: 'true',
        });
        expect(s.super_rate).toBe(11.5);
        expect(s.timesheet_grace_minutes).toBe(TIMESHEET_SETTINGS_DEFAULTS.timesheet_grace_minutes);
        expect(s.timesheet_rounding_mode).toBe('up');
        // A string 'true' is not a boolean; the default (off) wins.
        expect(s.timesheet_auto_approve).toBe(false);
    });
});

describe('validateTimesheetSettings', () => {
    it('accepts a valid partial update and ignores unknown keys', () => {
        const r = validateTimesheetSettings({
            timesheet_auto_approve: true,
            timesheet_auto_approve_tolerance_minutes: 10,
            super_rate: 12,
            not_a_setting: 'x',
        });
        expect(r).toEqual({
            updates: { timesheet_auto_approve: true, timesheet_auto_approve_tolerance_minutes: 10, super_rate: 12 },
        });
    });

    it('refuses values outside the migration bounds, in words', () => {
        expect(validateTimesheetSettings({ timesheet_grace_minutes: 31 })).toMatchObject({ error: expect.stringContaining('Grace period') });
        expect(validateTimesheetSettings({ timesheet_grace_minutes: 2.5 })).toMatchObject({ error: expect.stringContaining('whole number') });
        expect(validateTimesheetSettings({ timesheet_rounding_minutes: 7 })).toMatchObject({ error: expect.stringContaining('Rounding') });
        expect(validateTimesheetSettings({ timesheet_rounding_mode: 'down' })).toMatchObject({ error: expect.stringContaining('mode') });
        expect(validateTimesheetSettings({ pay_week_start_day: 7 })).toMatchObject({ error: expect.stringContaining('start day') });
        expect(validateTimesheetSettings({ super_rate: 30 })).toMatchObject({ error: expect.stringContaining('Super rate') });
        expect(validateTimesheetSettings({ timesheet_auto_approve: 'yes' })).toMatchObject({ error: expect.stringContaining('on or off') });
    });

    it('rejects an empty body', () => {
        expect(validateTimesheetSettings({})).toMatchObject({ error: 'No valid settings provided.' });
        expect(validateTimesheetSettings({ nonsense: 1 })).toMatchObject({ error: 'No valid settings provided.' });
    });

    it('stores the super rate to two decimals', () => {
        expect(validateTimesheetSettings({ super_rate: 11.456 })).toEqual({ updates: { super_rate: 11.46 } });
    });
});

describe('validateTimesheetSettings — the generation schedule', () => {
    it('accepts a full daily schedule', () => {
        const r = validateTimesheetSettings({
            timesheet_auto_generate: true,
            timesheet_generation_frequency: 'daily',
            timesheet_generation_day: 1,
            timesheet_generation_hour: 6,
            timesheet_generation_minute: 45,
            timesheet_generation_anchor: null,
        });
        expect(r).toEqual({ updates: {
            timesheet_auto_generate: true,
            timesheet_generation_frequency: 'daily',
            timesheet_generation_day: 1,
            timesheet_generation_hour: 6,
            timesheet_generation_minute: 45,
            timesheet_generation_anchor: null,
        } });
    });

    it('refuses an unknown frequency and an hour off the clock', () => {
        expect(validateTimesheetSettings({ timesheet_generation_frequency: 'hourly' })).toMatchObject({ error: expect.stringContaining('frequency') });
        expect(validateTimesheetSettings({ timesheet_generation_hour: 24 })).toMatchObject({ error: expect.stringContaining('Run hour') });
        expect(validateTimesheetSettings({ timesheet_generation_minute: 60 })).toMatchObject({ error: expect.stringContaining('Run minute') });
    });

    it('bounds the day by the frequency in the same request', () => {
        expect(validateTimesheetSettings({ timesheet_generation_frequency: 'weekly', timesheet_generation_day: 7 }))
            .toMatchObject({ error: expect.stringContaining('between 0 and 6') });
        expect(validateTimesheetSettings({ timesheet_generation_frequency: 'monthly', timesheet_generation_day: 0 }))
            .toMatchObject({ error: expect.stringContaining('between 1 and 28') });
        expect(validateTimesheetSettings({ timesheet_generation_frequency: 'monthly', timesheet_generation_day: 29 }))
            .toMatchObject({ error: expect.stringContaining('between 1 and 28') });
        expect(validateTimesheetSettings({ timesheet_generation_frequency: 'monthly', timesheet_generation_day: 28 }))
            .toMatchObject({ updates: { timesheet_generation_day: 28 } });
    });

    it('fortnightly needs a first run date, on the chosen weekday', () => {
        expect(validateTimesheetSettings({ timesheet_generation_frequency: 'fortnightly', timesheet_generation_day: 1 }))
            .toMatchObject({ error: expect.stringContaining('first run date') });
        expect(validateTimesheetSettings({ timesheet_generation_frequency: 'fortnightly', timesheet_generation_day: 1, timesheet_generation_anchor: null }))
            .toMatchObject({ error: expect.stringContaining('first run date') });
        // 2026-09-22 is a Tuesday.
        expect(validateTimesheetSettings({ timesheet_generation_frequency: 'fortnightly', timesheet_generation_day: 1, timesheet_generation_anchor: '2026-09-22' }))
            .toMatchObject({ error: expect.stringContaining('Monday') });
        expect(validateTimesheetSettings({ timesheet_generation_frequency: 'fortnightly', timesheet_generation_day: 1, timesheet_generation_anchor: '2026-09-21' }))
            .toMatchObject({ updates: { timesheet_generation_anchor: '2026-09-21' } });
        expect(validateTimesheetSettings({ timesheet_generation_anchor: 'next monday' }))
            .toMatchObject({ error: expect.stringContaining('YYYY-MM-DD') });
    });

    it('the last-generated marker is the system\'s, not the owner\'s', () => {
        expect(validateTimesheetSettings({ timesheet_generated_through: '2026-01-01' }))
            .toMatchObject({ error: expect.stringContaining('set by the system') });
    });
});

describe('normaliseTimesheetSettings — the generation schedule', () => {
    it('defaults reproduce the historical nightly run', () => {
        const s = normaliseTimesheetSettings(null);
        expect(s.timesheet_auto_generate).toBe(true);
        expect(s.timesheet_generation_frequency).toBe('daily');
        expect(s.timesheet_generation_hour).toBe(2);
        expect(s.timesheet_generation_anchor).toBeNull();
        expect(s.timesheet_generated_through).toBeNull();
    });

    it('takes date columns as keys and drops junk', () => {
        const s = normaliseTimesheetSettings({
            timesheet_generation_frequency: 'weekly',
            timesheet_generated_through: '2026-09-24',
            timesheet_generation_anchor: 'soon',
        });
        expect(s.timesheet_generation_frequency).toBe('weekly');
        expect(s.timesheet_generated_through).toBe('2026-09-24');
        expect(s.timesheet_generation_anchor).toBeNull();
        expect(normaliseTimesheetSettings({ timesheet_generation_frequency: 'never' }).timesheet_generation_frequency)
            .toBe(TIMESHEET_SETTINGS_DEFAULTS.timesheet_generation_frequency);
    });
});
