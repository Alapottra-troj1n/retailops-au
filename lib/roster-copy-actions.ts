import { randomUUID } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/lib/auth';
import { getBusinessTimezone } from '@/lib/auth';
import { addDaysToDate, businessNow, localDateOf, moveShiftToDate } from '@/lib/business-time';
import { LeaveConflictCheckError, ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';
import { copyShiftTasks, resyncShiftTasksSafely } from '@/lib/checklist-engine';
import { screenPlannedShifts } from '@/lib/roster-rules';
import { deleteRostersQuietly, loadScreenData, resolveRostersForDates } from '@/lib/roster-guards';
import { actionFail, actionOk, type ActionResult } from '@/lib/action-result';

/**
 * Copying a period of shifts — the rules, outside the route.
 *
 * Moved from app/api/rosters/copy-shifts/route.ts so the AI assistants
 * (ChatGPT and WhatsApp, lib/whatsapp/actions.ts copy_shifts) copy a week
 * through exactly the same checks as the Roster screen: copies are DRAFTS,
 * overnight shifts keep ending the next morning, and a copy that would
 * overlap, fall on approved leave, belong to an inactive employee, start in
 * the past or land in a locked roster is skipped and reported.
 *
 * `supabase` is the route's session client or the assistant's admin client.
 * Every query is scoped to the actor's business. Callers have already been
 * authorised for Roster write.
 */

interface SourceShift {
    shift_id: string;
    employee_id: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
    shift_type: string;
}

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const daysBetween = (from: string, to: string) =>
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export interface CopyShiftsInput {
    source_from: string;
    source_to: string;
    target_start: string;
    copy_tasks?: boolean;
    keep_assigned?: boolean;
}

export async function copyShiftsRange(
    supabase: SupabaseClient,
    authUser: AuthUser,
    body: CopyShiftsInput
): Promise<ActionResult> {
    const { source_from, source_to, target_start, copy_tasks = true, keep_assigned = true } = body;
    if (![source_from, source_to, target_start].every((d) => typeof d === 'string' && ISO_DATE.test(d))) {
        return actionFail(400, 'Dates must be in YYYY-MM-DD format.');
    }
    if (source_to < source_from) return actionFail(400, 'source_to must not be before source_from.');

    
    // 1. Calculate offsets and range
    const offsetDays = daysBetween(source_from, target_start);
    const target_end = addDaysToDate(target_start, daysBetween(source_from, source_to));
    if (offsetDays === 0) return actionFail(400, 'Pick a different period to copy the shifts to.');

    const { data: sourceShifts, error: shiftError } = await supabase
        .from('Shift')
        .select('*')
        .eq('business_id', authUser.business_id)
        .gte('shift_date', source_from)
        .lte('shift_date', source_to)
        .order('start_time', { ascending: true });

    if (shiftError) return actionFail(500, 'Failed to fetch source shifts');
    if (!sourceShifts || sourceShifts.length === 0) {
        return actionFail(400, 'No shifts found in the selected period to copy.');
    }

    // 2. Plan the copies, keeping each shift's length (overnight included)
    const planned = (sourceShifts as SourceShift[]).map((s) => ({
        source: s,
        employee_id: keep_assigned ? s.employee_id : null,
        ...moveShiftToDate(s, addDaysToDate(localDateOf(s.shift_date), offsetDays)),
    }));
    const lastEnd = planned.map(p => localDateOf(p.end_time)).sort().at(-1) as string;

    // 3. Screen them — existing shifts, leave, employee status, the past
    const tz = await getBusinessTimezone(authUser.business_id);
    const nowLocal = businessNow(tz);
    let screenData;
    try {
        screenData = await loadScreenData(
            supabase,
            authUser.business_id,
            planned.map(p => p.employee_id).filter((id): id is string => !!id),
            target_start,
            lastEnd > target_end ? lastEnd : target_end
        );
    } catch (checkErr) {
        if (!(checkErr instanceof LeaveConflictCheckError)) console.error('Copy check failed:', checkErr);
        return actionFail(503, ROSTER_CHECK_FAILED_MESSAGE);
    }
    const screened = screenPlannedShifts(planned, { ...screenData, nowLocal });
    const skipped = screened.skipped;

    // 4. Rosters for the copies that will actually be made
    let rosters;
    try {
        rosters = await resolveRostersForDates(supabase, authUser.business_id, authUser.user_id, screened.accepted.map(p => p.shift_date));
    } catch (rosterErr) {
        console.error('Copy roster linkage failed:', rosterErr);
        return actionFail(500, 'Failed to create target roster');
    }
    const accepted = screened.accepted.filter(p => {
        if (!rosters.lockedDates.has(p.shift_date)) return true;
        skipped.push({ planned: p, code: 'locked', reason: `Skipped: the roster for ${p.shift_date} is locked` });
        return false;
    });

    // Client-generated ids make the source -> copy pairing certain (4.9).
    const rows = accepted.map(p => ({
        shift_id: randomUUID(),
        business_id: authUser.business_id,
        roster_id: rosters.rosterIdByDate.get(p.shift_date)!,
        employee_id: p.employee_id,
        shift_date: p.shift_date,
        start_time: p.start_time,
        end_time: p.end_time,
        shift_type: p.source.shift_type,
        shift_status: 'draft' as const,
    }));

    const newShiftIds = rows.map(r => r.shift_id);
    if (rows.length > 0) {
        const { error: insertError } = await supabase.from('Shift').insert(rows);
        if (insertError) {
            await deleteRostersQuietly(supabase, authUser.business_id, rosters.createdRosterIds);
            return actionFail(500, 'Failed to copy shifts');
        }

        // Copy checklist tasks in bulk if requested
        if (copy_tasks) {
            const mappings = rows.map((row, idx) => ({
                sourceShiftId: accepted[idx].source.shift_id,
                targetShiftId: row.shift_id
            }));
            await copyShiftTasks(mappings, authUser.business_id, supabase)
                .catch(err => console.error('[Checklist] Copying shift tasks failed:', err));
        } else {
            // Not copying the source's tasks, but a new shift still gets
            // its type's default tasks — same as creating one by hand.
            await resyncShiftTasksSafely(newShiftIds, authUser.business_id, supabase, { skipStarted: false });
        }
    }

    const firstRosterId = rows[0]?.roster_id;
    const { data: targetRoster } = firstRosterId
        ? await supabase.from('Roster').select('*').eq('roster_id', firstRosterId).maybeSingle()
        : { data: null };

    return actionOk({
        roster: targetRoster,
        copiedCount: rows.length,
        overlapCount: skipped.length,
        overlapDetails: skipped.map(s => s.reason),
        skipped: skipped.map(s => ({ source_shift_id: s.planned.source.shift_id, code: s.code, reason: s.reason })),
        newShiftIds
    }, `Shifts copied: ${rows.length} successfully, ${skipped.length} skipped.`);
}
