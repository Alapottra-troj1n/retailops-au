/* ============================================
   Past shift corrections

   A shift that has already happened is normally frozen: the shift routes
   refuse to edit a published shift once it has ended, to move one to start in
   the past, or to create one in the past. That protects pay, because timesheets
   are built from the published roster. It also left no way to record what
   really happened — a swap agreed on the day, someone who covered a shift
   nobody rostered, times that were simply wrong.

   A correction is the controlled way through. The rules:

     WHO     The owner, always. A manager only when the owner has switched on
             "Can correct past shifts" for them (User.can_edit_past_shifts,
             migration 048). Nobody else — not supervisors, not custom roles.
     WHY     A reason is required, and it is written to the audit log with the
             shift as it was and as it became.
     WHEN    Back to the day after the last approved or paid payroll period,
             and never more than CORRECTION_LOOKBACK_DAYS ago. Before that the
             hours are already paid for.
     LOCKS   Refused when the roster is locked (checked by the route), or when
             the timesheet of anyone involved on that day is approved, rejected
             or paid. Unapprove it first; a correction never rewrites a
             decision someone already signed off.

   The pure rules come first and are client-safe. The loaders below them take
   whatever client the caller holds and have no server-only imports.
   ============================================ */

import { addDaysToDate, hasShiftEnded, normalizeLocalTimestamp } from './business-time';
import { isLockedTimesheet } from './timesheet-approved-lock';

/** The furthest back a correction may reach when no payroll stops it sooner. */
export const CORRECTION_LOOKBACK_DAYS = 31;
export const CORRECTION_REASON_MIN = 5;
export const CORRECTION_REASON_MAX = 500;

export const CORRECTION_FORBIDDEN_MESSAGE =
    'Only the owner, or a manager the owner has allowed, can correct a shift that has already happened.';

/** The parts of the caller this module needs. */
export interface CorrectionActor {
    role: string;
    can_edit_past_shifts?: boolean | null;
}

/** May this person correct past shifts at all? */
export function mayCorrectPastShifts(actor: CorrectionActor | null | undefined): boolean {
    if (!actor) return false;
    if (actor.role === 'owner') return true;
    return actor.role === 'manager' && actor.can_edit_past_shifts === true;
}

/** A trimmed reason of sensible length, or the error to show. */
export function parseCorrectionReason(raw: unknown): { reason: string } | { error: string } {
    const reason = typeof raw === 'string' ? raw.trim() : '';
    if (reason.length < CORRECTION_REASON_MIN) {
        return { error: 'Please give a reason for correcting a past shift (at least a few words).' };
    }
    if (reason.length > CORRECTION_REASON_MAX) {
        return { error: `The reason must be ${CORRECTION_REASON_MAX} characters or fewer.` };
    }
    return { reason };
}

/**
 * The earliest shift date a correction may touch.
 *
 * The later of: the day after the last finalised payroll period, and
 * CORRECTION_LOOKBACK_DAYS before today.
 */
export function correctionWindowStart(today: string, lastFinalisedPeriodEnd: string | null | undefined): string {
    const lookback = addDaysToDate(today, -CORRECTION_LOOKBACK_DAYS);
    if (!lastFinalisedPeriodEnd) return lookback;
    const afterPayroll = addDaysToDate(String(lastFinalisedPeriodEnd).slice(0, 10), 1);
    return afterPayroll > lookback ? afterPayroll : lookback;
}

/**
 * Is this change a correction of the past, rather than ordinary rostering?
 *
 * Create: the shift starts before now.
 * Edit:   the shift is published and has already ended, or its START is being
 *         moved to before now. Only a moved start counts: a shift that is under
 *         way already started in the past, and changing its end time or who is
 *         working it is ordinary rostering, not rewriting history. A draft is
 *         never frozen by time.
 */
export function isPastShiftChange(opts: {
    existing?: { end_time?: string | null; shift_status?: string | null } | null;
    newStart: string;
    /** The start differs from the stored one. Always true for a create. */
    startMoved: boolean;
    nowLocal: string;
}): boolean {
    const { existing, newStart, startMoved, nowLocal } = opts;
    const startsInPast = normalizeLocalTimestamp(newStart) < normalizeLocalTimestamp(nowLocal);
    if (!existing) return startsInPast;
    if (existing.shift_status !== 'draft' && hasShiftEnded(existing, nowLocal)) return true;
    return startMoved && startsInPast;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "Mon 3 Nov" for a YYYY-MM-DD, without going through the local timezone.
 * Fixed names rather than toLocaleDateString, for the reason given beside
 * formatShiftDay in lib/notifications.ts (ICU spells some months differently
 * on different runtimes).
 */
export function correctionDateLabel(date: string): string {
    const key = String(date).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return String(date);
    const d = new Date(`${key}T00:00:00Z`);
    return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/* ── Loaders ─────────────────────────────────────────────────────────────── */

type Client = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    from: (table: string) => any;
};

/**
 * Read the manager's switch fresh from the User row — never from cached auth
 * claims — so a revoked permission applies to the very next attempt.
 *
 * A database without migration 048 has no column: that reads as "not allowed",
 * which still lets the owner correct.
 */
export async function loadCorrectionActor(
    client: Client,
    authUser: { user_id: string; role: string; business_id: string }
): Promise<CorrectionActor> {
    if (authUser.role !== 'manager') return { role: authUser.role };
    const { data, error } = await client
        .from('User')
        .select('can_edit_past_shifts')
        .eq('user_id', authUser.user_id)
        .eq('business_id', authUser.business_id)
        .maybeSingle();
    if (error) {
        if (!/can_edit_past_shifts/.test(error.message || '')) {
            console.error('[PastShiftCorrection] Could not read the manager permission:', error.message);
        }
        return { role: authUser.role, can_edit_past_shifts: false };
    }
    return { role: authUser.role, can_edit_past_shifts: data?.can_edit_past_shifts === true };
}

/** The period_end of the latest approved or paid payroll run, if any. */
export async function loadLastFinalisedPayrollEnd(
    client: Client,
    businessId: string
): Promise<{ end: string | null } | { error: string }> {
    const { data, error } = await client
        .from('Payroll')
        .select('period_end')
        .eq('business_id', businessId)
        .in('status', ['approved', 'paid'])
        .order('period_end', { ascending: false })
        .limit(1);
    if (error) return { error: error.message };
    const end = (data?.[0]?.period_end as string | undefined) ?? null;
    return { end: end ? String(end).slice(0, 10) : null };
}

/** Everything the screen needs to offer (or not offer) a correction. */
export interface CorrectionPolicy {
    allowed: boolean;
    window_start: string;
    last_payroll_end: string | null;
    lookback_days: number;
}

export async function loadCorrectionPolicy(
    client: Client,
    authUser: { user_id: string; role: string; business_id: string },
    today: string
): Promise<CorrectionPolicy | { error: string }> {
    const actor = await loadCorrectionActor(client, authUser);
    const payroll = await loadLastFinalisedPayrollEnd(client, authUser.business_id);
    if ('error' in payroll) return { error: payroll.error };
    return {
        allowed: mayCorrectPastShifts(actor),
        window_start: correctionWindowStart(today, payroll.end),
        last_payroll_end: payroll.end,
        lookback_days: CORRECTION_LOOKBACK_DAYS,
    };
}

export type CorrectionCheck =
    | { ok: true; reason: string }
    | { ok: false; status: number; error: string };

/**
 * Every rule a correction must pass, except the roster lock (which the shift
 * routes already check for every change). Fails closed: a read that errors
 * refuses the correction rather than letting it through unchecked.
 *
 * @param dates       every shift date involved — the old one and the new one
 * @param employeeIds everyone whose pay the change can touch — the person the
 *                    shift was with and the person it is with now
 */
export async function checkPastShiftCorrection(
    client: Client,
    opts: {
        authUser: { user_id: string; role: string; business_id: string };
        today: string;
        dates: string[];
        employeeIds: Array<string | null | undefined>;
        reason: unknown;
    }
): Promise<CorrectionCheck> {
    const { authUser, today } = opts;

    const actor = await loadCorrectionActor(client, authUser);
    if (!mayCorrectPastShifts(actor)) return { ok: false, status: 403, error: CORRECTION_FORBIDDEN_MESSAGE };

    const parsed = parseCorrectionReason(opts.reason);
    if ('error' in parsed) return { ok: false, status: 400, error: parsed.error };

    const payroll = await loadLastFinalisedPayrollEnd(client, authUser.business_id);
    if ('error' in payroll) {
        return { ok: false, status: 503, error: 'Could not check payroll for this date, so nothing was changed. Please try again.' };
    }
    const windowStart = correctionWindowStart(today, payroll.end);
    const dates = Array.from(new Set(opts.dates.map((d) => String(d).slice(0, 10)).filter(Boolean)));
    const tooEarly = dates.filter((d) => d < windowStart).sort()[0];
    if (tooEarly) {
        const coveredByPayroll = payroll.end && tooEarly <= payroll.end;
        return {
            ok: false,
            status: 409,
            error: coveredByPayroll
                ? `${correctionDateLabel(tooEarly)} is in a pay period that has already been approved or paid, so its shifts can no longer be corrected.`
                : `Shifts can only be corrected up to ${CORRECTION_LOOKBACK_DAYS} days back. ${correctionDateLabel(tooEarly)} is too far in the past.`,
        };
    }

    const employeeIds = Array.from(new Set(opts.employeeIds.filter((id): id is string => !!id)));
    if (employeeIds.length > 0 && dates.length > 0) {
        const { data, error } = await client
            .from('TimeSheet')
            .select('employee_id, date, status, paid_in_payroll_id')
            .eq('business_id', authUser.business_id)
            .in('employee_id', employeeIds)
            .in('date', dates);
        if (error) {
            return { ok: false, status: 503, error: 'Could not check timesheets for this date, so nothing was changed. Please try again.' };
        }
        const locked = ((data ?? []) as Array<{ date: string; status?: string | null; paid_in_payroll_id?: string | null }>)
            .filter(isLockedTimesheet)
            .sort((a, b) => String(a.date).localeCompare(String(b.date)))[0];
        if (locked) {
            const state = locked.paid_in_payroll_id ? 'paid' : locked.status;
            return {
                ok: false,
                status: 409,
                error: `A timesheet for ${correctionDateLabel(String(locked.date))} is already ${state}. Unapprove it on the Timesheets page before correcting this shift.`,
            };
        }
    }

    return { ok: true, reason: parsed.reason };
}
