import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { businessNow, hasShiftEnded, hasShiftStarted, localDateOf, normalizeLocalTimestamp } from '@/lib/business-time';
import { checkShiftConflictWithLeave, describeLeaveBlock, LeaveConflictCheckError, ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';
import { notifyShiftUpdated, notifyShiftDeleted, notifyShiftPublished } from '@/lib/notifications';
import { createAdminClient } from '@/lib/supabase/admin';
import { checkPastShiftCorrection, isPastShiftChange } from '@/lib/past-shift-correction';
import { finishPastShiftCorrection, type CorrectionFollowUp } from '@/lib/past-shift-correction-server';
import { resyncShiftTasksSafely } from '@/lib/checklist-engine';
import { isValidShiftSpan, shiftCalendarDays, shiftsOverlap } from '@/lib/roster-rules';
import {
    authoriseShiftRead,
    callerEmployeeId,
    deleteRostersQuietly,
    loadBusinessEmployee,
    loadBusinessRoster,
    releaseSwapTargets,
    resolveRostersForDates,
    ROSTER_LOCKED_MESSAGE,
    screenShiftsForDelete,
    shiftTimeLabel,
    syncRosterStatus,
} from '@/lib/roster-guards';

/*
 * The roster's shift surface. Writing needs 'roster' (ROSTER_AUDIT.md 1.2) —
 * "My Shifts" is a person's OWN shifts and no longer edits anyone's. Reading
 * is scoped by authoriseShiftRead: My Shifts may read its own published shift.
 */

interface RouteParams {
    params: Promise<{ id: string }>;
}

/** Notify an employee that a published shift is no longer theirs. */
async function notifyRemoved(
    supabase: Awaited<ReturnType<typeof createClient>>,
    employeeId: string,
    shift: { shift_id: string; shift_date: string; start_time: string; end_time: string },
    why: string
) {
    const { data: emp } = await supabase.from('Employee').select('email, first_name, user_id, business_id').eq('employee_id', employeeId).single();
    if (!emp) return;
    await notifyShiftDeleted(emp.email, emp.first_name, localDateOf(shift.shift_date), shiftTimeLabel(shift), emp.business_id, emp.user_id).catch(err =>
        console.error(`[Notify] ${why} notification failed for ${shift.shift_id}:`, err)
    );
}

/**
 * GET /api/shift/[id]
 *
 * Get a specific shift
 * Access: Owner, Manager, Supervisor (read-only), Roster read; Attendance
 * (published only); My Shifts (own published shift only)
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
    try {
        const auth = await authoriseShiftRead();
        if (!auth) return errorResponse('Unauthorized', 401);
        const { authUser, scope } = auth;

        const { id } = await params;
        const supabase = await createClient();

        const { data: shift, error } = await supabase
            .from('Shift')
            .select('*, Employee:employee_id(employee_id, first_name, last_name, role_title), Roster:roster_id(*)')
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (error || !shift) return errorResponse('Shift not found', 404);

        // Out of scope reads look exactly like a missing shift.
        if (scope !== 'all' && shift.shift_status !== 'published') return errorResponse('Shift not found', 404);
        if (scope === 'own' && shift.employee_id !== (await callerEmployeeId(authUser, supabase))) {
            return errorResponse('Shift not found', 404);
        }

        return successResponse(shift);
    } catch (err) {
        console.error('Get shift error:', err);
        return errorResponse('Internal server error', 500);
    }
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
export async function PUT(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const supabase = await createClient();

        // Check shift exists and belongs to this business
        const { data: existing, error: findError } = await supabase
            .from('Shift')
            .select('*')
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (findError || !existing) return errorResponse('Shift not found', 404);

        // "Ended" by the BUSINESS's clock — the server's UTC clock left a
        // published shift editable for ~10 hours after it finished.
        const tz = await getBusinessTimezone(authUser.business_id);
        const nowLocal = businessNow(tz);
        // A correction is asked for explicitly. Without one, the past stays
        // frozen exactly as before.
        const wantsCorrection = body.correction !== undefined && body.correction !== null;
        if (!wantsCorrection && existing.shift_status !== 'draft' && hasShiftEnded(existing, nowLocal)) {
            return errorResponse('Cannot update a shift that has already ended.', 400);
        }
        // A published shift under way is being worked against: taking it back
        // to draft would hide it from the person working it (and cancel it on
        // them) mid-shift.
        if (existing.shift_status === 'published' && body.shift_status === 'draft' && !body.notify && hasShiftStarted(existing, nowLocal)) {
            return errorResponse('Cannot move a shift back to draft once it has started.', 400);
        }

        if (existing.roster_id) {
            const currentRoster = await loadBusinessRoster(supabase, authUser.business_id, existing.roster_id);
            if (currentRoster?.status === 'locked') return errorResponse(ROSTER_LOCKED_MESSAGE, 409);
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
            return errorResponse('shift_status must be draft or published', 400);
        }
        if (updateData.start_time !== undefined) updateData.start_time = normalizeLocalTimestamp(String(updateData.start_time));
        if (updateData.end_time !== undefined) updateData.end_time = normalizeLocalTimestamp(String(updateData.end_time));
        if (updateData.shift_date !== undefined) updateData.shift_date = localDateOf(String(updateData.shift_date));

        if (Object.keys(updateData).length === 0 && !body.notify) {
            return errorResponse('No valid fields to update', 400);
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
            return errorResponse('start_time must be before end_time', 400);
        }
        if (!wantsCorrection && startMoved && newStart < nowLocal) {
            return errorResponse('Cannot move a shift to start in the past.', 400);
        }

        // ── Past shift correction ──
        const isCorrection = wantsCorrection && isPastShiftChange({ existing, newStart, startMoved, nowLocal });
        let correctionReason = '';
        if (isCorrection) {
            // A day that is over cannot be un-rostered by going back to draft:
            // it would silently drop the hours from pay. Unassign or delete it.
            if (existing.shift_status === 'published' && updateData.shift_status === 'draft') {
                return errorResponse('A past shift cannot be moved back to draft.', 400);
            }
            const check = await checkPastShiftCorrection(createAdminClient(), {
                authUser,
                today: nowLocal.slice(0, 10),
                dates: [localDateOf(existing.shift_date), newShiftDate],
                employeeIds: [existing.employee_id, newEmployee],
                reason: body.correction?.reason,
            });
            if (!check.ok) return errorResponse(check.error, check.status);
            correctionReason = check.reason;
        }

        // Publishing a draft is checked like a change: it is when the person
        // is told to turn up.
        const becomingPublished = existing.shift_status !== 'published' && (Boolean(body.notify) || updateData.shift_status === 'published');

        if (newEmployee && (employeeChanged || timesChanged || becomingPublished)) {
            if (employeeChanged || becomingPublished) {
                const employee = await loadBusinessEmployee(supabase, authUser.business_id, newEmployee);
                if (!employee) return errorResponse('Employee not found in this business.', 404);
                if (employee.status !== 'active') {
                    return errorResponse('This employee is no longer active and cannot be rostered.', 409);
                }
            }

            // 1. Approved leave — a hard block that `force` never overrides,
            //    on any day the shift touches.
            const days = shiftCalendarDays({ start_time: newStart, end_time: newEnd });
            let leaveConflicts;
            try {
                leaveConflicts = await checkShiftConflictWithLeave(authUser.business_id, newEmployee, days.first, days.last);
            } catch (checkErr) {
                if (checkErr instanceof LeaveConflictCheckError) return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
                throw checkErr;
            }
            if (leaveConflicts.length > 0) {
                return errorResponse(describeLeaveBlock(leaveConflicts[0], newShiftDate), 409);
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
                if (overlapError) return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
                const overlapping = (candidates ?? []).find((c: { shift_id: string; shift_date: string; start_time: string; end_time: string; shift_type: string }) => shiftsOverlap({ start_time: newStart, end_time: newEnd }, c));

                if (overlapping) {
                    return successResponse({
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
                return errorResponse('Failed to update the roster for this shift', 400);
            }
            if (resolved.lockedDates.has(newShiftDate)) return errorResponse(ROSTER_LOCKED_MESSAGE, 409);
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
            return errorResponse(error.message, 400);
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
                    await notifyShiftPublished(id).catch((err: Error) =>
                        console.error(`[Notify] new shift assigned email failed for ${id}:`, err)
                    );
                }
            } else if (newEmpId !== oldEmpId) {
                // REASSIGNMENT (or unassignment) of an already published shift:
                // the old employee loses it, the new one (if any) gains it.
                if (oldEmpId) await notifyRemoved(supabase, oldEmpId, existing, 'old shift removed');
                if (newEmpId) {
                    await notifyShiftPublished(id).catch((err: Error) =>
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
                const { data: currentEmp } = await supabase.from('Employee').select('user_id, business_id').eq('employee_id', oldEmpId).single();
                if (currentEmp) {
                    await notifyShiftUpdated(
                        id, existing.start_time, existing.end_time, currentEmp.business_id, currentEmp.user_id,
                        // Lets a type- or date-only change be described, and a
                        // save that changed nothing stay silent.
                        { shift_type: existing.shift_type, shift_date: existing.shift_date }
                    ).catch((err: Error) =>
                        console.error(`[Notify] shift update email failed for ${id}:`, err)
                    );
                }
            }
        } else if (wasAlreadyPublished && oldEmpId) {
            // Reverted from published to draft (effectively cancelled)
            await notifyRemoved(supabase, oldEmpId, existing, 'shift cancellation');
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

        return successResponse(
            { ...updated, task_sync: task_sync?.perShift[id] ?? null, correction },
            isCorrection ? 'Past shift corrected' : 'Shift updated successfully'
        );
    } catch (err) {
        console.error('Update shift error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/shift/[id]
 *
 * Delete a shift
 * Access: Owner, Manager, Roster full access
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('roster', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        const { data: shift, error: findError } = await supabase
            .from('Shift')
            .select('*')
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (findError || !shift) return errorResponse('Shift not found', 404);

        // Business clock: a started published shift is never deleted, and no
        // shift (draft included) that is being worked — clock-in or acted-on
        // tasks — since the delete would cascade those tasks away.
        const tz = await getBusinessTimezone(authUser.business_id);
        let screened;
        try {
            screened = await screenShiftsForDelete(supabase, authUser.business_id, [shift], businessNow(tz), tz);
        } catch (checkErr) {
            console.error('Delete shift check error:', checkErr);
            return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
        }
        if (screened.refused.length > 0) {
            const reason = screened.refused[0].reason;
            return errorResponse(
                reason.startsWith('Published') ? 'Cannot delete a shift that has already started.' : `Cannot delete this shift: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}.`,
                400
            );
        }

        if (shift.roster_id) {
            const roster = await loadBusinessRoster(supabase, authUser.business_id, shift.roster_id);
            if (roster?.status === 'locked') return errorResponse(ROSTER_LOCKED_MESSAGE, 409);
        }

        // A swap request that offered this shift as its TARGET would block
        // the delete through its FK (4.3): cancel those first.
        const released = await releaseSwapTargets(supabase, authUser.business_id, [id]);
        if (released.error) return errorResponse(`Could not clear swap requests for this shift: ${released.error}`, 500);

        const { error: deleteError } = await supabase
            .from('Shift')
            .delete()
            .eq('shift_id', id)
            .eq('business_id', authUser.business_id);

        if (deleteError) return errorResponse(deleteError.message, 400);

        // Roster status follows what is left in it: back to draft (and
        // published_at cleared) once empty or holding no published shift.
        await syncRosterStatus(supabase, authUser.business_id, [shift.roster_id]);

        // Deputy-style: if the shift was published, notify the employee it was removed (non-blocking)
        if (shift.shift_status === 'published' && shift.employee_id) {
            await notifyRemoved(supabase, shift.employee_id, shift, 'shift delete');
        }

        return successResponse(null, 'Shift deleted successfully');
    } catch (err) {
        console.error('Delete shift error:', err);
        return errorResponse('Internal server error', 500);
    }
}
