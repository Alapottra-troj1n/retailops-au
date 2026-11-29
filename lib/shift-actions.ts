import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/lib/auth';
import { getBusinessTimezone } from '@/lib/auth';
import { validateRequiredFields } from '@/lib/api-helpers';
import { businessNow, hasShiftEnded, hasShiftStarted, localDateOf, normalizeLocalTimestamp } from '@/lib/business-time';
import { checkShiftConflictWithLeave, describeLeaveBlock, LeaveConflictCheckError, ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';
import { notifyShiftUpdated, notifyShiftDeleted, notifyShiftPublished, notifyShiftsPublished } from '@/lib/notifications';
import { createAdminClient } from '@/lib/supabase/admin';
import { checkPastShiftCorrection, isPastShiftChange } from '@/lib/past-shift-correction';
import { finishPastShiftCorrection, type CorrectionFollowUp } from '@/lib/past-shift-correction-server';
import { copyTemplateTasksToShift, resyncShiftTasksSafely } from '@/lib/checklist-engine';
import { isValidShiftSpan, shiftCalendarDays, shiftsOverlap } from '@/lib/roster-rules';
import {
    deleteRostersQuietly,
    loadBusinessEmployee,
    loadBusinessRoster,
    releaseSwapTargets,
    resolveRostersForDates,
    ROSTER_LOCKED_MESSAGE,
    screenForPublish,
    screenShiftsForDelete,
    shiftTimeLabel,
    syncRosterStatus,
} from '@/lib/roster-guards';
import { actionFail, actionOk, type ActionResult } from '@/lib/action-result';

/**
 * Creating, changing, deleting and publishing shifts — the rules, outside the routes.
 *
 * Moved from app/api/shift/route.ts (POST), app/api/shift/[id]/route.ts (PUT,
 * DELETE) and app/api/shift/publish-many/route.ts so the owner's WhatsApp
 * assistant changes the roster through exactly the same checks: approved
 * leave blocks, overlaps, locked rosters, past-shift corrections, roster
 * linkage, task sync and the staff notifications. See lib/action-result.ts.
 *
 * `supabase` is the route's session client or the assistant's admin client;
 * it is passed through to every helper (leave checks, notifications) that
 * would otherwise open a session the assistant does not have. Every query is
 * scoped to the actor's business. Callers have already been authorised for
 * Roster write (delete for deleteShift).
 *
 * An overlap is not an error: like the routes, these return ok with
 * data.status === 'conflict' unless `force` is set.
 */

/** Notify an employee that a published shift is no longer theirs. */
async function notifyRemoved(
    supabase: SupabaseClient,
    businessId: string,
    employeeId: string,
    shift: { shift_id: string; shift_date: string; start_time: string; end_time: string },
    why: string
) {
    const { data: emp } = await supabase.from('Employee').select('email, first_name, user_id, business_id').eq('employee_id', employeeId).eq('business_id', businessId).single();
    if (!emp) return;
    await notifyShiftDeleted(emp.email, emp.first_name, localDateOf(shift.shift_date), shiftTimeLabel(shift), emp.business_id, emp.user_id).catch(err =>
        console.error(`[Notify] ${why} notification failed for ${shift.shift_id}:`, err)
    );
}

/**
 * POST /api/shift
 *
 * Create a new shift
 * Access: Owner, Manager, Roster write
 *
 * Body:
 * {
 *   "employee_id": "uuid" (optional),
 *   "roster_id": "uuid" (optional),
 *   "shift_date": "2026-03-10",
 *   "start_time": "ISO_TIMESTAMP",
 *   "end_time": "ISO_TIMESTAMP",
 *   "shift_type": "morning" | "afternoon" | etc,
 *   "force": true,  // optional: create despite an OVERLAP. Never overrides approved leave.
 *   "correction": { "reason": "…" }  // required to add a shift that has already happened
 * }
 *
 * A shift that starts before now can only be added as a PAST SHIFT CORRECTION
 * (lib/past-shift-correction.ts): someone covered a shift nobody rostered.
 * It must be assigned to someone, is saved published (it happened), is
 * audited, sends no "you are rostered" notice, and refreshes that day's
 * pending timesheets.
 *
 * `roster_start` / `roster_end` are accepted and ignored: the roster a shift
 * belongs to is decided from its own date (9.3 — the screen's period used to
 * stretch a roster to the whole view).
 */
export async function createShift(
    supabase: SupabaseClient,
    authUser: AuthUser,
    body: Record<string, any>
): Promise<ActionResult> {
    const validationError = validateRequiredFields(body, [
        'shift_date',
        'start_time',
        'end_time',
        'shift_type',
    ]);
    if (validationError) return actionFail(400, validationError);

    const { employee_id, roster_id, shift_type, notify, force } = body;
    const shift_date = localDateOf(body.shift_date);
    const start_time = normalizeLocalTimestamp(body.start_time);
    const end_time = normalizeLocalTimestamp(body.end_time);

    if (!isValidShiftSpan({ start_time, end_time })) {
        return actionFail(400, 'start_time must be before end_time');
    }

    // "Today" and "now" are the BUSINESS's, not the server's (UTC on
    // Vercel). The past-start guard applies to every create — it used to
    // be skipped when the body carried any `id`.
    const tz = await getBusinessTimezone(authUser.business_id);
    const nowLocal = businessNow(tz);
    const wantsCorrection = body.correction !== undefined && body.correction !== null;
    const isCorrection = wantsCorrection && isPastShiftChange({ newStart: start_time, startMoved: true, nowLocal });
    if (!isCorrection) {
        if (shift_date < nowLocal.slice(0, 10)) {
            return actionFail(400, 'Cannot create shifts or rosters for past dates');
        }
        if (start_time < nowLocal) {
            return actionFail(400, 'Cannot create a shift that starts in the past.');
        }
    }

    let correctionReason = '';
    if (isCorrection) {
        if (!employee_id) {
            return actionFail(400, 'Choose who worked this shift. A past shift must be assigned to someone.');
        }
        const check = await checkPastShiftCorrection(createAdminClient(), {
            authUser,
            today: nowLocal.slice(0, 10),
            dates: [shift_date],
            employeeIds: [employee_id],
            reason: body.correction?.reason,
        });
        if (!check.ok) return actionFail(check.status, check.error);
        correctionReason = check.reason;
    }


    if (employee_id) {
        // The employee must be in this business (the FK alone runs past
        // RLS) and still active.
        const employee = await loadBusinessEmployee(supabase, authUser.business_id, employee_id);
        if (!employee) return actionFail(404, 'Employee not found in this business.');
        if (employee.status !== 'active') {
            return actionFail(409, 'This employee is no longer active and cannot be rostered.');
        }

        // 1. Approved leave is a HARD block — `force` (the owner's
        //    "Continue anyway" for an overlap) never overrides it. Every
        //    day the shift touches counts, so an overnight shift ending
        //    on a leave day is caught. The check throws rather than
        //    answering "no leave" when the read fails.
        const days = shiftCalendarDays({ start_time, end_time });
        let leaveConflicts;
        try {
            leaveConflicts = await checkShiftConflictWithLeave(authUser.business_id, employee_id, days.first, days.last, supabase);
        } catch (checkErr) {
            if (checkErr instanceof LeaveConflictCheckError) return actionFail(503, ROSTER_CHECK_FAILED_MESSAGE);
            throw checkErr;
        }
        if (leaveConflicts.length > 0) {
            return actionFail(409, describeLeaveBlock(leaveConflicts[0], shift_date));
        }

        // 2. Overlap — strict, so back-to-back shifts are allowed. This
        //    is the one check `force` may skip.
        if (!force) {
            const { data: candidates, error: overlapError } = await supabase
                .from('Shift')
                .select('shift_id, shift_date, start_time, end_time, shift_type')
                .eq('employee_id', employee_id)
                .eq('business_id', authUser.business_id)
                .lt('start_time', end_time)
                .gt('end_time', start_time)
                .limit(5);
            if (overlapError) return actionFail(503, ROSTER_CHECK_FAILED_MESSAGE);
            const overlapping = (candidates ?? []).find((c: { shift_id: string; shift_date: string; start_time: string; end_time: string; shift_type: string }) => shiftsOverlap({ start_time, end_time }, c));

            if (overlapping) {
                return actionOk({
                    status: 'conflict',
                    message: 'This employee already has an overlapping shift.',
                    conflict: {
                        shift_id: overlapping.shift_id,
                        shift_date: overlapping.shift_date,
                        start_time: overlapping.start_time,
                        end_time: overlapping.end_time,
                        shift_type: overlapping.shift_type
                    }
                }, 'Conflict detected');
            }
        }
    }

    // ====== ROSTER LINKAGE ======
    // An explicit roster_id must be this business's, cover the date and not
    // be locked. Otherwise the roster that covers the date is used (picked
    // deterministically), or a roster is grown / created for the shift's
    // own week — never an overlapping one.
    let target_roster_id: string;
    let createdRosterIds: string[] = [];
    if (roster_id) {
        const roster = await loadBusinessRoster(supabase, authUser.business_id, roster_id);
        if (!roster) return actionFail(404, 'Roster not found in this business.');
        if (roster.status === 'locked') return actionFail(409, ROSTER_LOCKED_MESSAGE);
        if (shift_date < localDateOf(roster.start_date) || shift_date > localDateOf(roster.end_date)) {
            return actionFail(400, 'The shift date is outside the selected roster.');
        }
        target_roster_id = roster.roster_id;
    } else {
        let resolved;
        try {
            resolved = await resolveRostersForDates(supabase, authUser.business_id, authUser.user_id, [shift_date]);
        } catch (rosterErr) {
            console.error('Roster linkage error:', rosterErr);
            return actionFail(400, 'Failed to create roster grouping');
        }
        if (resolved.lockedDates.has(shift_date)) return actionFail(409, ROSTER_LOCKED_MESSAGE);
        target_roster_id = resolved.rosterIdByDate.get(shift_date)!;
        createdRosterIds = resolved.createdRosterIds;
    }

    const { data: shift, error } = await supabase
        .from('Shift')
        .insert({
            business_id: authUser.business_id,
            employee_id: employee_id || null,
            roster_id: target_roster_id,
            shift_date,
            start_time,
            end_time,
            shift_type,
            // Draft by default unless notified. A past correction records a
            // shift that happened, so it counts (published) straight away.
            shift_status: notify || isCorrection ? 'published' : 'draft',
        })
        .select()
        .single();

    if (error) {
        // A roster made just for this shift must not be left behind empty.
        await deleteRostersQuietly(supabase, authUser.business_id, createdRosterIds);
        return actionFail(400, error.message);
    }

    // AUTO-ATTACH CHECKLIST TASKS — not for a past correction: tasks on a
    // day that is over could never be done, and would only read as missed.
    if (shift && !isCorrection) {
        try {
            await copyTemplateTasksToShift(shift.shift_id, shift_type, authUser.business_id, supabase);
        } catch (checklistErr) {
            // We don't block shift creation if checklist fails, but we log it
            console.error(`[Checklist] Auto-attach failed for shift ${shift.shift_id}:`, checklistErr);
        }
    }

    // A roster holding a published shift is published (whatever its old
    // published_at said — 4.2).
    if (shift && shift.shift_status === 'published') {
        await syncRosterStatus(supabase, authUser.business_id, [target_roster_id], { publishedNow: true });
    }

    // If notify is requested, trigger the single shift notification.
    // Never for a correction: nobody is being rostered for a day that is over.
    if (notify && !isCorrection && shift && shift.employee_id) {
        await notifyShiftPublished(shift.shift_id, supabase).catch(err =>
            console.error(`[Notify] Single shift publish failed for ${shift.shift_id}:`, err)
        );
    }

    let correction: CorrectionFollowUp | null = null;
    if (isCorrection && shift) {
        correction = await finishPastShiftCorrection({
            businessId: authUser.business_id,
            actorUserId: authUser.user_id,
            reason: correctionReason,
            before: null,
            after: shift,
            today: nowLocal.slice(0, 10),
        });
    }

    return actionOk(correction ? { ...shift, correction } : shift, isCorrection ? 'Past shift added' : 'Shift created successfully', 201);
}

/**
 * PUT /api/shift/[id]
 *
 * Update a shift
 * Access: Owner, Manager, Roster write
 *
 * Body:
 * {
 *   "employee_id": "uuid" | null,   // null unassigns (a reassignment to nobody)
 *   "start_time": "ISO_TIMESTAMP",
 *   "end_time": "ISO_TIMESTAMP",
 *   "shift_type": "morning",
 *   "force": true,                   // optional: save despite an OVERLAP; never overrides leave
 *   "correction": { "reason": "…" }  // required to change a shift that has already happened
 * }
 *
 * A change to the past — a published shift that has ended, or new times that
 * start before now — is a PAST SHIFT CORRECTION. It needs `correction.reason`
 * and passes the rules in lib/past-shift-correction.ts (owner, or a manager
 * the owner allowed; inside the unpaid window; no locked timesheet). It is
 * audited, nobody is told they have been "rostered", and that day's pending
 * timesheets are regenerated.
 *
 * `roster_id` is not taken from the body: the roster follows the shift's date
 * (4.7). `roster_start` / `roster_end` are ignored (9.3).
 */
export async function updateShift(
    supabase: SupabaseClient,
    authUser: AuthUser,
    id: string,
    body: Record<string, any>
): Promise<ActionResult> {
    // Check shift exists and belongs to this business
    const { data: existing, error: findError } = await supabase
        .from('Shift')
        .select('*')
        .eq('shift_id', id)
        .eq('business_id', authUser.business_id)
        .single();

    if (findError || !existing) return actionFail(404, 'Shift not found');

    // "Ended" by the BUSINESS's clock — the server's UTC clock left a
    // published shift editable for ~10 hours after it finished.
    const tz = await getBusinessTimezone(authUser.business_id);
    const nowLocal = businessNow(tz);
    // A correction is asked for explicitly. Without one, the past stays
    // frozen exactly as before.
    const wantsCorrection = body.correction !== undefined && body.correction !== null;
    if (!wantsCorrection && existing.shift_status !== 'draft' && hasShiftEnded(existing, nowLocal)) {
        return actionFail(400, 'Cannot update a shift that has already ended.');
    }
    // A published shift under way is being worked against: taking it back
    // to draft would hide it from the person working it (and cancel it on
    // them) mid-shift.
    if (existing.shift_status === 'published' && body.shift_status === 'draft' && !body.notify && hasShiftStarted(existing, nowLocal)) {
        return actionFail(400, 'Cannot move a shift back to draft once it has started.');
    }

    if (existing.roster_id) {
        const currentRoster = await loadBusinessRoster(supabase, authUser.business_id, existing.roster_id);
        if (currentRoster?.status === 'locked') return actionFail(409, ROSTER_LOCKED_MESSAGE);
    }

    const updateData: Record<string, unknown> = {};
    const allowedFields = [
        'employee_id',
        'shift_date',
        'start_time',
        'end_time',
        'shift_type',
        'shift_status',
    ];

    for (const field of allowedFields) {
        if (body[field] !== undefined) {
            updateData[field] = body[field];
        }
    }
    if (updateData.employee_id === '') updateData.employee_id = null;
    if (updateData.shift_status !== undefined && updateData.shift_status !== 'draft' && updateData.shift_status !== 'published') {
        return actionFail(400, 'shift_status must be draft or published');
    }
    if (updateData.start_time !== undefined) updateData.start_time = normalizeLocalTimestamp(String(updateData.start_time));
    if (updateData.end_time !== undefined) updateData.end_time = normalizeLocalTimestamp(String(updateData.end_time));
    if (updateData.shift_date !== undefined) updateData.shift_date = localDateOf(String(updateData.shift_date));

    if (Object.keys(updateData).length === 0 && !body.notify) {
        return actionFail(400, 'No valid fields to update');
    }

    const newStart = normalizeLocalTimestamp((updateData.start_time as string) || existing.start_time);
    const newEnd = normalizeLocalTimestamp((updateData.end_time as string) || existing.end_time);
    const newShiftDate = (updateData.shift_date as string) || localDateOf(existing.shift_date);
    // `employee_id: null` is an UNASSIGN — a reassignment to nobody. It
    // used to read as "unchanged" (`null || existing`), so the checks ran
    // against the old employee and they were never told.
    const employeeChanged = updateData.employee_id !== undefined && (updateData.employee_id ?? null) !== (existing.employee_id ?? null);
    const newEmployee: string | null = updateData.employee_id !== undefined
        ? (updateData.employee_id as string | null)
        : existing.employee_id;
    const startMoved = newStart !== normalizeLocalTimestamp(existing.start_time);
    const timesChanged = startMoved || newEnd !== normalizeLocalTimestamp(existing.end_time);
    const force = body.force === true;

    // Same rules as creating a shift (2.3): the end after the start, and a
    // shift is not moved to START in the past. Only a MOVED start counts: a
    // shift under way started in the past already, and changing its end
    // time or its person must not be refused for that — it was, which made
    // an in-progress shift impossible to swap or extend.
    if (!isValidShiftSpan({ start_time: newStart, end_time: newEnd })) {
        return actionFail(400, 'start_time must be before end_time');
    }
    if (!wantsCorrection && startMoved && newStart < nowLocal) {
        return actionFail(400, 'Cannot move a shift to start in the past.');
    }

    // ── Past shift correction ──
    const isCorrection = wantsCorrection && isPastShiftChange({ existing, newStart, startMoved, nowLocal });
    let correctionReason = '';
    if (isCorrection) {
        // A day that is over cannot be un-rostered by going back to draft:
        // it would silently drop the hours from pay. Unassign or delete it.
        if (existing.shift_status === 'published' && updateData.shift_status === 'draft') {
            return actionFail(400, 'A past shift cannot be moved back to draft.');
        }
        const check = await checkPastShiftCorrection(createAdminClient(), {
            authUser,
            today: nowLocal.slice(0, 10),
            dates: [localDateOf(existing.shift_date), newShiftDate],
            employeeIds: [existing.employee_id, newEmployee],
            reason: body.correction?.reason,
        });
        if (!check.ok) return actionFail(check.status, check.error);
        correctionReason = check.reason;
    }

    // Publishing a draft is checked like a change: it is when the person
    // is told to turn up.
    const becomingPublished = existing.shift_status !== 'published' && (Boolean(body.notify) || updateData.shift_status === 'published');

    if (newEmployee && (employeeChanged || timesChanged || becomingPublished)) {
        if (employeeChanged || becomingPublished) {
            const employee = await loadBusinessEmployee(supabase, authUser.business_id, newEmployee);
            if (!employee) return actionFail(404, 'Employee not found in this business.');
            if (employee.status !== 'active') {
                return actionFail(409, 'This employee is no longer active and cannot be rostered.');
            }
        }

        // 1. Approved leave — a hard block that `force` never overrides,
        //    on any day the shift touches.
        const days = shiftCalendarDays({ start_time: newStart, end_time: newEnd });
        let leaveConflicts;
        try {
            leaveConflicts = await checkShiftConflictWithLeave(authUser.business_id, newEmployee, days.first, days.last, supabase);
        } catch (checkErr) {
            if (checkErr instanceof LeaveConflictCheckError) return actionFail(503, ROSTER_CHECK_FAILED_MESSAGE);
            throw checkErr;
        }
        if (leaveConflicts.length > 0) {
            return actionFail(409, describeLeaveBlock(leaveConflicts[0], newShiftDate));
        }

        // 2. Overlap (strict; back-to-back is fine) — `force` may skip it.
        if (!force) {
            const { data: candidates, error: overlapError } = await supabase
                .from('Shift')
                .select('shift_id, shift_date, start_time, end_time, shift_type')
                .eq('employee_id', newEmployee)
                .eq('business_id', authUser.business_id)
                .neq('shift_id', id)
                .lt('start_time', newEnd)
                .gt('end_time', newStart)
                .limit(5);
            if (overlapError) return actionFail(503, ROSTER_CHECK_FAILED_MESSAGE);
            const overlapping = (candidates ?? []).find((c: { shift_id: string; shift_date: string; start_time: string; end_time: string; shift_type: string }) => shiftsOverlap({ start_time: newStart, end_time: newEnd }, c));

            if (overlapping) {
                return actionOk({
                    status: 'conflict',
                    message: 'This update creates an overlapping shift for the employee.',
                    conflict: {
                        shift_id: overlapping.shift_id,
                        shift_date: overlapping.shift_date,
                        start_time: overlapping.start_time,
                        end_time: overlapping.end_time,
                        shift_type: overlapping.shift_type
                    }
                }, 'Conflict detected');
            }
        }
    }

    // ── The roster follows the date (4.7) ──
    // Moved into a date another roster covers: the shift now belongs to
    // THAT roster, so its publish and delete see it. Only a date no roster
    // covers grows a roster — to the shift's own week, never to the view.
    let createdRosterIds: string[] = [];
    const dateChanged = newShiftDate !== localDateOf(existing.shift_date);
    if (dateChanged || !existing.roster_id) {
        let resolved;
        try {
            resolved = await resolveRostersForDates(supabase, authUser.business_id, authUser.user_id, [newShiftDate]);
        } catch (rosterErr) {
            console.error('Roster linkage error:', rosterErr);
            return actionFail(400, 'Failed to update the roster for this shift');
        }
        if (resolved.lockedDates.has(newShiftDate)) return actionFail(409, ROSTER_LOCKED_MESSAGE);
        const targetRosterId = resolved.rosterIdByDate.get(newShiftDate);
        if (targetRosterId && targetRosterId !== existing.roster_id) updateData.roster_id = targetRosterId;
        createdRosterIds = resolved.createdRosterIds;
    }

    updateData.updated_at = new Date().toISOString();

    if (body.notify) {
        updateData.shift_status = 'published';
    }
    // A correction records what happened; it does not roster anyone.
    const sendRosterNotices = !isCorrection;

    const { data: updated, error } = await supabase
        .from('Shift')
        .update(updateData)
        .eq('shift_id', id)
        .eq('business_id', authUser.business_id)
        .select()
        .single();

    if (error) {
        await deleteRostersQuietly(supabase, authUser.business_id, createdRosterIds);
        return actionFail(400, error.message);
    }

    // Roster status follows its shifts, for the roster it left and the
    // roster it is in now (4.2).
    const isNowPublished = updated.shift_status === 'published';
    const wasAlreadyPublished = existing.shift_status === 'published';
    await syncRosterStatus(
        supabase,
        authUser.business_id,
        [existing.roster_id, updated.roster_id],
        { publishedNow: isNowPublished && !wasAlreadyPublished }
    );

    // Deputy-style: edits to a published shift are live, so the people
    // affected are told.
    const oldEmpId: string | null = existing.employee_id ?? null;
    const newEmpId: string | null = updated.employee_id ?? null;

    if (!sendRosterNotices) {
        // Told by finishPastShiftCorrection below, in words that fit a
        // day that is over.
    } else if (isNowPublished) {
        if (!wasAlreadyPublished) {
            // NEW PUBLISH
            if (newEmpId) {
                await notifyShiftPublished(id, supabase).catch((err: Error) =>
                    console.error(`[Notify] new shift assigned email failed for ${id}:`, err)
                );
            }
        } else if (newEmpId !== oldEmpId) {
            // REASSIGNMENT (or unassignment) of an already published shift:
            // the old employee loses it, the new one (if any) gains it.
            if (oldEmpId) await notifyRemoved(supabase, authUser.business_id, oldEmpId, existing, 'old shift removed');
            if (newEmpId) {
                await notifyShiftPublished(id, supabase).catch((err: Error) =>
                    console.error(`[Notify] new shift assigned email failed for ${id}:`, err)
                );
            }
        } else if (body.notify === false) {
            // Plain "Update" on a published shift: save quietly. The roster
            // dialog sends notify:true for "Publish Update" when staff
            // should be told; callers that send no notify flag at all
            // (drag-to-move) keep notifying as before.
        } else if (oldEmpId && (timesChanged || dateChanged || updateData.shift_type !== undefined && updateData.shift_type !== existing.shift_type)) {
            // Same employee, something they care about changed
            const { data: currentEmp } = await supabase.from('Employee').select('user_id, business_id').eq('employee_id', oldEmpId).eq('business_id', authUser.business_id).single();
            if (currentEmp) {
                await notifyShiftUpdated(
                    id, existing.start_time, existing.end_time, currentEmp.business_id, currentEmp.user_id,
                    // Lets a type- or date-only change be described, and a
                    // save that changed nothing stay silent.
                    { shift_type: existing.shift_type, shift_date: existing.shift_date },
                    supabase
                ).catch((err: Error) =>
                    console.error(`[Notify] shift update email failed for ${id}:`, err)
                );
            }
        }
    } else if (wasAlreadyPublished && oldEmpId) {
        // Reverted from published to draft (effectively cancelled)
        await notifyRemoved(supabase, authUser.business_id, oldEmpId, existing, 'shift cancellation');
    }

    // A shift's template tasks depend on its type, date and person. When
    // any of those changed, bring the tasks back in line (pending ones only;
    // ticked and hand-typed tasks are kept, started shifts are left alone).
    const tasksAffected =
        (updateData.shift_type !== undefined && String(updateData.shift_type).toLowerCase() !== String(existing.shift_type ?? '').toLowerCase()) ||
        dateChanged ||
        employeeChanged;
    const task_sync = tasksAffected
        ? await resyncShiftTasksSafely([id], authUser.business_id, supabase)
        : null;

    let correction: CorrectionFollowUp | null = null;
    if (isCorrection) {
        correction = await finishPastShiftCorrection({
            businessId: authUser.business_id,
            actorUserId: authUser.user_id,
            reason: correctionReason,
            before: existing,
            after: updated,
            today: nowLocal.slice(0, 10),
        });
    }

    return actionOk({ ...updated, task_sync: task_sync?.perShift[id] ?? null, correction }, isCorrection ? 'Past shift corrected' : 'Shift updated successfully');
}

/**
 * Delete a shift. Refused once a published shift has started, while it is
 * being worked, or when its roster is locked.
 */
export async function deleteShift(
    supabase: SupabaseClient,
    authUser: AuthUser,
    id: string
): Promise<ActionResult<null>> {
    const { data: shift, error: findError } = await supabase
        .from('Shift')
        .select('*')
        .eq('shift_id', id)
        .eq('business_id', authUser.business_id)
        .single();

    if (findError || !shift) return actionFail(404, 'Shift not found');

    // Business clock: a started published shift is never deleted, and no
    // shift (draft included) that is being worked — clock-in or acted-on
    // tasks — since the delete would cascade those tasks away.
    const tz = await getBusinessTimezone(authUser.business_id);
    let screened;
    try {
        screened = await screenShiftsForDelete(supabase, authUser.business_id, [shift], businessNow(tz), tz);
    } catch (checkErr) {
        console.error('Delete shift check error:', checkErr);
        return actionFail(503, ROSTER_CHECK_FAILED_MESSAGE);
    }
    if (screened.refused.length > 0) {
        const reason = screened.refused[0].reason;
        return actionFail(400, reason.startsWith('Published') ? 'Cannot delete a shift that has already started.' : `Cannot delete this shift: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}.`);
    }

    if (shift.roster_id) {
        const roster = await loadBusinessRoster(supabase, authUser.business_id, shift.roster_id);
        if (roster?.status === 'locked') return actionFail(409, ROSTER_LOCKED_MESSAGE);
    }

    // A swap request that offered this shift as its TARGET would block
    // the delete through its FK (4.3): cancel those first.
    const released = await releaseSwapTargets(supabase, authUser.business_id, [id]);
    if (released.error) return actionFail(500, `Could not clear swap requests for this shift: ${released.error}`);

    const { error: deleteError } = await supabase
        .from('Shift')
        .delete()
        .eq('shift_id', id)
        .eq('business_id', authUser.business_id);

    if (deleteError) return actionFail(400, deleteError.message);

    // Roster status follows what is left in it: back to draft (and
    // published_at cleared) once empty or holding no published shift.
    await syncRosterStatus(supabase, authUser.business_id, [shift.roster_id]);

    // Deputy-style: if the shift was published, notify the employee it was removed (non-blocking)
    if (shift.shift_status === 'published' && shift.employee_id) {
        await notifyRemoved(supabase, authUser.business_id, shift.employee_id, shift, 'shift delete');
    }

    return actionOk(null, 'Shift deleted successfully');
}

interface ShiftRow {
    shift_id: string;
    employee_id: string | null;
    roster_id: string | null;
    shift_status: string;
    shift_date: string;
    start_time: string;
    end_time: string;
    Roster: { status: string | null } | null;
}

/**
 * POST /api/shift/publish-many
 *
 * Publishes a hand-picked set of draft shifts (the roster's bulk selection).
 * Already-published shifts are left alone and reported as skipped. Each
 * affected roster is marked published, and every assigned employee is
 * notified exactly as a single-shift publish would.
 *
 * Refused and reported, never published: a shift whose employee is on
 * approved leave that day or no longer active (3.2), and a shift in a locked
 * roster.
 *
 * Access: Owner, Manager, Roster write ("My Shifts" no longer publishes — 1.2).
 *
 * Body: { "ids": ["uuid", ...] }
 * Response: { publishedCount, skippedCount, notifiedCount, refused: [{ shift_id, reason }] }
 */
export async function publishShifts(
    supabase: SupabaseClient,
    authUser: AuthUser,
    ids: string[]
): Promise<ActionResult> {
    if (!Array.isArray(ids) || ids.length === 0) {
        return actionFail(400, 'Select at least one shift to publish.');
    }


    const { data, error: loadError } = await supabase
        .from('Shift')
        .select('shift_id, employee_id, roster_id, shift_status, shift_date, start_time, end_time, Roster:roster_id(status)')
        .eq('business_id', authUser.business_id)
        .in('shift_id', ids);
    if (loadError) return actionFail(500, 'Failed to load shifts');

    const shifts = (data ?? []) as unknown as ShiftRow[];
    const drafts = shifts.filter(s => s.shift_status !== 'published');
    const skippedCount = shifts.length - drafts.length;

    const refused: Array<{ shift_id: string; reason: string }> = [];
    const unlocked = drafts.filter(s => {
        if (s.Roster?.status !== 'locked') return true;
        refused.push({ shift_id: s.shift_id, reason: 'The roster is locked' });
        return false;
    });

    let toPublish: ShiftRow[];
    try {
        const screened = await screenForPublish(supabase, authUser.business_id, unlocked);
        toPublish = screened.publishable;
        refused.push(...screened.refused);
    } catch (checkErr) {
        console.error('Bulk publish check failed:', checkErr);
        return actionFail(503, ROSTER_CHECK_FAILED_MESSAGE);
    }

    if (toPublish.length === 0) {
        return actionOk({ publishedCount: 0, skippedCount, notifiedCount: 0, refused }, refused.length > 0
                ? `No shifts published: ${refused.map(r => r.reason).join('; ')}`
                : 'Every selected shift is already published');
    }

    const now = new Date().toISOString();
    const publishIds = toPublish.map(s => s.shift_id);

    // 1. Publish the shifts
    const { error: updateError } = await supabase
        .from('Shift')
        .update({ shift_status: 'published', updated_at: now })
        .eq('business_id', authUser.business_id)
        .in('shift_id', publishIds);
    if (updateError) return actionFail(400, updateError.message);

    // 2. A roster holding a published shift is itself published, and
    //    published_at is stamped on every publish (4.2 / 4.5).
    await syncRosterStatus(supabase, authUser.business_id, toPublish.map(s => s.roster_id), { publishedNow: true });

    // 3. One notification per person for everything published for them
    //    just now; anyone with no phone registered is named back.
    const assigned = toPublish.filter(s => s.employee_id);
    const told = await notifyShiftsPublished(assigned.map(s => s.shift_id), supabase);
    const { noDevice } = told;

    const parts = [`${toPublish.length} shift(s) published`];
    if (skippedCount > 0) parts.push(`${skippedCount} already published`);
    if (refused.length > 0) parts.push(`${refused.length} not published`);
    if (noDevice.length > 0) parts.push(`no phone notifications for ${noDevice.join(', ')} (not turned on)`);
    return actionOk({
        publishedCount: toPublish.length,
        skippedCount,
        notifiedCount: assigned.length,
        notifiedEmployeeCount: told.employeeCount,
        noDevice,
        refused,
    }, parts.join(', '));
}
