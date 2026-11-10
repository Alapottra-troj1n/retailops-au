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
import {
    addDaysToDate,
    hasShiftEnded,
    hasShiftStarted,
    localDateOf,
    minutesBetweenLocal,
    normalizeLocalTimestamp,
} from './business-time';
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

/**
 * The shift a CLOCK-OUT belongs to: the one the person clocked IN for.
 *
 * resolveActiveOrClosestShift picks by "start time nearest to now", which is
 * wrong at clock-out on a day with two shifts. Finishing 05:00–13:00 at 13:10
 * with a 16:00 shift later, 16:00 is the nearer START, so the clock-out was
 * checked against the EVENING shift — its sales entry and tasks, not yet due —
 * and refused, while the morning entry just submitted was ignored.
 *
 * Here each shift is measured against the clock-in time (else now) as a whole
 * span: 0 inside start–end, otherwise the gap to the nearer edge. Ties go to
 * the earlier shift.
 *
 * @param clockedInAt the open shift's clock-in, as stored (business-local or ISO). Null = use now.
 */
export function resolveClockOutShift(
    shifts: any[],
    timezone: string,
    clockedInAt: string | null | undefined,
    now: Date = new Date(),
): any | null {
    if (!shifts || shifts.length === 0) return null;
    if (shifts.length === 1) return shifts[0];

    const parse = (isoStr: string) => {
        if (!isoStr) return new Date(0);
        if (isoStr.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(isoStr)) return new Date(isoStr);
        const [datePart, timePart] = isoStr.split('T');
        const hhmm = (timePart || '00:00').substring(0, 5);
        return new Date(createBusinessTimestamp(datePart, hhmm, timezone));
    };

    const ref = clockedInAt ? parse(clockedInAt).getTime() : now.getTime();
    let best: any = null;
    let bestGap = Infinity;
    let bestStart = Infinity;
    for (const shift of shifts) {
        const start = parse(shift.start_time).getTime();
        const end = parse(shift.end_time).getTime();
        const gap = ref >= start && ref <= end ? 0 : Math.min(Math.abs(ref - start), Math.abs(ref - end));
        if (gap < bestGap || (gap === bestGap && start < bestStart)) {
            best = shift;
            bestGap = gap;
            bestStart = start;
        }
    }
    return best;
}

/** How long a finished shift still counts as the active one for someone yet to clock out. */
export const LATE_CLOCK_OUT_WINDOW_MS = 16 * 60 * 60 * 1000;

/** How early before its start a shift can already be the active one (clocking in early). */
export const MAX_EARLY_START_MS = 4 * 60 * 60 * 1000;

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
 *
 * `shifts` must be the person's shifts AROUND NOW (see activeShiftWindow), not
 * whatever period the page happens to display: fed next week's grid, "the next
 * shift" was a shift next week and its tasks unlocked (ROSTER_AUDIT 9.6).
 * `maxLeadMs` caps how far ahead a coming shift may start and still count; the
 * pages pass MAX_EARLY_START_MS so a shift tomorrow is never "active" today.
 */
export function pickActiveShift<T extends { start_time: string; end_time: string }>(
    shifts: T[],
    now: Date,
    isClockedIn: boolean,
    parse: (iso: string) => Date,
    options: { maxLeadMs?: number } = {}
): T | undefined {
    const nowMs = now.getTime();
    const windows = shifts.map(s => ({ s, start: parse(s.start_time).getTime(), end: parse(s.end_time).getTime() }));

    const ongoing = windows.filter(w => w.start <= nowMs && nowMs <= w.end).sort((a, b) => a.start - b.start);
    if (ongoing.length > 0) return ongoing[0].s;

    const maxLead = options.maxLeadMs ?? Infinity;
    const next = windows
        .filter(w => w.start > nowMs && w.start - nowMs <= maxLead)
        .sort((a, b) => a.start - b.start)[0];
    if (!isClockedIn) return next?.s;

    const last = windows
        .filter(w => w.end < nowMs && nowMs - w.end < LATE_CLOCK_OUT_WINDOW_MS)
        .sort((a, b) => b.end - a.end)[0];

    if (next && last) return next.start - nowMs <= nowMs - last.end ? next.s : last.s;
    return (last ?? next)?.s;
}

/**
 * A line for the "Shift updated / moved" toast when the edit changed the
 * shift's tasks (type, date or person changed). Null when nothing changed.
 */
export function describeTaskSync(sync: { added: number; removed: number } | null | undefined): string | null {
    if (!sync || (sync.added === 0 && sync.removed === 0)) return null;
    const parts: string[] = [];
    if (sync.added > 0) parts.push(`${sync.added} task${sync.added === 1 ? '' : 's'} added`);
    if (sync.removed > 0) parts.push(`${sync.removed} task${sync.removed === 1 ? '' : 's'} removed`);
    return `Tasks updated to match: ${parts.join(', ')}.`;
}

// ── My Shifts: business-time helpers ─────────────────────────────────────────
// Everything below takes "today" / "now" as business-local strings from
// lib/business-time.ts (businessToday / businessNow), never the browser clock,
// so a phone in another timezone sees the same week, the same "today" and the
// same started/ended answers as the business (ROSTER_AUDIT §6, 9.11).

export type RosterPeriod = 'weekly' | 'fortnightly' | 'monthly';
export type ShiftTimeStatus = 'upcoming' | 'ongoing' | 'completed';

/** Day of week of a "YYYY-MM-DD" date: 0 = Sunday … 6 = Saturday. */
function weekdayOf(date: string): number {
    return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/**
 * The days ("YYYY-MM-DD") the My Shifts grid shows for a period, `offset`
 * periods away from the one containing `today`. Weeks start on Monday; a month
 * runs from the 1st to its last day.
 */
export function rosterPeriodDates(today: string, period: RosterPeriod, offset: number): string[] {
    if (!today) return [];
    if (period === 'monthly') {
        const [y, m] = today.split('-').map(Number);
        const first = new Date(Date.UTC(y, m - 1 + offset, 1));
        const daysInMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
        const firstKey = first.toISOString().slice(0, 10);
        return Array.from({ length: daysInMonth }, (_, i) => addDaysToDate(firstKey, i));
    }
    const length = period === 'fortnightly' ? 14 : 7;
    const monday = addDaysToDate(today, -((weekdayOf(today) + 6) % 7));
    const start = addDaysToDate(monday, offset * length);
    return Array.from({ length }, (_, i) => addDaysToDate(start, i));
}

/**
 * The date range whose shifts decide which shift is active right now:
 * yesterday to tomorrow. Wide enough for an overnight shift that started
 * yesterday, the 16-hour late clock-out window and an early clock-in, and
 * fetched on its own so the displayed grid period never feeds pickActiveShift.
 */
export function activeShiftWindow(today: string): { from: string; to: string } {
    return { from: addDaysToDate(today, -1), to: addDaysToDate(today, 1) };
}

/** Started / ended by the business clock. */
export function shiftTimeStatus(shift: { start_time?: string | null; end_time?: string | null }, nowLocal: string): ShiftTimeStatus {
    if (hasShiftEnded(shift, nowLocal)) return 'completed';
    if (hasShiftStarted(shift, nowLocal)) return 'ongoing';
    return 'upcoming';
}

/**
 * Sort shifts into the three My Shifts tabs by the business clock. Pure and
 * cheap, so the page can re-run it on every clock tick without refetching.
 */
export function classifyShiftsByTime<T extends { start_time: string; end_time: string }>(
    shifts: T[],
    nowLocal: string
): { ongoing: T[]; upcoming: T[]; past: T[] } {
    const byStart = (a: T, b: T) => normalizeLocalTimestamp(a.start_time).localeCompare(normalizeLocalTimestamp(b.start_time));
    const ongoing: T[] = [];
    const upcoming: T[] = [];
    const past: T[] = [];
    if (!nowLocal) return { ongoing, upcoming, past };
    for (const s of shifts) {
        const status = shiftTimeStatus(s, nowLocal);
        if (status === 'ongoing') ongoing.push(s);
        else if (status === 'upcoming') upcoming.push(s);
        else past.push(s);
    }
    ongoing.sort(byStart);
    upcoming.sort(byStart);
    past.sort((a, b) => normalizeLocalTimestamp(b.end_time).localeCompare(normalizeLocalTimestamp(a.end_time)));
    return { ongoing, upcoming, past };
}

/**
 * The three My Shifts tabs from every list the page holds (2026-11-10).
 *
 * `lists` are merged by shift_id, later lists winning. Pass the active-window
 * shifts (yesterday to tomorrow, refetched every minute) FIRST: the tab
 * queries can be stale, and a shift that passed its end with the page open
 * used to drop out of "ongoing" before the stale "history" had it, so it
 * vanished, and the top of History was yesterday's identical shift, whose
 * sales were closed.
 *
 * While clocked in, the shift being worked (`activeShift`) stays under
 * Ongoing after its end time: the person is still closing up and entering
 * sales, and must find it where they left it.
 */
export function sortMyShiftTabs<T extends { shift_id?: string | number; start_time: string; end_time: string }>(
    lists: T[][],
    nowLocal: string,
    activeShift: { shift_id?: string | number } | null | undefined,
    isClockedIn: boolean
): { ongoing: T[]; upcoming: T[]; past: T[] } {
    const byId = new Map<string, T>();
    for (const list of lists) for (const s of list) if (s?.shift_id) byId.set(String(s.shift_id), s);
    const sorted = classifyShiftsByTime(Array.from(byId.values()), nowLocal);
    if (!isClockedIn || !activeShift?.shift_id) return sorted;
    const id = String(activeShift.shift_id);
    const overrun = sorted.past.find((s) => String(s.shift_id) === id);
    if (!overrun) return sorted;
    return {
        ongoing: [overrun, ...sorted.ongoing],
        upcoming: sorted.upcoming,
        past: sorted.past.filter((s) => String(s.shift_id) !== id),
    };
}

/** How far through the shift the business clock is, 0–100. */
export function shiftProgressPercent(shift: { start_time: string; end_time: string }, nowLocal: string): number {
    const total = minutesBetweenLocal(shift.start_time, shift.end_time);
    if (!nowLocal || total <= 0) return 0;
    const elapsed = minutesBetweenLocal(shift.start_time, nowLocal);
    return Math.min(100, Math.max(0, (elapsed / total) * 100));
}

/**
 * The grid period that matches the person's roster length, for the first
 * load only — once they pick a period themselves it is theirs (9.7).
 */
export function detectRosterPeriod(roster: { start_date?: string | null; end_date?: string | null } | null | undefined): RosterPeriod | null {
    if (!roster?.start_date || !roster?.end_date) return null;
    const days = Math.round(
        (Date.parse(`${localDateOf(roster.end_date)}T00:00:00Z`) - Date.parse(`${localDateOf(roster.start_date)}T00:00:00Z`)) / 86_400_000
    ) + 1;
    if (!Number.isFinite(days) || days <= 0) return null;
    if (days > 20) return 'monthly';
    if (days > 10) return 'fortnightly';
    return 'weekly';
}

/**
 * A stored shift date or timestamp as a calendar date, e.g. "Mon, 6 Oct".
 * Formats the DATE PART only (read as UTC and printed as UTC), so neither the
 * viewer's timezone nor a naive-string parse can move it to another day.
 */
export function formatShiftDate(
    value: string | null | undefined,
    options: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }
): string {
    const date = localDateOf(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
    return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-AU', { ...options, timeZone: 'UTC' });
}

/** "HH:mm" of a stored shift timestamp, as rostered (business wall-clock). */
export function shiftClock(value: string | null | undefined): string {
    return value ? normalizeLocalTimestamp(value).slice(11, 16) : '';
}

/** Lead time the swap API requires before a shift starts (app/api/shifts/swaps). */
export const SWAP_MIN_LEAD_MINUTES = 120;

/**
 * Why this shift can no longer be swapped, transferred or pooled — or null
 * when it still can. Mirrors the swap API's own checks so the dialog says so
 * up front instead of failing on submit.
 */
export function swapBlockReason(
    shift: { start_time?: string | null; end_time?: string | null } | null | undefined,
    nowLocal: string
): string | null {
    if (!shift?.start_time || !nowLocal) return null;
    if (hasShiftStarted(shift, nowLocal)) {
        return hasShiftEnded(shift, nowLocal)
            ? 'This shift has already finished, so it can no longer be swapped or transferred.'
            : 'This shift has already started, so it can no longer be swapped or transferred.';
    }
    if (minutesBetweenLocal(nowLocal, shift.start_time) < SWAP_MIN_LEAD_MINUTES) {
        return `This shift starts in less than ${SWAP_MIN_LEAD_MINUTES / 60} hours. Swap and transfer requests must be made at least ${SWAP_MIN_LEAD_MINUTES / 60} hours before the start — please speak to your manager.`;
    }
    return null;
}
