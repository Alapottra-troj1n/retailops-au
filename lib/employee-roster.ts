/**
 * One employee's roster and attendance for a date range, day by day.
 *
 * Pure: the API route fetches, this decides. Kept apart so the matching —
 * which shift a clock-in belongs to, and whether it was on time — is tested
 * directly rather than through a mocked request.
 *
 * TIME ZONES, the one trap here
 *   Shift.start_time / end_time are stored WITHOUT a zone: they are the
 *   business's local wall-clock time ("2026-09-24T09:00:00" means 9am in the
 *   venue). AttendanceLog.timestamp IS a real instant (timestamptz). Comparing
 *   the two directly is off by the UTC offset — ten hours in Sydney — so every
 *   clock-in is first converted to the business's local wall-clock time, and
 *   both sides are then compared as local minutes.
 *
 *   Durations are the one exception. Rostered minutes are wall-clock (the
 *   same minutesBetweenLocal the rest of the roster uses), but WORKED minutes
 *   are measured between the two real clock instants: across a daylight-saving
 *   change a 01:30–03:30 local session is one or three real hours, not two.
 */

import { getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';
import { minutesBetweenLocal } from '@/lib/business-time';

/** Minutes after the start before a clock-in counts as late. */
export const LATE_GRACE_MINUTES = 5;
/**
 * How long after a shift ends a missing clock-out still reads as "working"
 * (they may simply be staying back). Past this it is a clock-out that never
 * happened, and says so.
 */
const STILL_WORKING_MINUTES = 240;
/** How early a clock-in may be and still belong to the shift. */
const EARLY_WINDOW_MINUTES = 120;

/** Longest range one request may ask for — a month, plus a little. */
export const MAX_RANGE_DAYS = 62;

export interface RosterShiftRow {
    shift_id: string;
    shift_date: string;
    start_time: string;
    end_time: string;
    shift_type: string | null;
    shift_status: string | null;
    ShiftChecklistItem?: { status: string }[] | null;
}

export interface AttendanceLogRow {
    event_type: string;
    timestamp: string;
}

export type ShiftAttendanceState =
    | 'on_time'     // clocked in within the grace period
    | 'late'        // clocked in after it
    | 'working'     // clocked in, not out yet, and the shift is still going
    | 'no_clock_out' // clocked in, never clocked out, and the shift is long over
    | 'absent'      // published, over, and never clocked in
    | 'not_started' // published, under way now, not clocked in yet
    | 'upcoming'    // published, in the future
    | 'draft';      // not published — nobody is expected to attend it

export interface WorkedSession {
    clock_in: string;          // local "YYYY-MM-DDTHH:mm"
    clock_out: string | null;  // local, null while still clocked in
    worked_minutes: number | null;
}

export interface RosterShift {
    shift_id: string;
    date: string;              // local YYYY-MM-DD
    start: string;             // local "YYYY-MM-DDTHH:mm"
    end: string;
    shift_type: string | null;
    status: 'published' | 'draft';
    rostered_minutes: number;
    tasks: { done: number; total: number };
    attendance: {
        state: ShiftAttendanceState;
        late_minutes: number;
        left_early_minutes: number;
        session: WorkedSession | null;
    };
}

export interface RosterDay {
    date: string;
    shifts: RosterShift[];
    /** Clocked in with no shift to match — worth seeing, easy to miss. */
    unscheduled: WorkedSession[];
}

export interface RosterSummary {
    shifts: number;
    rostered_minutes: number;
    worked_minutes: number;
    late: number;
    absent: number;
}

export interface EmployeeRoster {
    from: string;
    to: string;
    days: RosterDay[];
    summary: RosterSummary;
}

/** "2026-09-24T09:00:00" or a Date-ish string -> local "YYYY-MM-DDTHH:mm". */
function naiveLocal(value: string): string {
    return value.replace(' ', 'T').slice(0, 16);
}

/** Local "YYYY-MM-DDTHH:mm" -> minutes on a common axis. Zone-free by design. */
function toMinutes(local: string): number {
    return Math.round(Date.parse(`${local}:00Z`) / 60000);
}

/** A real instant -> the business's local "YYYY-MM-DDTHH:mm". */
function instantToLocal(iso: string, timezone: string): string {
    return `${getDateInTimezone(iso, timezone)}T${getTimeInTimezone(iso, timezone).slice(0, 5)}`;
}

/** Every date from `from` to `to` inclusive, as YYYY-MM-DD. */
export function datesBetween(from: string, to: string): string[] {
    const out: string[] = [];
    const end = Date.parse(`${to}T00:00:00Z`);
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= end; t += 86_400_000) {
        out.push(new Date(t).toISOString().slice(0, 10));
    }
    return out;
}

/** Validate a requested range. Returns an error message, or null when fine. */
export function validateRange(from: string | null, to: string | null): string | null {
    const iso = /^\d{4}-\d{2}-\d{2}$/;
    if (!from || !to || !iso.test(from) || !iso.test(to)) return 'from and to must be dates (YYYY-MM-DD).';
    if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) return 'from and to must be real dates.';
    if (to < from) return 'to must not be before from.';
    if (datesBetween(from, to).length > MAX_RANGE_DAYS) return `Ask for ${MAX_RANGE_DAYS} days or fewer at a time.`;
    return null;
}

/** Pair CLOCK_IN / CLOCK_OUT events into sessions, in local time. */
export function pairSessions(logs: AttendanceLogRow[], timezone: string): WorkedSession[] {
    const sorted = [...logs].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    const sessions: WorkedSession[] = [];
    let open: WorkedSession | null = null;
    let openedAt = '';

    for (const log of sorted) {
        if (log.event_type === 'CLOCK_IN') {
            if (open) sessions.push(open); // a missing clock-out: keep it, unfinished
            open = { clock_in: instantToLocal(log.timestamp, timezone), clock_out: null, worked_minutes: null };
            openedAt = log.timestamp;
        } else if (log.event_type === 'CLOCK_OUT' && open) {
            open.clock_out = instantToLocal(log.timestamp, timezone);
            // Real elapsed time between the two instants — DST-safe.
            open.worked_minutes = Math.max(0, Math.round((Date.parse(log.timestamp) - Date.parse(openedAt)) / 60000));
            sessions.push(open);
            open = null;
        }
        // Breaks do not change which shift a session belongs to.
    }
    if (open) sessions.push(open);
    return sessions;
}

/**
 * Build the day-by-day roster for [from, to].
 *
 * @param nowLocal  the business's local "YYYY-MM-DDTHH:mm" right now — passed
 *                  in, never read here, so the result is deterministic.
 */
export function buildEmployeeRoster(args: {
    from: string;
    to: string;
    shifts: RosterShiftRow[];
    logs: AttendanceLogRow[];
    timezone: string;
    nowLocal: string;
}): EmployeeRoster {
    const { from, to, timezone, nowLocal } = args;
    const now = toMinutes(nowLocal);
    const sessions = pairSessions(args.logs, timezone);
    const claimed = new Set<WorkedSession>();

    const shifts: RosterShift[] = [...args.shifts]
        .sort((a, b) => naiveLocal(a.start_time).localeCompare(naiveLocal(b.start_time)))
        .map((row) => {
            const start = naiveLocal(row.start_time);
            const end = naiveLocal(row.end_time);
            const startM = toMinutes(start);
            const endM = toMinutes(end);
            const published = row.shift_status === 'published';
            const items = row.ShiftChecklistItem ?? [];

            // The session that belongs to this shift: any unclaimed one that began
            // on the shift's own day, or from two hours before the start up to
            // its end (a shift just after midnight, clocked into the night
            // before). The same rule as the Attendance page's matching.
            //
            // Same-day matters on its own: a 23:00 shift clocked into at 20:18
            // is nearly three hours early, and a window alone called that shift
            // Absent and the clock-in "worked without a shift" — when the person
            // was rostered, came in, and forgot to clock out.
            //
            // Nearest to the start wins, and each session is claimed, so a
            // double shift gets its own session for each half.
            const date = row.shift_date.slice(0, 10);
            const session = sessions
                .filter((s) => {
                    if (claimed.has(s)) return false;
                    const inM = toMinutes(s.clock_in);
                    return s.clock_in.slice(0, 10) === date || (inM >= startM - EARLY_WINDOW_MINUTES && inM <= endM);
                })
                .sort((a, b) => Math.abs(toMinutes(a.clock_in) - startM) - Math.abs(toMinutes(b.clock_in) - startM))[0] ?? null;
            if (session) claimed.add(session);

            let state: ShiftAttendanceState;
            let late = 0;
            let early = 0;
            if (!published) {
                state = 'draft';
            } else if (session) {
                late = Math.max(0, toMinutes(session.clock_in) - startM);
                if (session.clock_out) early = Math.max(0, endM - toMinutes(session.clock_out));
                // Still clocked in wins over late; late_minutes below keeps the lateness.
                state = !session.clock_out
                    ? (now <= endM + STILL_WORKING_MINUTES ? 'working' : 'no_clock_out')
                    : late > LATE_GRACE_MINUTES ? 'late' : 'on_time';
            } else if (endM <= now) {
                state = 'absent';
            } else if (startM <= now) {
                state = 'not_started';
            } else {
                state = 'upcoming';
            }

            return {
                shift_id: row.shift_id,
                date: row.shift_date.slice(0, 10),
                start,
                end,
                shift_type: row.shift_type,
                status: published ? 'published' : 'draft',
                rostered_minutes: Math.max(0, minutesBetweenLocal(start, end)),
                tasks: { done: items.filter((i) => i.status === 'done').length, total: items.length },
                attendance: {
                    state,
                    late_minutes: late > LATE_GRACE_MINUTES ? late : 0,
                    left_early_minutes: early > LATE_GRACE_MINUTES ? early : 0,
                    session,
                },
            };
        });

    const days: RosterDay[] = datesBetween(from, to).map((date) => ({
        date,
        shifts: shifts.filter((s) => s.date === date),
        unscheduled: sessions.filter((s) => !claimed.has(s) && s.clock_in.slice(0, 10) === date),
    }));

    const inRange = days.flatMap((d) => d.shifts);
    const published = inRange.filter((s) => s.status === 'published');
    const worked = [...inRange.map((s) => s.attendance.session), ...days.flatMap((d) => d.unscheduled)]
        .reduce((sum, s) => sum + (s?.worked_minutes ?? 0), 0);

    return {
        from,
        to,
        days,
        summary: {
            shifts: published.length,
            rostered_minutes: published.reduce((sum, s) => sum + s.rostered_minutes, 0),
            worked_minutes: worked,
            // Counted only where a row SAYS late — "20m late", or "Working · 20m
            // late". A shift whose problem is a missing clock-out is counted
            // there instead; counting it as late too gave a summary that no row
            // on screen explained.
            late: published.filter((s) =>
                s.attendance.late_minutes > 0 && (s.attendance.state === 'late' || s.attendance.state === 'working')
            ).length,
            absent: published.filter((s) => s.attendance.state === 'absent').length,
        },
    };
}
