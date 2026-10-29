import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { logAudit } from '@/lib/audit';
import { localDateOf } from '@/lib/business-time';
import { formatShiftDay, formatShiftTimes, notifyPastShiftCorrected } from '@/lib/notifications';
import { refreshTimesheets } from '@/lib/timesheet-refresh';

/* ============================================
   What happens after a past shift correction is saved

   The rules that decide whether a correction may happen live in
   lib/past-shift-correction.ts. This file does the three things that follow
   one, shared by creating (POST /api/shift) and editing (PUT /api/shift/[id]):

     1. Audit it — the shift as it was, as it is now, who, and why.
     2. Tell the people involved, in words that fit a day that is over.
     3. Bring that day's pending timesheets in line with the corrected roster,
        by the same rules as the Generate button. Locked rows are never
        touched (and a locked row already refused the correction).

   Steps 2 and 3 never undo the save: the shift is corrected either way, and a
   failure is reported back so the screen can say "regenerate timesheets".
   ============================================ */

export interface CorrectedShift {
    shift_id: string;
    employee_id: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
    shift_type?: string | null;
    shift_status?: string | null;
}

export type TimesheetRefreshOutcome = 'refreshed' | 'not_yet_due' | 'failed';

export interface CorrectionFollowUp {
    timesheets: TimesheetRefreshOutcome;
    /** One sentence for the screen, saying what happened to pay. */
    note: string;
}

function snapshot(shift: CorrectedShift | null) {
    if (!shift) return null;
    return {
        employee_id: shift.employee_id ?? null,
        shift_date: localDateOf(shift.shift_date),
        start_time: shift.start_time,
        end_time: shift.end_time,
        shift_type: shift.shift_type ?? null,
        shift_status: shift.shift_status ?? null,
    };
}

async function notifyPeople(
    admin: SupabaseClient,
    businessId: string,
    before: CorrectedShift | null,
    after: CorrectedShift
) {
    const oldId = before?.employee_id ?? null;
    const newId = after.employee_id ?? null;
    const ids = Array.from(new Set([oldId, newId].filter((id): id is string => !!id)));
    if (ids.length === 0) return;

    const { data } = await admin
        .from('Employee')
        .select('employee_id, user_id, first_name, last_name')
        .eq('business_id', businessId)
        .in('employee_id', ids);
    const people = new Map((data ?? []).map((e: { employee_id: string; user_id: string | null; first_name: string | null; last_name: string | null }) => [e.employee_id, e]));
    const nameOf = (id: string | null) => {
        const p = id ? people.get(id) : undefined;
        return p ? `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim() || 'a colleague' : 'a colleague';
    };

    const day = formatShiftDay(after.shift_date);
    const times = formatShiftTimes(after.start_time, after.end_time);
    const recipients: Array<{ userId: string | null | undefined; message: string }> = [];

    if (!before) {
        if (newId) recipients.push({ userId: people.get(newId)?.user_id, message: `A shift on ${day} (${times}) was added to your record.` });
    } else if (oldId !== newId) {
        const oldDay = formatShiftDay(before.shift_date);
        if (oldId) {
            recipients.push({
                userId: people.get(oldId)?.user_id,
                message: newId
                    ? `Your shift on ${oldDay} was recorded as worked by ${nameOf(newId)}.`
                    : `Your shift on ${oldDay} was removed from your record.`,
            });
        }
        if (newId) recipients.push({ userId: people.get(newId)?.user_id, message: `The shift on ${day} (${times}) was recorded as worked by you.` });
    } else if (newId) {
        const changed =
            before.start_time !== after.start_time ||
            before.end_time !== after.end_time ||
            localDateOf(before.shift_date) !== localDateOf(after.shift_date);
        if (changed) {
            recipients.push({
                userId: people.get(newId)?.user_id,
                message: `Your shift on ${formatShiftDay(before.shift_date)} was corrected to ${day} ${times}.`,
            });
        }
    }

    await notifyPastShiftCorrected({ businessId, shiftId: after.shift_id, recipients });
}

async function refreshPay(
    admin: SupabaseClient,
    businessId: string,
    actorUserId: string,
    before: CorrectedShift | null,
    after: CorrectedShift,
    today: string
): Promise<CorrectionFollowUp> {
    // Timesheets exist only for days that are over (the generator refuses
    // today), so a shift corrected earlier today is picked up by the next run.
    const dates = [before?.shift_date, after.shift_date]
        .filter((d): d is string => !!d)
        .map((d) => localDateOf(d))
        .filter((d) => d < today)
        .sort();
    const employeeIds = Array.from(new Set([before?.employee_id, after.employee_id].filter((id): id is string => !!id)));

    if (dates.length === 0 || employeeIds.length === 0) {
        return { timesheets: 'not_yet_due', note: 'Timesheets for today will pick this up when they are generated.' };
    }

    try {
        const result = await refreshTimesheets(admin, {
            businessId,
            startDate: dates[0],
            endDate: dates[dates.length - 1],
            employeeIds,
            actorUserId,
        });
        if ('error' in result) {
            console.error('[PastShiftCorrection] Timesheet refresh failed:', result.error);
            return { timesheets: 'failed', note: 'Timesheets could not be updated automatically. Regenerate them for this day on the Timesheets page.' };
        }
        return { timesheets: 'refreshed', note: 'Timesheets for this day were updated to match.' };
    } catch (err) {
        console.error('[PastShiftCorrection] Timesheet refresh threw:', err);
        return { timesheets: 'failed', note: 'Timesheets could not be updated automatically. Regenerate them for this day on the Timesheets page.' };
    }
}

export async function finishPastShiftCorrection(opts: {
    businessId: string;
    actorUserId: string;
    reason: string;
    before: CorrectedShift | null;
    after: CorrectedShift;
    today: string;
}): Promise<CorrectionFollowUp> {
    const { businessId, actorUserId, reason, before, after, today } = opts;
    const admin = createAdminClient();

    await logAudit({
        businessId,
        tableName: 'Shift',
        recordId: after.shift_id,
        action: before ? 'UPDATE' : 'INSERT',
        changedBy: actorUserId,
        beforeValue: snapshot(before),
        afterValue: { ...snapshot(after), past_shift_correction: true },
        reason: `Past shift correction: ${reason}`,
    });

    try {
        await notifyPeople(admin, businessId, before, after);
    } catch (err) {
        console.error('[PastShiftCorrection] Notification failed:', err);
    }

    return refreshPay(admin, businessId, actorUserId, before, after, today);
}
