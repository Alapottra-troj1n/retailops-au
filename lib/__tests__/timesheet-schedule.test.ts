import { describe, it, expect } from 'vitest';
import {
    isRunDay,
    latestDueRunDate,
    nextRunDate,
    generationWindow,
    isGenerationDue,
    defaultAnchorFor,
    describeSchedule,
    formatRunTime,
    daysBetween,
    MAX_AUTO_WINDOW_DAYS,
    type GenerationSchedule,
} from '@/lib/timesheet-schedule';

/**
 * The owner's generation schedule as pure calendar maths. Dates are business-
 * local keys; the runner resolves the timezone before calling any of this.
 *
 * Calendar for reference: 2026-09-21 is a Monday, 2026-09-28 the next one.
 */

const base: GenerationSchedule = {
    timesheet_auto_generate: true,
    timesheet_generation_frequency: 'daily',
    timesheet_generation_day: 1,
    timesheet_generation_hour: 2,
    timesheet_generation_minute: 0,
    timesheet_generation_anchor: null,
    timesheet_generated_through: null,
};
const weekly: GenerationSchedule = { ...base, timesheet_generation_frequency: 'weekly', timesheet_generation_day: 1 };
const fortnightly: GenerationSchedule = {
    ...weekly,
    timesheet_generation_frequency: 'fortnightly',
    timesheet_generation_anchor: '2026-09-21',
};
const monthly: GenerationSchedule = { ...base, timesheet_generation_frequency: 'monthly', timesheet_generation_day: 1 };

describe('isRunDay', () => {
    it('daily: every day', () => {
        expect(isRunDay(base, '2026-09-23')).toBe(true);
    });
    it('weekly: the chosen weekday only', () => {
        expect(isRunDay(weekly, '2026-09-21')).toBe(true);  // Monday
        expect(isRunDay(weekly, '2026-09-22')).toBe(false);
    });
    it('fortnightly: the chosen weekday, every second week from the anchor', () => {
        expect(isRunDay(fortnightly, '2026-09-21')).toBe(true);
        expect(isRunDay(fortnightly, '2026-09-28')).toBe(false);
        expect(isRunDay(fortnightly, '2026-10-05')).toBe(true);
        expect(isRunDay(fortnightly, '2026-09-07')).toBe(true);  // works backwards too
        expect(isRunDay({ ...fortnightly, timesheet_generation_anchor: null }, '2026-09-21')).toBe(false);
    });
    it('monthly: the chosen day of month', () => {
        expect(isRunDay(monthly, '2026-10-01')).toBe(true);
        expect(isRunDay(monthly, '2026-10-02')).toBe(false);
        expect(isRunDay({ ...monthly, timesheet_generation_day: 28 }, '2027-02-28')).toBe(true);
    });
});

describe('latestDueRunDate / nextRunDate', () => {
    it('daily: today once the hour is reached, otherwise yesterday', () => {
        expect(latestDueRunDate(base, '2026-09-25', 2 * 60)).toBe('2026-09-25');
        expect(latestDueRunDate(base, '2026-09-25', 1 * 60)).toBe('2026-09-24');
        expect(nextRunDate(base, '2026-09-25', 1 * 60)).toBe('2026-09-25');
        expect(nextRunDate(base, '2026-09-25', 2 * 60)).toBe('2026-09-26');
    });
    it('weekly: the most recent Monday whose hour has passed', () => {
        expect(latestDueRunDate(weekly, '2026-09-25', 10 * 60)).toBe('2026-09-21');  // Friday → last Monday
        expect(latestDueRunDate(weekly, '2026-09-21', 1 * 60)).toBe('2026-09-14');   // Monday before 02:00 → previous Monday
        expect(latestDueRunDate(weekly, '2026-09-21', 2 * 60)).toBe('2026-09-21');
        expect(nextRunDate(weekly, '2026-09-25', 10 * 60)).toBe('2026-09-28');
    });
    it('fortnightly: skips the off week', () => {
        expect(latestDueRunDate(fortnightly, '2026-09-30', 10 * 60)).toBe('2026-09-21');
        expect(nextRunDate(fortnightly, '2026-09-30', 10 * 60)).toBe('2026-10-05');
        expect(nextRunDate({ ...fortnightly, timesheet_generation_anchor: null }, '2026-09-30', 10 * 60)).toBeNull();
    });
    it('monthly: the 1st, across the month boundary', () => {
        expect(latestDueRunDate(monthly, '2026-09-30', 10 * 60)).toBe('2026-09-01');
        expect(nextRunDate(monthly, '2026-09-30', 10 * 60)).toBe('2026-10-01');
    });
});

describe('generationWindow', () => {
    it('continues from the day after the marker, through yesterday', () => {
        expect(generationWindow({ ...weekly, timesheet_generated_through: '2026-09-20' }, '2026-09-28'))
            .toEqual({ start: '2026-09-21', end: '2026-09-27', truncated: false });
    });
    it('first run: reaches back one period', () => {
        expect(generationWindow(base, '2026-09-25')).toEqual({ start: '2026-09-24', end: '2026-09-24', truncated: false });
        expect(generationWindow(weekly, '2026-09-28')).toEqual({ start: '2026-09-21', end: '2026-09-27', truncated: false });
        expect(generationWindow(monthly, '2026-10-01')).toEqual({ start: '2026-09-03', end: '2026-09-30', truncated: false });
    });
    it('nothing to do when yesterday is already covered', () => {
        expect(generationWindow({ ...base, timesheet_generated_through: '2026-09-24' }, '2026-09-25')).toBeNull();
        expect(generationWindow({ ...base, timesheet_generated_through: '2026-09-25' }, '2026-09-25')).toBeNull();
    });
    it(`caps a long catch-up at ${MAX_AUTO_WINDOW_DAYS} days and says so`, () => {
        const w = generationWindow({ ...base, timesheet_generated_through: '2026-01-01' }, '2026-09-25');
        expect(w?.end).toBe('2026-09-24');
        expect(w?.truncated).toBe(true);
        expect(daysBetween(w!.start, w!.end) + 1).toBe(MAX_AUTO_WINDOW_DAYS);
    });
});

describe('isGenerationDue', () => {
    it('daily: due after the hour until yesterday is covered, then not again that day', () => {
        expect(isGenerationDue(base, '2026-09-25', 1 * 60)).toBe(true);  // first ever run: owed 09-23, no marker
        expect(isGenerationDue({ ...base, timesheet_generated_through: '2026-09-23' }, '2026-09-25', 1 * 60)).toBe(false);
        expect(isGenerationDue({ ...base, timesheet_generated_through: '2026-09-23' }, '2026-09-25', 2 * 60)).toBe(true);
        expect(isGenerationDue({ ...base, timesheet_generated_through: '2026-09-24' }, '2026-09-25', 9 * 60)).toBe(false);
    });
    it('weekly: only once the Monday run is owed, not every day in between', () => {
        const s = { ...weekly, timesheet_generated_through: '2026-09-20' };
        expect(isGenerationDue(s, '2026-09-23', 10 * 60)).toBe(false); // Wednesday: last run (Mon 21) owed through Sun 20 — covered
        expect(isGenerationDue(s, '2026-09-28', 1 * 60)).toBe(false);  // Monday, before the hour
        expect(isGenerationDue(s, '2026-09-28', 2 * 60)).toBe(true);   // Monday at 02:00: owed through Sun 27
    });
    it('a missed Monday run is picked up on Tuesday', () => {
        const s = { ...weekly, timesheet_generated_through: '2026-09-20' };
        expect(isGenerationDue(s, '2026-09-29', 5 * 60)).toBe(true);
        // and once it has run (through yesterday = Mon 28), it is quiet until next Monday
        expect(isGenerationDue({ ...s, timesheet_generated_through: '2026-09-28' }, '2026-09-30', 5 * 60)).toBe(false);
        expect(isGenerationDue({ ...s, timesheet_generated_through: '2026-09-28' }, '2026-10-05', 2 * 60)).toBe(true);
    });
    it('a manual Generate now that already covered the days makes the run not due', () => {
        expect(isGenerationDue({ ...weekly, timesheet_generated_through: '2026-09-27' }, '2026-09-28', 2 * 60)).toBe(false);
    });
    it('never due when switched off, or fortnightly without an anchor', () => {
        expect(isGenerationDue({ ...base, timesheet_auto_generate: false }, '2026-09-25', 9 * 60)).toBe(false);
        expect(isGenerationDue({ ...fortnightly, timesheet_generation_anchor: null }, '2026-09-21', 9 * 60)).toBe(false);
    });
});

describe('defaultAnchorFor / describeSchedule', () => {
    it('offers the next occurrence of the weekday, counting today', () => {
        expect(defaultAnchorFor(1, '2026-09-21')).toBe('2026-09-21');
        expect(defaultAnchorFor(1, '2026-09-22')).toBe('2026-09-28');
        expect(defaultAnchorFor(0, '2026-09-22')).toBe('2026-09-27');
    });
    it('describes each frequency in plain words', () => {
        expect(describeSchedule(base)).toBe('Every day at 02:00');
        expect(describeSchedule(weekly)).toBe('Every Monday at 02:00');
        expect(describeSchedule(fortnightly)).toBe('Every second Monday at 02:00');
        expect(describeSchedule({ ...monthly, timesheet_generation_day: 22, timesheet_generation_hour: 6 }))
            .toBe('On the 22nd of each month at 06:00');
        expect(describeSchedule({ ...monthly, timesheet_generation_day: 3 })).toBe('On the 3rd of each month at 02:00');
        expect(describeSchedule({ ...monthly, timesheet_generation_day: 11 })).toBe('On the 11th of each month at 02:00');
    });
});

describe('minutes — the run time is HH:MM, not an hour', () => {
    // Marker covers the 23rd, so the 24th's run is settled and only today's is in question.
    const half = { ...base, timesheet_generation_hour: 2, timesheet_generation_minute: 30, timesheet_generated_through: '2026-09-23' };

    it('is not due a minute before, and due from the minute itself', () => {
        expect(isGenerationDue(half, '2026-09-25', 2 * 60 + 29)).toBe(false);
        expect(isGenerationDue(half, '2026-09-25', 2 * 60 + 30)).toBe(true);
    });

    it('next run is today until the minute passes, then tomorrow', () => {
        expect(nextRunDate(half, '2026-09-25', 2 * 60 + 29)).toBe('2026-09-25');
        expect(nextRunDate(half, '2026-09-25', 2 * 60 + 30)).toBe('2026-09-26');
    });

    it('prints 24-hour HH:MM', () => {
        expect(formatRunTime(2, 30)).toBe('02:30');
        expect(formatRunTime(14, 5)).toBe('14:05');
        expect(formatRunTime(0)).toBe('00:00');
        expect(describeSchedule(half)).toBe('Every day at 02:30');
    });
});
