import { shiftDateKey } from '@/lib/calendar-period';
import {
    weekdayOfDateKey,
    type GenerationFrequency,
    type TimesheetSettings,
} from '@/lib/timesheet-settings';

/* ============================================
   Timesheet generation schedule — when a run is due and what it covers

   Pure date-key arithmetic, shared by the runner (server) and the settings
   card (browser, to show "next run"). No timezone in here: callers hand in
   the business-local `today` and minutes since midnight, and everything
   below is calendar maths on `YYYY-MM-DD` strings.

   The model: a run on date R covers every day up to and including R − 1.
   A run is DUE when the most recent run date whose time has passed is not
   yet covered by `timesheet_generated_through`. That single rule gives:

   - daily at 02:00 → each morning's first tick past 02:00 covers yesterday;
   - weekly on Monday → Monday's tick covers Tue…Sun of the week before;
   - a Monday the server slept through → Tuesday's first tick still sees
     Monday's run uncovered, and runs (through Monday, since everything up
     to yesterday is generated at once);
   - a manual "Generate now" that already covered the days → not due.
   ============================================ */

export type GenerationSchedule = Pick<
    TimesheetSettings,
    | 'timesheet_auto_generate'
    | 'timesheet_generation_frequency'
    | 'timesheet_generation_day'
    | 'timesheet_generation_hour'
    | 'timesheet_generation_minute'
    | 'timesheet_generation_anchor'
    | 'timesheet_generated_through'
>;

/**
 * The most a single run will generate. A business whose marker is months old
 * (a long outage, or a freshly enabled setting after a long pause) gets the
 * most recent 92 days and a `truncated` flag; older days are left to the
 * Generate dialog, which has the same ceiling.
 */
export const MAX_AUTO_WINDOW_DAYS = 92;

/** With no marker yet, the first run reaches back one period. */
export const FIRST_RUN_SPAN_DAYS: Record<GenerationFrequency, number> = {
    daily: 1,
    weekly: 7,
    fortnightly: 14,
    monthly: 28,
};

/** Signed whole days from `a` to `b` (`b − a`), by calendar parts. */
export function daysBetween(a: string, b: string): number {
    const utc = (key: string) => {
        const [y, m, d] = key.split('-').map(Number);
        return Date.UTC(y, m - 1, d);
    };
    return Math.round((utc(b) - utc(a)) / 86_400_000);
}

function dayOfMonthOf(dateKey: string): number {
    return Number(dateKey.slice(8, 10));
}

/** Whether `dateKey` is a day the schedule fires on (ignoring the hour). */
export function isRunDay(s: GenerationSchedule, dateKey: string): boolean {
    switch (s.timesheet_generation_frequency) {
        case 'daily':
            return true;
        case 'weekly':
            return weekdayOfDateKey(dateKey) === s.timesheet_generation_day;
        case 'fortnightly': {
            if (!s.timesheet_generation_anchor) return false;
            if (weekdayOfDateKey(dateKey) !== s.timesheet_generation_day) return false;
            const gap = daysBetween(s.timesheet_generation_anchor, dateKey);
            return ((gap % 14) + 14) % 14 === 0;
        }
        case 'monthly':
            return dayOfMonthOf(dateKey) === s.timesheet_generation_day;
    }
}

/** Minutes since local midnight at which the run fires. */
export function runMinuteOfDay(s: GenerationSchedule): number {
    return s.timesheet_generation_hour * 60 + s.timesheet_generation_minute;
}

/**
 * The latest run date whose time has already passed, looking back at most a
 * month. `nowMinutes` is minutes since local midnight; today counts only once
 * the run time is reached. `null` when the schedule can never fire
 * (fortnightly without an anchor).
 */
export function latestDueRunDate(s: GenerationSchedule, today: string, nowMinutes: number): string | null {
    let candidate = nowMinutes >= runMinuteOfDay(s) ? today : shiftDateKey(today, -1);
    for (let i = 0; i < 32; i++) {
        if (isRunDay(s, candidate)) return candidate;
        candidate = shiftDateKey(candidate, -1);
    }
    return null;
}

/** The next run date at or after now — today if its time is still ahead. */
export function nextRunDate(s: GenerationSchedule, today: string, nowMinutes: number): string | null {
    let candidate = nowMinutes < runMinuteOfDay(s) ? today : shiftDateKey(today, 1);
    for (let i = 0; i < 32; i++) {
        if (isRunDay(s, candidate)) return candidate;
        candidate = shiftDateKey(candidate, 1);
    }
    return null;
}

export type GenerationWindow = { start: string; end: string; truncated: boolean };

/**
 * The days a run fired on `today` would generate: from the day after the
 * marker (or one period back, on a first run) through yesterday. `null` when
 * yesterday is already covered.
 */
export function generationWindow(s: GenerationSchedule, today: string): GenerationWindow | null {
    const end = shiftDateKey(today, -1);
    const start = s.timesheet_generated_through
        ? shiftDateKey(s.timesheet_generated_through, 1)
        : shiftDateKey(end, -(FIRST_RUN_SPAN_DAYS[s.timesheet_generation_frequency] - 1));
    if (start > end) return null;

    const floor = shiftDateKey(end, -(MAX_AUTO_WINDOW_DAYS - 1));
    return start < floor
        ? { start: floor, end, truncated: true }
        : { start, end, truncated: false };
}

/**
 * Whether the scheduler should run this business now.
 *
 * Due when automatic generation is on, a run date's time has passed, and the
 * days that run is responsible for (through the day before it) are not yet
 * covered by the marker.
 */
export function isGenerationDue(s: GenerationSchedule, today: string, nowMinutes: number): boolean {
    if (!s.timesheet_auto_generate) return false;
    const run = latestDueRunDate(s, today, nowMinutes);
    if (!run) return false;
    const owed = shiftDateKey(run, -1);
    const through = s.timesheet_generated_through;
    return !through || through < owed;
}

/**
 * The first run date to offer when an owner switches to fortnightly: the next
 * occurrence of the chosen weekday, counting today.
 */
export function defaultAnchorFor(day: number, today: string): string {
    let candidate = today;
    for (let i = 0; i < 7; i++) {
        if (weekdayOfDateKey(candidate) === day) return candidate;
        candidate = shiftDateKey(candidate, 1);
    }
    return today;
}

/* ── Wording for the settings card ───────────────────────── */

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "02:30" — always 24-hour, whatever the device locale. */
export function formatRunTime(hour: number, minute = 0): string {
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function ordinal(n: number): string {
    const rem10 = n % 10;
    const rem100 = n % 100;
    if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
    if (rem10 === 1) return `${n}st`;
    if (rem10 === 2) return `${n}nd`;
    if (rem10 === 3) return `${n}rd`;
    return `${n}th`;
}

/** "Every Monday at 02:00", in the owner's own terms. */
export function describeSchedule(s: GenerationSchedule): string {
    const at = `at ${formatRunTime(s.timesheet_generation_hour, s.timesheet_generation_minute)}`;
    switch (s.timesheet_generation_frequency) {
        case 'daily':
            return `Every day ${at}`;
        case 'weekly':
            return `Every ${WEEKDAYS[s.timesheet_generation_day] ?? 'week'} ${at}`;
        case 'fortnightly':
            return `Every second ${WEEKDAYS[s.timesheet_generation_day] ?? 'week'} ${at}`;
        case 'monthly':
            return `On the ${ordinal(s.timesheet_generation_day)} of each month ${at}`;
    }
}
