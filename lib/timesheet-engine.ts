import { createClient } from '@/lib/supabase/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
    AttendanceLog,
    Shift,
    TimeSheetInsert,
    RateType,
    TimesheetStatus
} from '@/types/database';
import { getDayOfWeekInTimezone, getDateInTimezone, getTimeInTimezone, resolveTimezone, createBusinessTimestamp } from '@/lib/timezone-utils';

import { fetchAllRows as fetchAllPages } from '@/lib/supabase-paginate';
import { resolveRateForDate } from '@/lib/rate-history';
import { formatDecimalHours } from '@/lib/utils';
import {
    loadTimesheetSettings,
    roundWorkedMinutes,
    isWithinTolerance,
    AUTO_APPROVED_FLAG,
    type TimesheetSettings,
} from '@/lib/timesheet-settings';

/**
 * Rows come back from PostgREST as loose JSON — `select('*')` plus embeds — so
 * these name the handful of fields the engine actually reads rather than
 * pretending to a full row type.
 */
type Row = Record<string, unknown>;
type EmployeeRow = {
    employee_id: string;
    business_id: string;
    /** Absent on old fixtures; treated as active. */
    status?: string | null;
    /** Deactivation date for an inactive employee (the soft-delete route sets it). */
    end_date?: string | null;
    Business?: { timezone: string | null } | { timezone: string | null }[];
    EmployeeRateHistory?: Array<{
        weekday_rate: number; saturday_multiplier?: number; sunday_multiplier?: number;
        public_holiday_multiplier?: number; evening_rate?: number;
        evening_start_time?: number | null; evening_end_time?: number | null;
    }>;
};
type LeaveRow = {
    employee_id: string;
    start_date: string;
    end_date: string;
    LeaveType?: { name: string | null } | null;
};

/** Shared with the payroll engine — see lib/supabase-paginate.ts for why. */
const fetchAllRows = <T = Row>(buildQuery: () => unknown, label: string) =>
    fetchAllPages<T>(buildQuery, label, 'Timesheet generation failed reading');

/**
 * The core logic for translating Attendance Logs and Rosters into valid Timesheets.
 */
export async function generateTimesheets(
    businessId: string,
    startDate: string, // YYYY-MM-DD
    endDate: string,   // YYYY-MM-DD
    /** One id, or a set of them — the Generate dialog's bulk selection. */
    targetEmployeeId?: string | string[],
    /**
     * The client to read with. Left out, it is the request's cookie-session
     * client, which is right for the manual Generate route: RLS scopes it to
     * the caller's business. The nightly cron has no session, and under RLS
     * every table below returns nothing to it — `Employee` comes back empty,
     * the early return fires, and the cron reports "generated 0" as a
     * success. That is exactly what happened from 17 July: the route was
     * moved to the admin client, but this function kept building its own
     * cookie client, so nothing changed. The cron now passes its admin client.
     */
    client?: SupabaseClient
) {
    const targetIds = typeof targetEmployeeId === 'string'
        ? [targetEmployeeId]
        : (targetEmployeeId ?? []).filter(Boolean);
    const supabase = client ?? await createClient();

    // 1. Fetch Data — select only columns used by processDay()
    //
    // `effective_from` / `effective_to` come along so processDay can pick the rate
    // that applied on the day being generated. Without them it took whichever row
    // the database happened to return first, which after any pay rise is arbitrary.
    // Active AND inactive staff (ROSTER_AUDIT 5.2). Loading `status='active'`
    // only meant someone deactivated on Friday never got timesheets for the
    // Monday–Thursday they worked, and payroll reads approved timesheets only —
    // their final days were simply not paid. Inactive staff are narrowed below
    // to days up to their deactivation (`end_date`) on which they actually
    // clocked something. 'invited' staff have never worked and stay excluded.
    const loadedEmployees = await fetchAllRows<EmployeeRow>(() => {
        const q = supabase
            .from('Employee')
            .select(`
                employee_id,
                business_id,
                status,
                end_date,
                Business:business_id(timezone),
                EmployeeRateHistory(weekday_rate, saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_rate, evening_start_time, evening_end_time, effective_from, effective_to)
            `)
            .eq('business_id', businessId)
            .in('status', ['active', 'inactive']);

        // Only narrow when someone was asked for. The previous form ran
        // `neq 'null'` otherwise — comparing a uuid column against the literal
        // string 'null', which happens to work but is not a filter anyone intended.
        return targetIds.length > 0 ? q.in('employee_id', targetIds) : q;
    }, 'employees');

    // An inactive employee whose deactivation predates the whole range has
    // nothing to generate.
    const employees = loadedEmployees.filter(e =>
        !isInactive(e) || !e.end_date || String(e.end_date).slice(0, 10) >= startDate
    );

    const extendedStart = new Date(startDate);
    extendedStart.setDate(extendedStart.getDate() - 1);
    const extendedStartDate = extendedStart.toISOString().split('T')[0];

    const extendedEnd = new Date(endDate);
    extendedEnd.setDate(extendedEnd.getDate() + 1);
    const extendedEndDate = extendedEnd.toISOString().split('T')[0];

    const logs = await fetchAllRows<AttendanceLog>(() => supabase
        .from('AttendanceLog')
        .select('*')
        .eq('business_id', businessId)
        .gte('timestamp', `${extendedStartDate}T00:00:00Z`)
        .lte('timestamp', `${extendedEndDate}T23:59:59Z`)
        .order('timestamp', { ascending: true }), 'attendance logs');

    // PUBLISHED shifts only (ROSTER_AUDIT 5.1). A draft is a plan nobody was
    // told about: it produced "Absent" rows and rostered hours for shifts that
    // never reached the employee, and disagreed with the attendance page, which
    // has always read published shifts only (lib/attendance-absent.ts). The
    // in-memory filter below repeats the rule for rows that carry a status.
    const rosterShifts = (await fetchAllRows<Shift>(() => supabase
        .from('Shift')
        .select('*')
        .eq('business_id', businessId)
        .eq('shift_status', 'published')
        .gte('shift_date', startDate)
        .lte('shift_date', endDate), 'roster shifts'))
        .filter((s: Shift) => !s.shift_status || s.shift_status === 'published');

    // 2. Fetch Public Holidays
    // We match by date and state
    const holidays = await fetchAllRows<{ date: string }>(() => supabase
        .from('PublicHoliday')
        .select('date')
        .eq('business_id', businessId)
        .gte('date', startDate)
        .lte('date', endDate), 'public holidays');

    const publicHolidays = holidays.map((h: { date: string }) => h.date);

    // The owner's rules for grace, rounding and auto-approval. Read once per
    // run, never per day; falls back to the defaults if the row cannot be read,
    // so a settings problem degrades to the historical behaviour rather than
    // stopping generation.
    const settings = await loadTimesheetSettings(supabase, businessId);

    // 3. Fetch Approved Leave
    //
    // `LeaveType(name)` is embedded so the leave-day row can name the type —
    // "Approved Annual Leave" rather than a bare "On Leave".
    const approvedLeave = await fetchAllRows<LeaveRow>(() => supabase
        .from('LeaveRequest')
        .select('*, LeaveType(name)')
        .eq('business_id', businessId)
        .eq('status', 'approved')
        .lte('start_date', endDate)
        .gte('end_date', startDate), 'approved leave');

    const results: TimeSheetInsert[] = [];

    if (employees.length === 0) return [];

    // 2. Iterate through each day in range
    const start = new Date(startDate);
    const end = new Date(endDate);

    // Resolve the business timezone once. Attendance timestamps are stored in UTC,
    // but shift_date and every payroll-relevant "day" boundary are business-local.
    // Deriving the day from the raw UTC string put a 7am Sydney clock-in on the
    // PREVIOUS day — producing an 'Absent' timesheet for the real shift plus an
    // 'Unscheduled Work' one the day before.
    const firstBusiness = Array.isArray(employees[0]?.Business)
        ? employees[0]?.Business[0]
        : employees[0]?.Business;
    const timezone = resolveTimezone((firstBusiness as { timezone?: string | null } | undefined)?.timezone);

    for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
        const dateStr = d.toISOString().split('T')[0];
        const nextDateStr = getNextDate(dateStr);

        for (const employee of employees) {
            const empId = employee.employee_id;
            const inactive = isInactive(employee);

            // Nothing after the day they were deactivated.
            if (inactive && employee.end_date && dateStr > String(employee.end_date).slice(0, 10)) continue;

            // --- IMPROVED CROSS-MIDNIGHT & STRAY EVENT FILTERING ---
            const empLogs = logs.filter((l: AttendanceLog) => l.employee_id === empId);
            const dayLogs: AttendanceLog[] = [];

            // Primary logs for today, by BUSINESS-LOCAL date
            const primaryLogs = empLogs.filter(
                (l: AttendanceLog) => getDateInTimezone(l.timestamp, timezone) === dateStr
            );
            dayLogs.push(...primaryLogs);

            // If the last log today is a CLOCK_IN or BREAK_START, we need to collect
            // the 'trailing' logs from tomorrow to complete the session.
            const lastLog = dayLogs[dayLogs.length - 1];
            if (lastLog && (lastLog.event_type === 'CLOCK_IN' || lastLog.event_type === 'BREAK_START' || lastLog.event_type === 'BREAK_END')) {
                // Find all logs for this employee tomorrow up until and including the first CLOCK_OUT
                const tomorrowLogs = empLogs.filter(
                    (l: AttendanceLog) => getDateInTimezone(l.timestamp, timezone) === nextDateStr
                );
                for (const tl of tomorrowLogs) {
                    dayLogs.push(tl);
                    if (tl.event_type === 'CLOCK_OUT') break;
                }
            }

            // EVERY published shift of the day, earliest first (5.1). `.find`
            // took whichever came back first, so the second half of a split
            // shift was paid as "Over Rostered Hours" against the first.
            const dayShifts = rosterShifts
                .filter((s: Shift) =>
                    s.employee_id === empId &&
                    String(s.shift_date).slice(0, 10) === dateStr
                )
                .sort((a: Shift, b: Shift) => String(a.start_time).localeCompare(String(b.start_time)));

            // Check if employee is on leave this day. The record itself is kept,
            // not just the boolean — processDay names the leave type on the row.
            const dayLeave = approvedLeave.find((l: LeaveRow) =>
                l.employee_id === empId &&
                dateStr >= String(l.start_date).slice(0, 10) &&
                dateStr <= String(l.end_date).slice(0, 10)
            );

            // Skip if no logs AND no rostered shift AND not on leave
            if (dayLogs.length === 0 && dayShifts.length === 0 && !dayLeave) continue;

            // An inactive employee gets rows only for days they actually
            // clocked: a shift left assigned to them after they left (or a leave
            // record) must not become an "Absent" row for someone who is gone.
            if (inactive && dayLogs.length === 0) continue;

            const timesheet = processDay(
                employee,
                dateStr,
                dayLogs,
                dayShifts,
                publicHolidays,
                timezone,
                settings,
                dayLeave ? { name: dayLeave.LeaveType?.name ?? null } : null
            );
            if (timesheet) results.push(timesheet);
        }
    }

    return results;
}

/** Inactive employees are generated only up to their deactivation (5.2). */
function isInactive(employee: { status?: string | null }): boolean {
    return employee.status === 'inactive';
}

/** One rostered shift, anchored to real instants in the business's timezone. */
type RosterWindow = { shift: Shift; start: Date; end: Date };

/** A worked session: a clock-in and its clock-out (null while dangling). */
type Session = { in: Date; out: Date | null };

/**
 * Which rostered shift each worked session belongs to (ROSTER_AUDIT 5.1).
 *
 * With one shift (the common case) every session is that shift's, which is
 * exactly what the engine did before split shifts were supported. With two or
 * more, a session goes to the shift it overlaps most; one that overlaps none
 * goes to the nearest shift. Returns, per window, the indexes of its sessions.
 *
 * Exported for tests.
 */
export function assignSessionsToShifts(
    sessions: Array<{ in: Date; out: Date | null }>,
    windows: Array<{ start: Date; end: Date }>
): number[][] {
    const byWindow: number[][] = windows.map(() => []);
    if (windows.length === 0) return byWindow;

    sessions.forEach((session, i) => {
        if (windows.length === 1) {
            byWindow[0].push(i);
            return;
        }

        const sIn = session.in.getTime();
        // A dangling clock-in is matched on its start alone.
        const sOut = session.out ? session.out.getTime() : sIn;

        let best = 0;
        let bestOverlap = -1;
        let bestGap = Infinity;

        windows.forEach((w, wi) => {
            const ws = w.start.getTime();
            const we = w.end.getTime();
            const overlap = Math.max(0, Math.min(sOut, we) - Math.max(sIn, ws));
            // Distance between the two spans; 0 when they touch or overlap.
            const gap = Math.max(0, ws - sOut, sIn - we);
            const containsPoint = sIn === sOut && sIn >= ws && sIn < we;
            const score = containsPoint ? 1 : overlap;

            if (score > bestOverlap || (score === bestOverlap && score === 0 && gap < bestGap)) {
                best = wi;
                bestOverlap = score;
                bestGap = gap;
            }
        });

        byWindow[best].push(i);
    });

    return byWindow;
}

function processDay(
    employee: { employee_id: string; business_id: string; Business?: { timezone: string | null } | { timezone: string | null }[]; EmployeeRateHistory?: Array<{ weekday_rate: number; saturday_multiplier?: number; sunday_multiplier?: number; public_holiday_multiplier?: number; evening_rate?: number; evening_start_time?: number | null; evening_end_time?: number | null }> },
    date: string,
    logs: AttendanceLog[],
    /**
     * Every PUBLISHED shift the employee holds on `date`. Usually zero or one;
     * a split day has two or more (5.1).
     */
    shifts: Shift[],
    publicHolidays: string[],
    timezone: string,
    settings: TimesheetSettings,
    /** Approved leave covering this day, if any. Used only for the record row. */
    leave?: { name?: string | null } | null
): TimeSheetInsert | null {
    const businessId = employee.business_id;
    const empId = employee.employee_id;

    /**
     * Render an instant as business-local "HH:mm:ss".
     * Previously `.toTimeString()`, which formats in the SERVER's timezone — on a
     * UTC host a 7am Sydney start was stored as "21:00:00".
     */
    const toLocalTime = (d: Date) => `${getTimeInTimezone(d.toISOString(), timezone)}:00`;

    // --- 1. Identify and Pair All Logs ---
    const sortedLogs = [...logs].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    const segments: { in: Date; out: Date }[] = [];
    const breaks: { start: Date; end: Date }[] = [];

    let currentIn: Date | null = null;
    let currentBreakStart: Date | null = null;

    for (const log of sortedLogs) {
        if (log.event_type === 'CLOCK_IN') {
            currentIn = new Date(log.timestamp);
        } else if (log.event_type === 'CLOCK_OUT' && currentIn) {
            segments.push({ in: currentIn, out: new Date(log.timestamp) });
            currentIn = null;
        } else if (log.event_type === 'BREAK_START') {
            currentBreakStart = new Date(log.timestamp);
        } else if (log.event_type === 'BREAK_END' && currentBreakStart) {
            breaks.push({ start: currentBreakStart, end: new Date(log.timestamp) });
            currentBreakStart = null;
        }
    }

    /**
     * Roster times are stored as NAIVE business-local wall-clock strings —
     * `app/owner/roster/page.tsx:2233` writes `${date}T${HH:mm}:00` with no offset.
     * `new Date()` reads those in the SERVER's zone, so on a UTC host an 07:00
     * Sydney start became 07:00Z: ten hours from the instant the employee actually
     * clocked in. That silently broke everything comparing the two —
     * the 5-minute grace snap never fired, every shift was flagged
     * 'Early Clock-in', and an auto-filled clock-out landed ten hours out.
     *
     * Values that carry an explicit offset (or `Z`) are already absolute — the
     * roster copy routes rebuild start_time from stored values, so such rows
     * exist — and must not be re-interpreted.
     *
     * The date part of the stored value is used, so an overnight shift's end is
     * read on its REAL (next) day rather than on the shift date.
     */
    const parseRosterTime = (dateStr: string, timeStr: string | null) => {
        if (!timeStr) return null;
        if (/([Zz]|[+-]\d{2}:?\d{2})$/.test(timeStr)) return new Date(timeStr);

        const [datePart, timePart] = timeStr.includes('T')
            ? [timeStr.slice(0, timeStr.indexOf('T')), timeStr.slice(timeStr.indexOf('T') + 1)]
            : [dateStr, timeStr];

        return new Date(createBusinessTimestamp(datePart || dateStr, timePart.slice(0, 5), timezone));
    };

    const windows: RosterWindow[] = [];
    for (const s of shifts) {
        const start = parseRosterTime(date, s.start_time);
        let end = parseRosterTime(date, s.end_time);
        if (!start || !end) continue;
        // A legacy overnight row whose end was stored on the START date
        // (ROSTER_AUDIT 2.1) reads as ending before it began. Read it as the
        // overnight shift it is rather than as zero rostered hours.
        if (end <= start) {
            const endLocal = getTimeInTimezone(end.toISOString(), timezone);
            end = new Date(createBusinessTimestamp(getNextDate(getDateInTimezone(start.toISOString(), timezone)), endLocal, timezone));
        }
        windows.push({ shift: s, start, end });
    }
    windows.sort((a, b) => a.start.getTime() - b.start.getTime());
    const hasRoster = windows.length > 0;

    // --- Sessions, and which shift each belongs to ---
    //
    // A clock-in with no matching clock-out leaves `currentIn` dangling. It
    // counts as a session of its own when nothing else was completed — `firstIn`
    // used to be derived from completed segments only, so anyone who forgot to
    // clock out fell through to the "no logs at all" branch and was recorded
    // ABSENT on $0. On a split day it also counts when it belongs to a shift
    // that has no completed session (clocked in for the evening half, forgot to
    // clock out); otherwise it is ignored, exactly as before.
    const sessions: Session[] = segments.map(s => ({ in: s.in, out: s.out }));
    if (currentIn) {
        if (segments.length === 0) {
            sessions.push({ in: currentIn, out: null });
        } else if (windows.length > 1) {
            const trial = assignSessionsToShifts([...sessions, { in: currentIn, out: null }], windows);
            const home = trial.findIndex(ix => ix.includes(sessions.length));
            if (home >= 0 && trial[home].length === 1) sessions.push({ in: currentIn, out: null });
        }
    }

    const assigned = assignSessionsToShifts(sessions, windows);

    // --- 2. GRACE PERIOD (Snap to Roster) ---
    //
    // The window is the business's `timesheet_grace_minutes` (default 10). It
    // was a hard-coded 5, which is the value the flag hints in
    // timesheet-flags.tsx still describe in spirit: "more than the grace
    // period" early or late.
    //
    // Applied per rostered shift: the first session of a shift snaps to that
    // shift's start, its last session to that shift's end. With one shift this
    // is the historical "outer edges only" rule.
    const grace = Math.max(0, settings.timesheet_grace_minutes);
    const flags: string[] = [];
    let status: TimesheetStatus = 'pending';
    let approvedAt: string | null = null;

    /** Final (snapped / auto-filled) edges of each session. */
    const finals: Array<{ start: Date; end: Date | null }> = sessions.map(s => ({ start: s.in, end: s.out }));
    /** Every rostered shift that was worked had both edges land on the roster. */
    let allSnapped = hasRoster;
    let missedShifts = 0;
    let autoFilled = false;
    /** Per worked window, for auto-approval. */
    const matchedWindows: Array<{ w: RosterWindow; start: Date; end: Date | null; realOut: boolean }> = [];

    windows.forEach((w, wi) => {
        const idx = assigned[wi];
        if (idx.length === 0) {
            missedShifts++;
            return;
        }
        const firstIdx = idx[0];
        const lastIdx = idx[idx.length - 1];
        const firstIn = sessions[firstIdx].in;
        const lastOut = sessions[lastIdx].out;
        let startSnapped = false;
        let endSnapped = false;

        const inDiff = (firstIn.getTime() - w.start.getTime()) / (1000 * 60);
        if (Math.abs(inDiff) <= grace) {
            finals[firstIdx].start = w.start;
            startSnapped = true;
            // No flag for successful snap (Positive case)
        } else if (inDiff < -grace) {
            flags.push('Early Clock-in');
        } else {
            flags.push('Late Clock-in');
        }

        if (lastOut) {
            const outDiff = (lastOut.getTime() - w.end.getTime()) / (1000 * 60);
            if (Math.abs(outDiff) <= grace) {
                finals[lastIdx].end = w.end;
                endSnapped = true;
                // No flag for successful snap (Positive case)
            } else if (outDiff > grace) {
                flags.push('Late Clock-out');
            } else {
                flags.push('Early Clock-out');
            }
        }

        // Any dangling session in this shift is filled to the shift's end.
        for (const i of idx) {
            if (finals[i].end === null) {
                finals[i].end = w.end;
                autoFilled = true;
            }
        }

        if (!(startSnapped && endSnapped)) allSnapped = false;
        matchedWindows.push({ w, start: finals[firstIdx].start, end: finals[lastIdx].end, realOut: !!lastOut });
    });

    if (autoFilled) flags.push('Auto-filled Clock-out');

    const worked = sessions.length > 0;
    const firstIn: Date | null = worked ? sessions[0].in : null;
    let finalStart: Date | null = worked ? finals[0].start : null;
    let finalEnd: Date | null = worked ? finals[finals.length - 1].end : null;

    if (!hasRoster && finalStart) {
        flags.push('Unscheduled Work');
    }

    if (finalStart && !finalEnd) {
        flags.push('Forgot Clock-out');
        finalEnd = finalStart; // Prevents crash, but zero hours
    }

    // Part of a split day was never worked. Only when something else was, so
    // this is not confused with the whole-day "Absent" row below.
    if (worked && missedShifts > 0) flags.push('Missed Rostered Shift');

    // --- 3. PAID INTERVALS ---
    //
    // Pay follows the intervals actually WORKED, not the span containing them.
    // This was `finalEnd - finalStart`, so someone who clocked out at noon and
    // back in at 15:00 without logging a break was paid for those three hours.
    //
    // Snapping moves only the edges it applies to: each rostered shift's first
    // start and last end. A session with no end at all (no roster to fill it
    // from) is zero hours, flagged 'Forgot Clock-out' above.
    let paidIntervals: Interval[] = finals.map(f => ({ start: f.start, end: f.end ?? f.start }));

    paidIntervals = subtractIntervals(paidIntervals, breaks);

    let actualHours = paidIntervals.reduce((sum, iv) => sum + calculateHours(iv.start, iv.end), 0);

    // --- 3.1 ROUNDING ---
    //
    // Worked time is rounded to the business's block ("5 minutes becomes 10").
    // Not when every worked shift snapped to the roster on both edges: the hours
    // are then the rostered hours by definition, and rounding a 07:00–15:15
    // roster up to 8h20 would pay 5 minutes nobody rostered and flag every such
    // shift Over Roster.
    //
    // The extra minutes are ADDED TO THE LAST PAID INTERVAL rather than to the
    // hours figure alone, so `priceIntervals` below values them at the rate of
    // the time they extend — a 22:55 finish rounded to 23:00 is priced as the
    // evening minutes it is. The stored clock-out stays the real one; the flag
    // says what was added.
    const roundingBlock = settings.timesheet_rounding_minutes;
    const bothSnapped = allSnapped && matchedWindows.length > 0;
    if (roundingBlock > 0 && actualHours > 0 && !bothSnapped && paidIntervals.length > 0) {
        const workedMinutes = actualHours * 60;
        const roundedMinutes = roundWorkedMinutes(workedMinutes, roundingBlock, settings.timesheet_rounding_mode);
        const deltaMinutes = roundedMinutes - workedMinutes;

        if (Math.abs(deltaMinutes) >= 0.01) {
            const last = paidIntervals[paidIntervals.length - 1];
            paidIntervals[paidIntervals.length - 1] = {
                start: last.start,
                end: new Date(last.end.getTime() + deltaMinutes * 60_000),
            };
            actualHours = roundedMinutes / 60;
            flags.push(
                deltaMinutes > 0
                    ? `Rounded up ${Math.round(deltaMinutes)}m`
                    : `Rounded down ${Math.round(-deltaMinutes)}m`
            );
        }
    }

    // Reported as logged, independently of how much of it overlapped work.
    let breakTimeHours = 0;
    for (const brk of breaks) {
        breakTimeHours += calculateHours(brk.start, brk.end);
    }

    // --- 4. AUTO-BREAK DEDUCTION (REMOVED) ---
    // User requested to rely only on manual BREAK_START/END logs.
    /*
    if (actualHours > 5.5 && breaks.length === 0) {
        actualHours -= 0.5;
        flags.push('30m Auto-break deducted');
    }
    */

    // --- 5. OVERTIME & VARIANCE ---
    //
    // Rostered time is the SUM of the day's shifts, so the second half of a
    // split shift is rostered time, not "Over Rostered Hours". The stored
    // rostered_start/_end are the day's outer edges.
    const rosteredHours = windows.reduce((sum, w) => sum + calculateHours(w.start, w.end), 0);
    const rosterStart: Date | null = hasRoster ? windows[0].start : null;
    const rosterEnd: Date | null = hasRoster
        ? windows.reduce((latest, w) => (w.end > latest ? w.end : latest), windows[0].end)
        : null;
    const overtimeHours = Math.max(0, actualHours - rosteredHours);

    if (overtimeHours > 0) {
        // "Over Rostered Hours", not "Overtime". This figure is
        // `actual - rostered` — variance from what the manager planned, NOT hours
        // beyond an ordinary-hours threshold, and it is paid at ordinary rates.
        // Calling it overtime invites someone to read it as an award entitlement
        // it is not. The column name stays; only the wording changes.
        flags.push('Over Rostered Hours');
        // Written as hours and minutes, not a decimal. "0.62h" is a number
        // someone has to convert in their head before it means anything; "37m"
        // is the thing itself.
        if (hasRoster) flags.push(`${formatDecimalHours(overtimeHours)} Over Roster`);
    }

    if (overtimeHours > 0 && !hasRoster) {
        flags.push('Unscheduled Work (Pay All)');
    }

    // --- 6. RATE TYPE & MIDNIGHT SPLITTING ---
    // For now, we calculate based on the START date for the segment
    const rateType = rateTypeFor(finalStart || new Date(date), timezone, publicHolidays);

    // --- 7. GROSS PAY CALCULATION ---
    //
    // Pick the rate that applied on the DAY BEING GENERATED. This used to be
    // `EmployeeRateHistory?.[0]` — whichever row the database returned first, with
    // no ordering clause to make that deterministic. For anyone who has ever had a
    // pay rise that is an arbitrary choice between their old and current rate, and
    // regenerating the same period could produce a different figure each time.
    //
    // Ties break towards the later `effective_from`. If nothing covers the date —
    // a timesheet predating the employee's first recorded rate — fall back to the
    // earliest row rather than paying zero, and flag it so someone looks.
    const resolved = resolveRateForDate(employee.EmployeeRateHistory, date);
    const rates = resolved.rate;

    if (resolved.outsideEffectiveRange) flags.push('Rate Outside Effective Range');

    // No rate on file at all. Without this the timesheet reads $0.00 with nothing
    // to distinguish it from a genuinely unpaid day — which is how 50 of 55 live
    // timesheets came to be worth nothing without anyone noticing. The flag does
    // not invent a rate; it makes the absence impossible to miss.
    if (resolved.missing) flags.push('No Pay Rate Set');
    const hourlyRate = Number(rates?.weekday_rate ?? 0);

    // Pricing itself lives in `priceIntervals`, shared with the timesheet edit
    // route so a corrected set of hours is repriced by the same rules that
    // produced the original figure.
    const {
        grossPay: finalGrossPay,
        eveningHours: eveningHoursTotal,
        daysPaid,
    } = priceIntervals(paidIntervals, rates, timezone, publicHolidays);

    if (daysPaid.length > 1) flags.push('Split Across Days');
    if (eveningHoursTotal > 0) flags.push(`${formatDecimalHours(eveningHoursTotal)} Evening Rate`);

    // If it's a "No Show" — published shift(s) but no attendance at all that day.
    if (!firstIn && hasRoster) {
        return {
            business_id: businessId,
            employee_id: empId,
            date,
            gross_pay: 0,
            hourly_rate: hourlyRate,
            actual_hours: 0,
            rostered_hours: Number(rosteredHours.toFixed(2)),
            status: 'pending',
            flags: 'Absent',
            notes: 'System: Scheduled shift but no attendance logs found.',
            actual_start: null,
            actual_end: null,
            rostered_start: rosterStart ? toLocalTime(rosterStart) : null,
            rostered_end: rosterEnd ? toLocalTime(rosterEnd) : null,
            rate_type: rateType,
            overtime_hours: 0,
            break_hours: 0
        } as TimeSheetInsert;
    }

    // Approved leave, nothing worked. `onLeave` was computed to stop the day
    // being skipped and then never used, so anyone on leave had a BLANK DAY on
    // their timesheet — the one place a person looks to check the week is
    // accounted for.
    //
    // ZERO HOURS AND ZERO PAY, deliberately. Leave is paid by the payroll engine
    // from LeaveRequest, never from a timesheet; this row is a RECORD that the
    // day is accounted for, not a payable line. Giving it hours would pay the
    // same leave twice.
    if (leave && !finalStart && !hasRoster) {
        const leaveName = leave.name?.trim() || 'Leave';

        return {
            business_id: businessId,
            employee_id: empId,
            date,
            gross_pay: 0,
            hourly_rate: hourlyRate,
            actual_hours: 0,
            rostered_hours: 0,
            status: 'pending',
            flags: 'On Leave',
            notes: `System: Approved ${leaveName}. Paid through payroll, not from this timesheet.`,
            actual_start: null,
            actual_end: null,
            rostered_start: null,
            rostered_end: null,
            rate_type: rateType,
            overtime_hours: 0,
            break_hours: 0
        } as TimeSheetInsert;
    }

    if (!finalStart || !finalEnd) return null;

    // --- 8. AUTO-APPROVAL ---
    //
    // Owner-configurable (off by default). A timesheet approves itself when the
    // worked window matches the rostered one within the tolerance — measured
    // AFTER the grace snap, so at tolerance 0 "matches" means "snapped" — and
    // there is nothing on it a person would need to look at: a real clock-in
    // and clock-out (no auto-fill), a rostered shift, and a rate that priced
    // it. The flag is the audit trail: `approved_by` stays null so it is never
    // mistaken for a manager's decision, and the approved-row lock in the
    // generate route protects it from being rewritten on the next run.
    //
    // On a split day EVERY rostered shift must have been worked and matched.
    if (settings.timesheet_auto_approve && hasRoster && missedShifts === 0 && matchedWindows.length === windows.length) {
        const tolerance = Math.max(0, settings.timesheet_auto_approve_tolerance_minutes);
        const blocking = ['No Pay Rate Set', 'Rate Outside Effective Range', 'Auto-filled Clock-out', 'Forgot Clock-out'];
        const matches =
            matchedWindows.every(m =>
                m.realOut && m.end !== null &&
                isWithinTolerance(m.start, m.w.start, tolerance) &&
                isWithinTolerance(m.end, m.w.end, tolerance)
            ) &&
            !flags.some(f => blocking.includes(f));

        if (matches) {
            status = 'approved';
            approvedAt = new Date().toISOString();
            flags.push(AUTO_APPROVED_FLAG);
        }
    }

    return {
        business_id: businessId,
        employee_id: empId,
        date,
        gross_pay: Number(finalGrossPay.toFixed(2)),
        hourly_rate: hourlyRate,
        rate_type: rateType,
        actual_start: toLocalTime(finalStart),
        actual_end: toLocalTime(finalEnd),
        actual_hours: Number(actualHours.toFixed(2)),
        // Business-local, matching the ABSENT branch above. These two disagreed:
        // the same column was written in the server's zone here and the business's
        // zone there, so the format depended on whether the employee turned up.
        rostered_start: rosterStart ? toLocalTime(rosterStart) : null,
        rostered_end: rosterEnd ? toLocalTime(rosterEnd) : null,
        rostered_hours: Number(rosteredHours.toFixed(2)),
        overtime_hours: Number(overtimeHours.toFixed(2)),
        break_hours: Number(breakTimeHours.toFixed(2)),
        status,
        flags: [...new Set(flags)].join(', '), // Dedupe flags
        notes: hasRoster ? 'System: Auto-generated from Roster' : 'System: Unscheduled work session detected',
        approved_by: null,
        approved_at: approvedAt
    };
}

/**
 * A day's published shifts as the timesheet's roster snapshot: the outer
 * edges as business-local "HH:mm:ss" and the SUM of the shifts' lengths —
 * the same figures `processDay` writes. `null` when there is no usable shift.
 *
 * Used by bulk match-roster to pay from the CURRENT roster rather than from a
 * snapshot taken before the shift was edited or removed (ROSTER_AUDIT 5.3).
 */
export function summariseRosteredShifts(
    shifts: Array<Pick<Shift, 'start_time' | 'end_time'>>,
    timezone: string
): { rostered_start: string; rostered_end: string; rostered_hours: number } | null {
    const toInstant = (value: string) => /([Zz]|[+-]\d{2}:?\d{2})$/.test(value)
        ? new Date(value)
        : new Date(createBusinessTimestamp(value.slice(0, 10), value.replace(' ', 'T').slice(11, 16), timezone));

    const windows = shifts
        .filter(s => s.start_time && s.end_time)
        .map(s => {
            const start = toInstant(String(s.start_time));
            let end = toInstant(String(s.end_time));
            if (end <= start) end = new Date(end.getTime() + 24 * 3_600_000); // legacy overnight row
            return { start, end };
        })
        .filter(w => !Number.isNaN(w.start.getTime()) && !Number.isNaN(w.end.getTime()))
        .sort((a, b) => a.start.getTime() - b.start.getTime());

    if (windows.length === 0) return null;

    const hours = windows.reduce((sum, w) => sum + calculateHours(w.start, w.end), 0);
    const latest = windows.reduce((l, w) => (w.end > l ? w.end : l), windows[0].end);
    const local = (d: Date) => `${getTimeInTimezone(d.toISOString(), timezone)}:00`;

    return {
        rostered_start: local(windows[0].start),
        rostered_end: local(latest),
        rostered_hours: Number(hours.toFixed(2)),
    };
}

function calculateHours(start: Date, end: Date): number {
    const diff = end.getTime() - start.getTime();
    return Math.max(0, diff / (1000 * 60 * 60));
}

/** A half-open span of real time. */
export type Interval = { start: Date; end: Date };

/**
 * The pay-rate row in force for a day, as both engines read it.
 * Named here because pricing is now shared rather than private to processDay.
 */
export type PayRates = {
    weekday_rate?: number | null;
    saturday_multiplier?: number | null;
    sunday_multiplier?: number | null;
    public_holiday_multiplier?: number | null;
    evening_rate?: number | null;
    evening_start_time?: number | null;
    evening_end_time?: number | null;
} | null | undefined;

/**
 * Which penalty band a given instant falls in, in the business's timezone.
 *
 * The returned strings are written straight into `TimeSheet.rate_type`, so they
 * must be `Rate_types` enum labels exactly. This returned 'public_holiday',
 * which is NOT a label — Postgres would have rejected the insert and failed the
 * whole generation run. It never fired only because no public holidays were
 * configured. See the matching label in `multiplierFor` below: changing one
 * without the other turns the crash into a silent 1.0x underpayment.
 */
export function rateTypeFor(instant: Date, timezone: string, publicHolidays: string[]): RateType {
    const dateStr = getDateInTimezone(instant.toISOString(), timezone);
    const dayOfWeek = getDayOfWeekInTimezone(instant, timezone); // 0 = Sunday
    if (publicHolidays.includes(dateStr)) return 'public Holiday';
    if (dayOfWeek === 0) return 'sunday';
    if (dayOfWeek === 6) return 'saturday';
    return 'weekday';
}

/**
 * Price worked intervals into gross pay.
 *
 * EXTRACTED FROM `processDay` so the timesheet edit route can reprice corrected
 * hours with the same rules. It previously could not: editing `actual_hours`
 * left `gross_pay` untouched, so a manager fixing a mis-clock from 4h to 8h saw
 * the record update and the employee was still paid for four — the two columns
 * openly contradicting each other on the same row.
 *
 * Duplicating the multiplier logic in the route was the alternative, and it is
 * how `resolveRateForDate` came to be shared in the first place: two copies of a
 * pay formula drift, and the drift is money.
 */
export function priceIntervals(
    intervals: Interval[],
    rates: PayRates,
    timezone: string,
    publicHolidays: string[]
): { grossPay: number; eveningHours: number; daysPaid: string[] } {
    // `??`, not `||`: a deliberately-configured 0 multiplier is a real value and
    // must not silently become the default.
    const hourlyRate = Number(rates?.weekday_rate ?? 0);

    const multiplierFor = (rt: string) => {
        if (rt === 'saturday') return Number(rates?.saturday_multiplier ?? 1.25);
        if (rt === 'sunday') return Number(rates?.sunday_multiplier ?? 1.5);
        // 'public Holiday' — the enum label, matching what rateTypeFor returns.
        if (rt === 'public Holiday') return Number(rates?.public_holiday_multiplier ?? 2.5);
        return 1.0;
    };

    /** Business-local hour as a decimal, e.g. 17:30 -> 17.5. */
    const toLocalHourDecimal = (d: Date) => {
        const [h, m] = getTimeInTimezone(d.toISOString(), timezone).split(':').map(Number);
        return h + m / 60;
    };

    /**
     * Cut an interval at each business-local midnight it crosses, so every piece
     * sits inside exactly one local day and can be priced by that day's rate.
     *
     * Without this, a Saturday 22:00 -> Sunday 06:00 shift was priced entirely at
     * Saturday rates, because the multiplier came from the day the shift started.
     */
    const splitAtLocalMidnight = (iv: Interval): Interval[] => {
        const out: Interval[] = [];
        let cursor = iv.start;

        // A single shift cannot legitimately span weeks; the bound stops a
        // pathological timestamp from looping forever.
        for (let guard = 0; cursor < iv.end && guard < 40; guard++) {
            const localDate = getDateInTimezone(cursor.toISOString(), timezone);
            const nextMidnight = new Date(
                createBusinessTimestamp(getNextDate(localDate), '00:00', timezone)
            );
            const end = nextMidnight > cursor && nextMidnight < iv.end ? nextMidnight : iv.end;

            out.push({ start: cursor, end });
            cursor = end;
        }

        return out;
    };

    /**
     * Hours of a single-day portion that fall inside the evening window.
     *
     * A window whose start is later than its end wraps past midnight (22:00 ->
     * 02:00) and is two windows within any one local day. The previous form took
     * `min(endHour, evEnd) - max(startHour, evStart)` across the whole shift, so a
     * wrapping window produced a negative overlap that clamped to zero — evening
     * loading was silently lost on exactly the shifts that earn it.
     */
    const eveningHoursIn = (iv: Interval): number => {
        const evStart = rates?.evening_start_time;
        const evEnd = rates?.evening_end_time;

        if (!rates?.evening_rate || evStart === null || evStart === undefined
            || evEnd === null || evEnd === undefined) return 0;

        const startHour = toLocalHourDecimal(iv.start);
        // A portion ending exactly at local midnight reads back as hour 0.
        let endHour = toLocalHourDecimal(iv.end);
        if (endHour <= startHour) endHour = 24;

        const windows: Array<[number, number]> = evStart < evEnd
            ? [[evStart, evEnd]]
            : [[evStart, 24], [0, evEnd]];

        let hours = 0;
        for (const [ws, we] of windows) {
            hours += Math.max(0, Math.min(endHour, we) - Math.max(startHour, ws));
        }

        return hours;
    };

    let grossPay = 0;
    let eveningHours = 0;
    const daysPaid = new Set<string>();

    for (const portion of intervals.flatMap(splitAtLocalMidnight)) {
        const portionHours = calculateHours(portion.start, portion.end);
        if (portionHours <= 0) continue;

        daysPaid.add(getDateInTimezone(portion.start.toISOString(), timezone));

        const evHours = Math.min(eveningHoursIn(portion), portionHours);
        eveningHours += evHours;

        const dayRate = hourlyRate * multiplierFor(rateTypeFor(portion.start, timezone, publicHolidays));

        // The evening rate COMPETES with the day rate; it does not replace it.
        //
        // It used to replace it outright. With a $30 base and a $40 evening rate
        // that is a loading on a weekday ($30 -> $40) but a PAY CUT on a Sunday
        // ($45 -> $40) and a rout on a public holiday ($75 -> $40) — the premium
        // rate penalised precisely the least desirable shifts, which cannot have
        // been the intent.
        //
        // Taking the higher of the two also matches how modern awards handle
        // competing penalties: the better one applies, they do not stack.
        // Multiplying them instead would compound two loadings and raise the
        // employer's cost, which is a policy change rather than a defect fix.
        const eveningRate = Math.max(Number(rates?.evening_rate ?? 0), dayRate);

        grossPay += (portionHours - evHours) * dayRate;
        grossPay += evHours * eveningRate;
    }

    return { grossPay, eveningHours, daysPaid: [...daysPaid] };
}

/**
 * Remove `cuts` from `base`, splitting an interval in two where a cut lands in
 * the middle of it.
 *
 * Breaks are removed this way rather than subtracted as a lump of hours, so a
 * break logged outside the worked span cannot reduce paid time, and a break
 * spanning two sessions is only deducted where it actually overlaps work.
 */
function subtractIntervals(base: Interval[], cuts: Interval[]): Interval[] {
    let result = base;

    for (const cut of cuts) {
        const next: Interval[] = [];

        for (const iv of result) {
            if (cut.end <= iv.start || cut.start >= iv.end) {
                next.push(iv);
                continue;
            }
            if (cut.start > iv.start) next.push({ start: iv.start, end: cut.start });
            if (cut.end < iv.end) next.push({ start: cut.end, end: iv.end });
        }

        result = next;
    }

    return result;
}

/**
 * Helper: Get next date string (YYYY-MM-DD)
 * Used for cross-midnight work session logic
 */
function getNextDate(dateStr: string): string {
    const d = new Date(dateStr);
    // UTC accessors: these date strings are calendar labels, not instants. Using
    // local accessors made the iterator drift on a host behind UTC.
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().split('T')[0];
}

/*
 * `calculateOvertimeHours` lived here and was never called. processDay computes
 * the same thing inline — `Math.max(0, actualHours - rosteredHours)` — so this
 * was a second copy of the overtime formula in a payroll engine, free to drift
 * from the one that actually runs. Removed rather than wired up: the live path
 * is correct and does not need a helper.
 */
