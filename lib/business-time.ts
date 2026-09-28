/**
 * Business wall-clock time for roster rules.
 *
 * Shift.start_time / end_time / shift_date are `timestamp without time zone`
 * holding the BUSINESS's local wall-clock time ("2026-09-07T09:00:00" means
 * 9am in the business's own timezone). They must never go through
 * `new Date(naive)`: on a UTC server that reads 9am as 9am UTC — about ten
 * hours off for an Australian business — and in a browser it uses the
 * viewer's own timezone. See ROSTER_AUDIT.md §6.
 *
 * Every "has this shift started / ended / is it in the past / what is today"
 * question goes through here instead, server and browser alike. Comparisons
 * are plain string comparisons of zero-padded local timestamps, which order
 * correctly.
 */
import { getDateInTimezone, getTimeInTimezone, resolveTimezone } from './timezone-utils';

/** "YYYY-MM-DDTHH:mm:ss" in the business's timezone, right now. */
export function businessNow(timezone: string | null | undefined, now: Date = new Date()): string {
    const tz = resolveTimezone(timezone);
    const iso = now.toISOString();
    return `${getDateInTimezone(iso, tz)}T${getTimeInTimezone(iso, tz)}:00`;
}

/** "YYYY-MM-DD" in the business's timezone, right now. */
export function businessToday(timezone: string | null | undefined, now: Date = new Date()): string {
    return businessNow(timezone, now).slice(0, 10);
}

/**
 * A stored shift timestamp as "YYYY-MM-DDTHH:mm:ss" (accepts a space or 'T',
 * with or without seconds, and ignores any fraction or offset suffix).
 */
export function normalizeLocalTimestamp(value: string | null | undefined): string {
    if (!value) return '';
    const s = String(value).replace(' ', 'T');
    const [date, timeRaw = '00:00:00'] = s.split('T');
    const time = timeRaw.replace(/(Z|[+-]\d{2}:?\d{2})$/, '').split('.')[0];
    const [h = '00', m = '00', sec = '00'] = time.split(':');
    return `${date}T${h.padStart(2, '0')}:${m.padStart(2, '0')}:${sec.padStart(2, '0')}`;
}

/** The date part of a stored shift date/timestamp. */
export function localDateOf(value: string | null | undefined): string {
    return normalizeLocalTimestamp(value).slice(0, 10);
}

/** Has the shift started, by the business's clock? */
export function hasShiftStarted(shift: { start_time?: string | null }, nowLocal: string): boolean {
    return !!shift.start_time && normalizeLocalTimestamp(shift.start_time) <= normalizeLocalTimestamp(nowLocal);
}

/** Has the shift ended, by the business's clock? */
export function hasShiftEnded(shift: { end_time?: string | null }, nowLocal: string): boolean {
    return !!shift.end_time && normalizeLocalTimestamp(shift.end_time) <= normalizeLocalTimestamp(nowLocal);
}

/** Add days to a "YYYY-MM-DD" date (calendar arithmetic, no timezone involved). */
export function addDaysToDate(date: string, days: number): string {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/**
 * Build a shift's start and end timestamps from a date and two "HH:mm" times.
 * An end time at or before the start time means the shift runs past midnight,
 * so the end falls on the next day (22:00 → 06:00 ends the following morning).
 */
export function buildShiftTimes(date: string, startHHmm: string, endHHmm: string): { start_time: string; end_time: string } {
    const start = `${date}T${startHHmm.slice(0, 5)}:00`;
    const endDate = endHHmm.slice(0, 5) <= startHHmm.slice(0, 5) ? addDaysToDate(date, 1) : date;
    return { start_time: start, end_time: `${endDate}T${endHHmm.slice(0, 5)}:00` };
}

/**
 * Move a shift to a new start date keeping its length, including overnight
 * shifts: the end moves by the same number of days as the start.
 */
export function moveShiftToDate(
    shift: { start_time: string; end_time: string },
    newDate: string
): { shift_date: string; start_time: string; end_time: string } {
    const start = normalizeLocalTimestamp(shift.start_time);
    const end = normalizeLocalTimestamp(shift.end_time);
    const startDate = start.slice(0, 10);
    const endDate = end.slice(0, 10);
    const spanDays = Math.round(
        (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000
    );
    return {
        shift_date: newDate,
        start_time: `${newDate}T${start.slice(11)}`,
        end_time: `${addDaysToDate(newDate, spanDays)}T${end.slice(11)}`,
    };
}

/** Minutes between two stored local timestamps (wall-clock, no DST shift). */
export function minutesBetweenLocal(start: string, end: string): number {
    const a = Date.parse(`${normalizeLocalTimestamp(start)}Z`);
    const b = Date.parse(`${normalizeLocalTimestamp(end)}Z`);
    return Math.round((b - a) / 60_000);
}
