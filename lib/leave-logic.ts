import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { dateKey, formatLeaveDay, formatLeaveRange } from '@/lib/leave-dates';

/**
 * Leave ↔ roster interaction.
 *
 * Policy (decided 2026-09-10, see LEAVE_REPORT.md D2 option B): a leave
 * request is never refused because the person is rostered. The conflicting
 * shifts travel WITH the request so the reviewer decides with the roster in
 * front of them, and approving releases those shifts back to the roster.
 * Before this, any shift in the range — including a draft the employee could
 * not even see — bounced the request with a 409 the form only surfaced after
 * Submit.
 *
 * Both checks used to return `[]` on a database error, i.e. "no conflict".
 * For a guard that is the difference between "rostered" and "on leave" that
 * is the wrong way to fail: they now throw, and callers answer 503 with a
 * message that says the roster could not be checked, rather than silently
 * deciding it was clear.
 *
 * Date wording lives in lib/leave-dates.ts (pure, client-safe); re-exported
 * here so server code has one import.
 */

export { dateKey as shiftDateKey, formatLeaveRange } from '@/lib/leave-dates';

/** The parts of a Shift a reviewer needs to see when deciding leave over it. */
export interface ShiftConflict {
    shift_id: string;
    employee_id: string | null;
    /** Always a plain `YYYY-MM-DD` here, whatever the column returned. */
    shift_date: string;
    start_time: string;
    end_time: string;
    shift_status: 'draft' | 'published' | null;
}

const SHIFT_CONFLICT_COLUMNS = 'shift_id, employee_id, shift_date, start_time, end_time, shift_status';

/**
 * `Shift.shift_date` is a `timestamp without time zone`, so PostgREST hands
 * back `2026-09-07T00:00:00`, not `2026-09-07`. Everything downstream — the
 * range comparison, the wording, the UI — wants the date key. Comparing the
 * raw value against a `YYYY-MM-DD` leave date as a string silently dropped
 * the last day of every range (`'…-08T00:00:00' <= '…-08'` is false), and
 * splitting it on `-` produced "Invalid Date" on the card.
 */
function normaliseShift<T extends { shift_date: string }>(s: T): T {
    return { ...s, shift_date: dateKey(s.shift_date) };
}

export class LeaveConflictCheckError extends Error {
    constructor(what: string, cause: string) {
        super(`Could not check the roster for ${what}: ${cause}`);
        this.name = 'LeaveConflictCheckError';
    }
}

/** What a route should say when the roster could not be consulted. */
export const ROSTER_CHECK_FAILED_MESSAGE =
    'Could not check the roster right now. Please try again in a moment.';

/**
 * The shifts an employee holds inside a leave range, draft or published.
 *
 * Drafts are included on purpose: the reviewer is the manager who owns the
 * draft, and a draft they have already pencilled in is exactly the kind of
 * thing they should see before approving.
 *
 * @throws LeaveConflictCheckError when the read fails.
 */
export async function checkLeaveConflicts(
    businessId: string,
    employeeId: string,
    startDate: string,
    endDate: string,
    /** Optional client; defaults to the caller's session. The WhatsApp assistant passes the admin client. */
    db?: SupabaseClient
): Promise<ShiftConflict[]> {
    const supabase = db ?? await createClient();

    // From the day BEFORE the range: an overnight shift that starts the
    // evening before the leave ends on its first day, and is a conflict too.
    const { data, error } = await supabase
        .from('Shift')
        .select(SHIFT_CONFLICT_COLUMNS)
        .eq('business_id', businessId)
        .eq('employee_id', employeeId)
        .gte('shift_date', addDaysToDate(dateKey(startDate), -1))
        .lte('shift_date', endDate)
        .order('shift_date', { ascending: true });

    if (error) {
        console.error('[leave] Shift conflict check failed:', error.message);
        throw new LeaveConflictCheckError('leave conflicts', error.message);
    }

    return ((data ?? []) as unknown as ShiftConflict[])
        .filter(s => shiftTouchesRange(s, startDate, endDate))
        .map(normaliseShift);
}

/**
 * Approved leave covering a shift. Used by the shift routes to refuse
 * rostering someone who is on leave. Only APPROVED leave blocks a shift —
 * a pending request is a question, not an absence.
 *
 * `lastDate` is the last calendar day the shift touches (see
 * shiftCalendarDays in lib/roster-rules.ts). An overnight shift from 22:00 to
 * 06:00 ENDS on the next day, and leave on that day blocks it too; checking
 * shift_date alone let it through. Defaults to `shiftDate` for a same-day shift.
 *
 * @throws LeaveConflictCheckError when the read fails.
 */
export async function checkShiftConflictWithLeave(
    businessId: string,
    employeeId: string,
    shiftDate: string, // YYYY-MM-DD
    lastDate: string = shiftDate,
    db?: SupabaseClient
) {
    const supabase = db ?? await createClient();

    // The leave type's NAME rides along: the shift routes put it in their
    // refusal, and reading `.leave_type` off a bare row printed "(undefined)".
    const { data, error } = await supabase
        .from('LeaveRequest')
        .select('*, LeaveType(name)')
        .eq('business_id', businessId)
        .eq('employee_id', employeeId)
        .eq('status', 'approved')
        .lte('start_date', dateKey(lastDate))
        .gte('end_date', dateKey(shiftDate));

    if (error) {
        console.error('[leave] Shift-vs-leave check failed:', error.message);
        throw new LeaveConflictCheckError('approved leave', error.message);
    }

    return (data || []) as Array<Record<string, unknown> & { LeaveType?: { name: string } | null }>;
}

/** One approved-leave row as the batch check needs it. */
export interface ApprovedLeaveRow {
    employee_id: string;
    start_date: string;
    end_date: string;
}

/**
 * Approved leave for several employees across a date range, in one read —
 * for the copy and publish paths, which check many shifts at once.
 *
 * @throws LeaveConflictCheckError when the read fails (never "no leave").
 */
export async function loadApprovedLeave(
    businessId: string,
    employeeIds: string[],
    fromDate: string,
    toDate: string,
    db?: SupabaseClient
): Promise<ApprovedLeaveRow[]> {
    const ids = Array.from(new Set(employeeIds.filter(Boolean)));
    if (ids.length === 0) return [];
    const supabase = db ?? await createClient();

    const { data, error } = await supabase
        .from('LeaveRequest')
        .select('employee_id, start_date, end_date')
        .eq('business_id', businessId)
        .eq('status', 'approved')
        .in('employee_id', ids)
        .lte('start_date', dateKey(toDate))
        .gte('end_date', dateKey(fromDate));

    if (error) {
        console.error('[leave] Batch leave check failed:', error.message);
        throw new LeaveConflictCheckError('approved leave', error.message);
    }
    return (data ?? []) as ApprovedLeaveRow[];
}

/** YYYY-MM-DD plus whole days (calendar arithmetic, no timezone). */
function addDaysToDate(date: string, days: number): string {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/**
 * Does a shift touch any day of [start, end]? Its first day is shift_date;
 * its last is the end's date, unless it ends exactly at midnight. Falls back
 * to shift_date alone when the end is missing.
 */
function shiftTouchesRange(
    s: { shift_date: string; start_time?: string | null; end_time?: string | null },
    start: string,
    end: string
): boolean {
    const first = dateKey(s.shift_date || s.start_time);
    let last = first;
    if (s.end_time) {
        const e = String(s.end_time).replace(' ', 'T');
        last = dateKey(e);
        if (e.slice(11, 19) === '00:00:00' && last > first) last = addDaysToDate(last, -1);
        if (last < first) last = first;
    }
    return first <= dateKey(end) && last >= dateKey(start);
}

/** The refusal a shift route gives when the person is on approved leave that day. */
export function describeLeaveBlock(
    leave: { LeaveType?: { name: string } | null; start_date?: string; end_date?: string },
    shiftDate: string
): string {
    const type = leave.LeaveType?.name ?? 'leave';
    const range = leave.start_date && leave.end_date ? formatLeaveRange(leave.start_date, leave.end_date) : null;
    const day = formatLeaveRange(shiftDate, shiftDate);
    return range && range !== day
        ? `This employee is on approved ${type} on ${day} (${range}). Cancel the leave first, or roster someone else.`
        : `This employee is on approved ${type} on ${day}. Cancel the leave first, or roster someone else.`;
}

// ─── Pure helpers (no database) ────────────────────────────────────────────

interface LeaveRangeLike {
    request_id: string;
    employee_id: string;
    start_date: string;
    end_date: string;
}

/**
 * Bucket one batched Shift read onto its leave requests.
 *
 * The leave list shows every pending request; looking up shifts per request
 * would be one query per card. Instead the caller fetches all shifts for the
 * involved employees across the widest date span in one read and this
 * assigns each shift to the request(s) it falls inside.
 */
export function attachShiftConflicts<T extends LeaveRangeLike>(
    requests: T[],
    shifts: ShiftConflict[]
): Array<T & { conflicting_shifts: ShiftConflict[] }> {
    return requests.map(req => {
        const start = dateKey(req.start_date);
        const end = dateKey(req.end_date);
        return {
            ...req,
            // Any day of the shift counts — an overnight shift ending on the
            // first day of leave is a conflict too.
            conflicting_shifts: shifts
                .filter(s => s.employee_id === req.employee_id && shiftTouchesRange(s, start, end))
                .map(normaliseShift)
                .sort((a, b) => a.shift_date.localeCompare(b.shift_date)),
        };
    });
}

/** The span of dates one batched read must cover for a set of requests. */
export function conflictLookupBounds<T extends LeaveRangeLike>(
    requests: T[]
): { employeeIds: string[]; start: string; end: string } | null {
    if (requests.length === 0) return null;
    const employeeIds = [...new Set(requests.map(r => r.employee_id))];
    const start = requests.reduce((min, r) => (r.start_date < min ? r.start_date : min), requests[0].start_date);
    const end = requests.reduce((max, r) => (r.end_date > max ? r.end_date : max), requests[0].end_date);
    return { employeeIds, start, end };
}

/** Distinct dates a set of conflicting shifts falls on, as "7 Sep, 8 Sep". */
export function describeConflictDates(shifts: ShiftConflict[]): string {
    const dates = [...new Set(shifts.map(s => dateKey(s.shift_date)))].sort();
    return dates.map(key => formatLeaveDay(key)).join(', ');
}
