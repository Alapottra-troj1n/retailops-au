import { NextRequest } from 'next/server';
import { randomUUID } from 'crypto';
import { createClient } from '@/lib/supabase/server';
import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { addDaysToDate, businessNow, localDateOf, moveShiftToDate } from '@/lib/business-time';
import { LeaveConflictCheckError, ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';
import { copyShiftTasks, resyncShiftTasksSafely } from '@/lib/checklist-engine';
import { screenPlannedShifts } from '@/lib/roster-rules';
import { deleteRostersQuietly, loadScreenData, resolveRostersForDates } from '@/lib/roster-guards';

interface RouteParams {
    params: Promise<{ id: string }>;
}

const daysBetween = (from: string, to: string) =>
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * POST /api/rosters/[id]/duplicate
 *
 * Duplicate a roster and all its shifts to a new start date
 * Access: Owner, Manager, Roster write
 *
 * Body: { target_start: 'YYYY-MM-DD', copy_tasks?: boolean, keep_assigned?: boolean }
 *
 * When no roster touches the target period, a new roster of the same length
 * is created for it. When rosters already cover some of it, their dates are
 * reused — a second, overlapping roster is never created (4.6).
 *
 * Every copy is a draft and keeps its overnight span (2.1). Copies are
 * screened one by one, like copy-many and copy-shifts: one that would overlap
 * the employee's other shifts, fall on their approved leave, belong to an
 * inactive employee, start in the past or land in a locked roster is skipped
 * and reported — the whole duplicate is no longer refused because SOME shift
 * already exists in the target period.
 *
 * If the shifts cannot be inserted the request fails, and a roster created
 * for them is removed again rather than left empty.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();

        const validationError = validateRequiredFields(body, ['target_start']);
        if (validationError) return errorResponse(validationError, 400);

        const { target_start, copy_tasks = true, keep_assigned = true } = body;
        if (typeof target_start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(target_start)) {
            return errorResponse('target_start must be a date in YYYY-MM-DD format.', 400);
        }
        const supabase = await createClient();

        // 1. Get original roster
        const { data: original, error: findError } = await supabase
            .from('Roster')
            .select('*, Shift(*)')
            .eq('roster_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (findError || !original) return errorResponse('Original roster not found', 404);

        // 2. Day-based offset purely from the date strings
        const oldStart = localDateOf(original.start_date);
        const offsetDays = daysBetween(oldStart, target_start);
        const newTargetEndStr = addDaysToDate(target_start, daysBetween(oldStart, localDateOf(original.end_date)));
        if (offsetDays === 0) return errorResponse('Pick a different start date to duplicate the roster to.', 400);

        const tz = await getBusinessTimezone(authUser.business_id);
        const nowLocal = businessNow(tz);
        if (target_start < nowLocal.slice(0, 10)) {
            return errorResponse('Cannot duplicate a roster into the past.', 400);
        }

        // 3. Plan and screen the copies
        const sourceShifts = (original.Shift ?? []) as any[];
        const planned = sourceShifts
            .map((s) => ({
                source: s as { shift_id: string; shift_type: string },
                employee_id: (keep_assigned ? s.employee_id : null) as string | null,
                ...moveShiftToDate(s, addDaysToDate(localDateOf(s.shift_date), offsetDays)),
            }))
            .sort((a, b) => a.start_time.localeCompare(b.start_time));

        let screenData;
        try {
            const lastEnd = planned.map(p => localDateOf(p.end_time)).sort().at(-1) ?? newTargetEndStr;
            screenData = await loadScreenData(
                supabase,
                authUser.business_id,
                planned.map(p => p.employee_id).filter((eid): eid is string => !!eid),
                target_start,
                lastEnd > newTargetEndStr ? lastEnd : newTargetEndStr
            );
        } catch (checkErr) {
            if (!(checkErr instanceof LeaveConflictCheckError)) console.error('Duplicate check failed:', checkErr);
            return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
        }
        const screened = screenPlannedShifts(planned, { ...screenData, nowLocal });
        const skipped = screened.skipped;

        // 4. The target roster(s). A period nobody has rostered gets one new
        //    roster of the original's length; otherwise the rosters already
        //    there are used, and only uncovered days get a roster of their own.
        const { data: overlapping, error: overlapError } = await supabase
            .from('Roster')
            .select('roster_id')
            .eq('business_id', authUser.business_id)
            .lte('start_date', newTargetEndStr)
            .gte('end_date', target_start)
            .limit(1);
        if (overlapError) return errorResponse('Failed to check existing rosters', 500);

        let primaryRosterId: string | null = null;
        let createdRosterIds: string[] = [];
        let rosterIdByDate = new Map<string, string>();
        let accepted = screened.accepted;

        if (!overlapping || overlapping.length === 0) {
            const { data: newRoster, error: rosterError } = await supabase
                .from('Roster')
                .insert({
                    business_id: authUser.business_id,
                    start_date: target_start,
                    end_date: newTargetEndStr,
                    status: 'draft',
                    created_by: authUser.user_id,
                })
                .select('roster_id')
                .single();
            if (rosterError || !newRoster) return errorResponse('Failed to create new roster', 400);
            primaryRosterId = newRoster.roster_id;
            createdRosterIds = [newRoster.roster_id];
            for (const p of accepted) rosterIdByDate.set(p.shift_date, newRoster.roster_id);
        } else {
            let resolved;
            try {
                resolved = await resolveRostersForDates(supabase, authUser.business_id, authUser.user_id, accepted.map(p => p.shift_date));
            } catch (rosterErr) {
                console.error('Duplicate roster linkage failed:', rosterErr);
                return errorResponse('Failed to prepare the target roster', 500);
            }
            rosterIdByDate = resolved.rosterIdByDate;
            createdRosterIds = resolved.createdRosterIds;
            accepted = accepted.filter(p => {
                if (!resolved.lockedDates.has(p.shift_date)) return true;
                skipped.push({ planned: p, code: 'locked', reason: `Skipped: the roster for ${p.shift_date} is locked` });
                return false;
            });
            primaryRosterId = accepted.length > 0 ? rosterIdByDate.get(accepted[0].shift_date)! : overlapping[0].roster_id;
        }

        // 5. Insert the copies with client-generated ids, so the source ->
        //    copy pairing for the task copy is certain (4.9).
        const rows = accepted.map(p => ({
            shift_id: randomUUID(),
            business_id: authUser.business_id,
            roster_id: rosterIdByDate.get(p.shift_date)!,
            employee_id: p.employee_id,
            shift_date: p.shift_date,
            start_time: p.start_time,
            end_time: p.end_time,
            shift_type: p.source.shift_type,
            shift_status: 'draft' as const,
        }));

        if (rows.length > 0) {
            const { error: shiftError } = await supabase.from('Shift').insert(rows);
            if (shiftError) {
                console.error('Error copying shifts during duplication:', shiftError);
                await deleteRostersQuietly(supabase, authUser.business_id, createdRosterIds);
                return errorResponse('Failed to copy the roster\'s shifts. Nothing was duplicated.', 500);
            }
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
                await resyncShiftTasksSafely(rows.map(r => r.shift_id), authUser.business_id, supabase, { skipStarted: false });
            }
        } else if (sourceShifts.length > 0) {
            // Every copy was skipped: do not leave an empty roster behind.
            await deleteRostersQuietly(supabase, authUser.business_id, createdRosterIds);
            return successResponse({
                roster: null,
                copiedCount: 0,
                overlapCount: skipped.length,
                overlapDetails: skipped.map(s => s.reason),
                newShiftIds: [],
            }, `Nothing duplicated: all ${skipped.length} shift(s) were skipped.`);
        }

        const { data: roster } = await supabase.from('Roster').select('*').eq('roster_id', primaryRosterId!).maybeSingle();

        return successResponse({
            ...(roster ?? {}),
            roster,
            copiedCount: rows.length,
            overlapCount: skipped.length,
            overlapDetails: skipped.map(s => s.reason),
            skipped: skipped.map(s => ({ source_shift_id: s.planned.source.shift_id, code: s.code, reason: s.reason })),
            newShiftIds: rows.map(r => r.shift_id),
        }, skipped.length > 0
            ? `Roster duplicated: ${rows.length} shift(s) copied, ${skipped.length} skipped.`
            : 'Roster duplicated successfully');
    } catch (err) {
        console.error('Duplicate roster error:', err);
        return errorResponse('Internal server error', 500);
    }
}
