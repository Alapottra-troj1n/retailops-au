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
    const employees = await fetchAllRows<EmployeeRow>(() => {
        const q = supabase
            .from('Employee')
            .select(`
                employee_id,
                business_id,
                Business:business_id(timezone),
                EmployeeRateHistory(weekday_rate, saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_rate, evening_start_time, evening_end_time, effective_from, effective_to)
            `)
            .eq('business_id', businessId)
            .eq('status', 'active');

        // Only narrow when someone was asked for. The previous form ran
        // `neq 'null'` otherwise — comparing a uuid column against the literal
        // string 'null', which happens to work but is not a filter anyone intended.
        return targetIds.length > 0 ? q.in('employee_id', targetIds) : q;
    }, 'employees');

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

    const rosterShifts = await fetchAllRows<Shift>(() => supabase
        .from('Shift')
        .select('*')
        .eq('business_id', businessId)
        .gte('shift_date', startDate)
        .lte('shift_date', endDate), 'roster shifts');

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

            const dayShift = rosterShifts.find((s: Shift) =>
                s.employee_id === empId &&
                (s.shift_date.split('T')[0]) === dateStr
            );

            // Check if employee is on leave this day. The record itself is kept,
            // not just the boolean — processDay names the leave type on the row.
            const dayLeave = approvedLeave.find((l: LeaveRow) =>
                l.employee_id === empId &&
                dateStr >= String(l.start_date).slice(0, 10) &&
                dateStr <= String(l.end_date).slice(0, 10)
            );

            // Skip if no logs AND no rostered shift AND not on leave
            if (dayLogs.length === 0 && !dayShift && !dayLeave) continue;

            const timesheet = processDay(
                employee,
                dateStr,
                dayLogs,
                dayShift,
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

function processDay(
    employee: { employee_id: string; business_id: string; Business?: { timezone: string | null } | { timezone: string | null }[]; EmployeeRateHistory?: Array<{ weekday_rate: number; saturday_multiplier?: number; sunday_multiplier?: number; public_holiday_multiplier?: number; evening_rate?: number; evening_start_time?: number | null; evening_end_time?: number | null }> },
    date: string,
    logs: AttendanceLog[],
    shift: Shift | undefined,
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

    // A clock-in with no matching clock-out leaves `currentIn` dangling. It still
    // counts as the start of the day: `firstIn` used to be derived from completed
    // segments only, so anyone who forgot to clock out fell through to the "no
    // logs at all" branch and was recorded ABSENT on $0 — and the
    // 'Auto-filled Clock-out' / 'Forgot Clock-out' handling below was unreachable.
    const firstIn = segments.length > 0 ? segments[0].in : currentIn;
    const lastOut = segments.length > 0 ? segments[segments.length - 1].out : null;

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
     */
    const parseRosterTime = (dateStr: string, timeStr: string | null) => {
        if (!timeStr) return null;
        if (/([Zz]|[+-]\d{2}:?\d{2})$/.test(timeStr)) return new Date(timeStr);

        const [datePart, timePart] = timeStr.includes('T')
            ? [timeStr.slice(0, timeStr.indexOf('T')), timeStr.slice(timeStr.indexOf('T') + 1)]
            : [dateStr, timeStr];

        return new Date(createBusinessTimestamp(datePart || dateStr, timePart.slice(0, 5), timezone));
    };

    const rosterStart: Date | null = shift ? parseRosterTime(date, shift.start_time) : null;
    const rosterEnd: Date | null = shift ? parseRosterTime(date, shift.end_time) : null;

    // --- 2. GRACE PERIOD (Snap to Roster) ---
    //
    // The window is the business's `timesheet_grace_minutes` (default 10). It
    // was a hard-coded 5, which is the value the flag hints in
    // timesheet-flags.tsx still describe in spirit: "more than the grace
    // period" early or late.
    const grace = Math.max(0, settings.timesheet_grace_minutes);
    let finalStart: Date | null = firstIn;
    let finalEnd: Date | null = lastOut;
    const flags: string[] = [];
    let status: TimesheetStatus = 'pending';
    let approvedAt: string | null = null;
    /** Both edges landed on the roster, so the worked span IS the rostered one. */
    let startSnapped = false;
    let endSnapped = false;

    if (firstIn && rosterStart) {
        const diffMins = (firstIn.getTime() - rosterStart.getTime()) / (1000 * 60);
        if (Math.abs(diffMins) <= grace) {
            finalStart = rosterStart;
            startSnapped = true;
            // No flag for successful snap (Positive case)
        } else if (diffMins < -grace) {
            flags.push('Early Clock-in');
        } else {
            flags.push('Late Clock-in');
        }
    }

    if (lastOut && rosterEnd) {
        const diffMins = (lastOut.getTime() - rosterEnd.getTime()) / (1000 * 60);
        if (Math.abs(diffMins) <= grace) {
            finalEnd = rosterEnd;
            endSnapped = true;
            // No flag for successful snap (Positive case)
        } else if (diffMins > grace) {
            flags.push('Late Clock-out');
        } else {
            flags.push('Early Clock-out');
        }
    }

    if (!finalEnd && rosterEnd && finalStart) {
        finalEnd = rosterEnd;
        flags.push('Auto-filled Clock-out');
    }

    if (!shift && finalStart) {
        flags.push('Unscheduled Work');
    }

    if (finalStart && !finalEnd) {
        flags.push('Forgot Clock-out');
        finalEnd = finalStart; // Prevents crash, but zero hours
    }

    /* 
    const snapped = flags.some(f => f.includes('Snapped'));
    if (finalStart && shift && !snapped) {
        flags.push('Not Exact Timing');
    }
    */

    // --- 3. PAID INTERVALS ---
    //
    // Pay follows the intervals actually WORKED, not the span containing them.
    // This was `finalEnd - finalStart`, so someone who clocked out at noon and
    // back in at 15:00 without logging a break was paid for those three hours.
    //
    // The grace-period snap applies to the outer edges only: finalStart replaces
    // the first session's start and finalEnd the last session's end.
    let paidIntervals: Interval[] = [];

    if (finalStart && finalEnd) {
        paidIntervals = segments.length > 0
            ? segments.map((s, i) => ({
                start: i === 0 ? finalStart! : s.in,
                end: i === segments.length - 1 ? finalEnd! : s.out,
            }))
            // A dangling clock-in, auto-filled to the roster end.
            : [{ start: finalStart, end: finalEnd }];
    }

    paidIntervals = subtractIntervals(paidIntervals, breaks);

    let actualHours = paidIntervals.reduce((sum, iv) => sum + calculateHours(iv.start, iv.end), 0);

    // --- 3.1 ROUNDING ---
    //
    // Worked time is rounded to the business's block ("5 minutes becomes 10").
    // Not when both edges snapped to the roster: the hours are then the rostered
    // hours by definition, and rounding a 07:00–15:15 roster up to 8h20 would
    // pay 5 minutes nobody rostered and flag every such shift Over Roster.
    //
    // The extra minutes are ADDED TO THE LAST PAID INTERVAL rather than to the
    // hours figure alone, so `priceIntervals` below values them at the rate of
    // the time they extend — a 22:55 finish rounded to 23:00 is priced as the
    // evening minutes it is. The stored clock-out stays the real one; the flag
    // says what was added.
    const roundingBlock = settings.timesheet_rounding_minutes;
    const bothSnapped = startSnapped && endSnapped;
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
    const rosteredHours = rosterStart && rosterEnd ? calculateHours(rosterStart, rosterEnd) : 0;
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
        if (shift) flags.push(`${formatDecimalHours(overtimeHours)} Over Roster`);
    }

    if (overtimeHours > 0 && !shift) {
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

    // If it's a "No Show" (Shift exists but no logs)
    if (!firstIn && shift) {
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
    if (leave && !finalStart && !shift) {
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
    if (settings.timesheet_auto_approve && shift && rosterStart && rosterEnd && firstIn && lastOut) {
        const tolerance = Math.max(0, settings.timesheet_auto_approve_tolerance_minutes);
        const blocking = ['No Pay Rate Set', 'Rate Outside Effective Range', 'Auto-filled Clock-out', 'Forgot Clock-out'];
        const matches =
            isWithinTolerance(finalStart, rosterStart, tolerance) &&
            isWithinTolerance(finalEnd, rosterEnd, tolerance) &&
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
        notes: shift ? 'System: Auto-generated from Roster' : 'System: Unscheduled work session detected',
        approved_by: null,
        approved_at: approvedAt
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
