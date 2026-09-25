/**
 * Automatically detects the shift type based on the start time.
 * Logic:
 * - Night: 00:00 - 04:59, 21:00 - 23:59
 * - Morning: 05:00 - 07:59 (early start)
 * - Day: 08:00 - 11:59 (standard day/office hours)
 * - Afternoon: 12:00 - 16:59
 * - Evening: 17:00 - 20:59
 */
import { createBusinessTimestamp } from './timezone-utils';
export function getShiftTypeFromTime(timeStr: string): string {
    if (!timeStr) return 'morning';

    // Parse HH:mm
    const [hours, minutes] = timeStr.split(':').map(Number);
    const totalMinutes = hours * 60 + (isNaN(minutes) ? 0 : minutes);

    if (totalMinutes < 5 * 60) {
        return 'night'; // 00:00 - 04:59
    } else if (totalMinutes < 8 * 60) {
        return 'morning'; // 05:00 - 07:59
    } else if (totalMinutes < 12 * 60) {
        return 'day'; // 08:00 - 11:59
    } else if (totalMinutes < 17 * 60) {
        return 'afternoon'; // 12:00 - 16:59
    } else if (totalMinutes < 21 * 60) {
        return 'evening'; // 17:00 - 20:59
    } else {
        return 'night'; // 21:00 - 23:59
    }
}

/**
 * Calculates the duration in decimal hours between two 24h time strings (HH:mm).
 * Handles cross-midnight shifts.
 */
export function calculateShiftDuration(start: string, end: string): number {
    if (!start || !end) return 0;

    let [startH, startM] = start.split(':').map(Number);
    let [endH, endM] = end.split(':').map(Number);

    if (isNaN(startH) || isNaN(endH)) return 0;

    // Normalize 24:00 to 24 for math, but handle overflow if needed
    // In our system 24:00 is used as end of day.

    let startMinutes = startH * 60 + (startM || 0);
    let endMinutes = endH * 60 + (endM || 0);

    if (endMinutes <= startMinutes) {
        // Crosses midnight (e.g. 22:00 to 06:00)
        endMinutes += 24 * 60;
    }

    return (endMinutes - startMinutes) / 60;
}

/**
 * Formats a decimal hour duration into a human-readable format like 'XhYm'.
 * Example: 2.75 -> '2h45m', 8 -> '8h'.
 */
export function formatDurationHours(decimalHours: number): string {
    if (isNaN(decimalHours) || decimalHours < 0) return "0h";
    const hrs = Math.floor(decimalHours);
    const mins = Math.round((decimalHours - hrs) * 60);

    if (mins === 0) return `${hrs}h`;
    if (hrs === 0) return `${mins}m`;
    return `${hrs}h${mins}m`;
}

/**
 * Resolves the most appropriate shift for an employee from a list of shifts.
 * Priority:
 * 1. A shift that is currently active (now is between start_time and end_time).
 * 2. The shift whose start time is closest to the current time.
 */
export function resolveActiveOrClosestShift(shifts: any[], timezone: string, now: Date = new Date()): any | null {
    if (!shifts || shifts.length === 0) return null;
    if (shifts.length === 1) return shifts[0];

    const nowMs = now.getTime();
    
    const parse = (isoStr: string) => {
        if (!isoStr) return new Date(0);
        if (isoStr.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(isoStr)) {
            return new Date(isoStr);
        }
        const [datePart, timePart] = isoStr.split('T');
        const hhmm = (timePart || '00:00').substring(0, 5);
        const utcIso = createBusinessTimestamp(datePart, hhmm, timezone);
        return new Date(utcIso);
    };
    
    // 1. Try to find a currently active shift
    const activeShift = shifts.find(shift => {
        const start = parse(shift.start_time).getTime();
        const end = parse(shift.end_time).getTime();
        return nowMs >= start && nowMs <= end;
    });

    if (activeShift) return activeShift;

    // 2. Return the shift closest to the current time
    let closestShift = shifts[0];
    let minDiff = Infinity;

    for (const shift of shifts) {
        const start = parse(shift.start_time).getTime();
        const diff = Math.abs(nowMs - start);
        if (diff < minDiff) {
            minDiff = diff;
            closestShift = shift;
        }
    }

    return closestShift;
}

/** How long a finished shift still counts as the active one for someone yet to clock out. */
export const LATE_CLOCK_OUT_WINDOW_MS = 16 * 60 * 60 * 1000;

/**
 * Which of an employee's shifts the My Shifts checklist treats as active —
 * the one whose tasks are unlocked while they are clocked in.
 *
 * Both shifts pages used to reason: anything ongoing; otherwise, if clocked
 * in and the last shift ended under 16 hours ago, that one (they worked past
 * the end); otherwise the next one. The middle rule only looked backwards.
 * An employee who finished a 22:00–23:00 shift and clocked in again at 00:30
 * for a 01:00 shift was shown the finished shift as active, and the one they
 * were standing in stayed locked until 01:00 ticked over.
 *
 * While clocked in, the nearest shift window now wins: zero distance inside a
 * window, time-until-start ahead, time-since-end behind. A finished shift
 * still counts for 16 hours (the late clock-out case); a coming one counts as
 * soon as it is the closer of the two, which is what clocking in early means.
 * A tie goes to the coming shift. Not clocked in: the next shift, as before.
 *
 * `parse` is the caller's start/end reader, because a roster time is a naive
 * business-local string and only the page knows the business timezone.
 */
export function pickActiveShift<T extends { start_time: string; end_time: string }>(
    shifts: T[],
    now: Date,
    isClockedIn: boolean,
    parse: (iso: string) => Date
): T | undefined {
    const nowMs = now.getTime();
    const windows = shifts.map(s => ({ s, start: parse(s.start_time).getTime(), end: parse(s.end_time).getTime() }));

    const ongoing = windows.filter(w => w.start <= nowMs && nowMs <= w.end).sort((a, b) => a.start - b.start);
    if (ongoing.length > 0) return ongoing[0].s;

    const next = windows.filter(w => w.start > nowMs).sort((a, b) => a.start - b.start)[0];
    if (!isClockedIn) return next?.s;

    const last = windows
        .filter(w => w.end < nowMs && nowMs - w.end < LATE_CLOCK_OUT_WINDOW_MS)
        .sort((a, b) => b.end - a.end)[0];

    if (next && last) return next.start - nowMs <= nowMs - last.end ? next.s : last.s;
    return (last ?? next)?.s;
}
