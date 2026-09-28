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
import { deleteRostersQuietly, loadBusinessEmployee, loadScreenData, resolveRostersForDates } from '@/lib/roster-guards';

interface ShiftRow {
    shift_id: string;
    employee_id: string | null;
    roster_id: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
    shift_type: string;
    shift_status: string;
}

interface NewShiftRow {
    shift_id: string;
    business_id: string;
    roster_id: string;
    employee_id: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
    shift_type: string;
    shift_status: 'draft';
}
const MAX_IDS = 200;

const daysBetween = (from: string, to: string) =>
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * POST /api/shift/copy-many
 *
 * Copies a hand-picked set of shifts (any days, any employees) so that the
 * EARLIEST selected shift lands on `target_start`; every other copy keeps its
 * offset in days from that one, and every copy keeps its start/end times
 * (overnight shifts keep ending the next morning).
 *
 * Body:
 * {
 *   "ids": ["uuid", ...],           // shifts to copy (max 200)
 *   "target_start": "2026-09-14",   // where the earliest selected shift goes
 *   "employee_id": "uuid" | null,   // optional: assign every copy to this person
 *                                    // (omit to keep each shift's own employee)
 *   "copy_tasks": true               // optional (default true): carry hand-typed tasks and
 *                                    // hand-attached templates. Either way each copy gets
 *                                    // the template tasks right for its own date and person.
 * }
 *
 * Copies are always created as DRAFTS so the roster can be reviewed and
 * published deliberately — a bulk copy into a live roster must not notify
 * anyone by accident.
 *
 * A copy is SKIPPED and reported (never created) when it would overlap
 * another shift of the same employee — already rostered or earlier in this
 * batch — or land on their approved leave, or they are no longer active, or it
 * would start in the past, or its roster is locked. Same rules as
 * /api/rosters/copy-shifts and duplicate (lib/roster-rules.ts
 * screenPlannedShifts).
 *
 * Each copy joins the roster that covers its date; a roster is only grown or
 * created for a date nothing covers, and never overlapping another.
 *
 * Response mirrors copy-shifts so the roster's result/undo modal can be reused:
 * { copiedCount, overlapCount, overlapDetails, skipped, newShiftIds, targetStart, targetEnd }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['ids', 'target_start']);
        if (validationError) return errorResponse(validationError, 400);

        const { ids, target_start, copy_tasks = true } = body;
        const employeeOverride: string | null =
            typeof body.employee_id === 'string' && body.employee_id.trim() !== '' ? body.employee_id : null;

        if (!Array.isArray(ids) || ids.length === 0) {
            return errorResponse('Select at least one shift to copy.', 400);
        }
        if (ids.length > MAX_IDS) {
            return errorResponse(`You can copy up to ${MAX_IDS} shifts at a time.`, 400);
        }
        if (typeof target_start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(target_start)) {
            return errorResponse('target_start must be a date in YYYY-MM-DD format.', 400);
        }

        const supabase = await createClient();

        // An override employee must be this business's (1.5).
        if (employeeOverride && !(await loadBusinessEmployee(supabase, authUser.business_id, employeeOverride))) {
            return errorResponse('Employee not found in this business.', 404);
        }

        const { data: sourceShifts, error: sourceError } = await supabase
            .from('Shift')
            .select('*')
            .eq('business_id', authUser.business_id)
            .in('shift_id', ids);

        if (sourceError) return errorResponse('Failed to load the selected shifts', 500);
        if (!sourceShifts || sourceShifts.length === 0) {
            return errorResponse('None of the selected shifts could be found.', 404);
        }

        const shiftsToCopy = sourceShifts as ShiftRow[];
        const earliest = shiftsToCopy.map(s => localDateOf(s.shift_date)).sort()[0];
        const offsetDays = daysBetween(earliest, target_start);

        if (offsetDays === 0 && !employeeOverride) {
            return errorResponse('Pick a different day, or a different employee, to copy the selected shifts to.', 400);
        }

        // Where the copies will land (inclusive), keeping overnight spans.
        const planned = shiftsToCopy
            .map((s) => ({
                source: s,
                employee_id: employeeOverride ?? s.employee_id,
                ...moveShiftToDate(s, addDaysToDate(localDateOf(s.shift_date), offsetDays)),
            }))
            .sort((a, b) => a.start_time.localeCompare(b.start_time));
        const targetStart = planned.map(p => p.shift_date).sort()[0];
        const targetEnd = planned.map(p => localDateOf(p.end_time)).sort().at(-1) as string;

        const tz = await getBusinessTimezone(authUser.business_id);
        const nowLocal = businessNow(tz);
        if (targetStart < nowLocal.slice(0, 10)) {
            return errorResponse('Cannot copy shifts into the past.', 400);
        }

        // ── Screen every copy against what is already rostered, leave and
        //    employee status — one rule set for every copy path.
        let screenData;
        try {
            screenData = await loadScreenData(
                supabase,
                authUser.business_id,
                planned.map(p => p.employee_id).filter((id): id is string => !!id),
                targetStart,
                targetEnd
            );
        } catch (checkErr) {
            if (!(checkErr instanceof LeaveConflictCheckError)) console.error('Copy check failed:', checkErr);
            return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
        }

        const screened = screenPlannedShifts(planned, { ...screenData, nowLocal });
        const skipped = screened.skipped;

        // ── Roster linkage: each copy joins the roster covering its date. Only
        //    for copies that will actually be made, so a skipped copy never
        //    grows or creates a roster.
        let rosters;
        try {
            rosters = await resolveRostersForDates(supabase, authUser.business_id, authUser.user_id, screened.accepted.map(p => p.shift_date));
        } catch (rosterErr) {
            console.error('Copy roster linkage failed:', rosterErr);
            return errorResponse('Failed to create the target roster', 500);
        }
        const accepted = screened.accepted.filter(p => {
            if (!rosters.lockedDates.has(p.shift_date)) return true;
            skipped.push({ planned: p, code: 'locked', reason: `Skipped: the roster for ${p.shift_date} is locked` });
            return false;
        });

        // Client-generated ids: the source -> copy pairing for the task copy is
        // then certain, rather than relying on the order RETURNING gives (4.9).
        const rows: NewShiftRow[] = accepted.map((p) => ({
            shift_id: randomUUID(),
            business_id: authUser.business_id,
            roster_id: rosters.rosterIdByDate.get(p.shift_date)!,
            employee_id: p.employee_id,
            shift_date: p.shift_date,
            start_time: p.start_time,
            end_time: p.end_time,
            shift_type: p.source.shift_type,
            shift_status: 'draft',
        }));

        const newShiftIds = rows.map(r => r.shift_id);
        if (rows.length > 0) {
            const { error: insertError } = await supabase.from('Shift').insert(rows);
            if (insertError) {
                await deleteRostersQuietly(supabase, authUser.business_id, rosters.createdRosterIds);
                return errorResponse('Failed to copy shifts', 500);
            }

            if (copy_tasks) {
                const mappings = rows.map((row, idx) => ({
                    sourceShiftId: accepted[idx].source.shift_id,
                    targetShiftId: row.shift_id,
                }));
                await copyShiftTasks(mappings, authUser.business_id, supabase)
                    .catch(err => console.error('[Checklist] Copying shift tasks failed:', err));
            } else {
                // Not copying the source's tasks, but a new shift still gets
                // its type's default tasks — same as creating one by hand.
                await resyncShiftTasksSafely(newShiftIds, authUser.business_id, supabase, { skipStarted: false });
            }
        } else {
            // Nothing was copied: do not leave behind a roster made for it.
            await deleteRostersQuietly(supabase, authUser.business_id, rosters.createdRosterIds);
        }

        const firstRosterId = rows[0]?.roster_id;
        const { data: roster } = firstRosterId
            ? await supabase.from('Roster').select('*').eq('roster_id', firstRosterId).maybeSingle()
            : { data: null };

        return successResponse({
            roster,
            copiedCount: rows.length,
            overlapCount: skipped.length,
            overlapDetails: skipped.map(s => s.reason),
            skipped: skipped.map(s => ({ source_shift_id: s.planned.source.shift_id, code: s.code, reason: s.reason })),
            newShiftIds,
            targetStart,
            targetEnd,
        }, `Shifts copied: ${rows.length} successfully, ${skipped.length} skipped.`);
    } catch (err) {
        console.error('Copy selected shifts error:', err);
        return errorResponse('Internal server error', 500);
    }
}
