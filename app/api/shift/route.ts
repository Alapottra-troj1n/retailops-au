import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { businessNow, localDateOf, normalizeLocalTimestamp } from '@/lib/business-time';
import { checkShiftConflictWithLeave, describeLeaveBlock, LeaveConflictCheckError, ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';
import { notifyShiftPublished } from '@/lib/notifications';
import { createAdminClient } from '@/lib/supabase/admin';
import { checkPastShiftCorrection, isPastShiftChange } from '@/lib/past-shift-correction';
import { finishPastShiftCorrection, type CorrectionFollowUp } from '@/lib/past-shift-correction-server';
import { copyTemplateTasksToShift } from '@/lib/checklist-engine';
import { isValidShiftSpan, shiftCalendarDays, shiftsOverlap } from '@/lib/roster-rules';
import {
    authoriseShiftRead,
    callerEmployeeId,
    deleteRostersQuietly,
    loadBusinessEmployee,
    loadBusinessRoster,
    resolveRostersForDates,
    ROSTER_LOCKED_MESSAGE,
    syncRosterStatus,
} from '@/lib/roster-guards';

/*
 * The roster's shift surface. Creating, editing, deleting, copying and
 * publishing shifts is ROSTER work and needs 'roster' (ROSTER_AUDIT.md 1.2):
 * "My Shifts" used to be accepted here too, which let a role meant for a
 * person's own shifts create, reassign and publish anyone's.
 *
 * Reads are scoped by what the caller holds — see authoriseShiftRead: the
 * roster sees every shift, Attendance sees published ones, and My Shifts sees
 * only the caller's own published shifts.
 */

/**
 * GET /api/shift
 *
 * List shifts based on filters
 * Access: Owner, Manager, Supervisor (read-only), Roster read; Attendance
 * (published only); My Shifts (own published only)
 */
export async function GET(request: NextRequest) {
    try {
        const auth = await authoriseShiftRead();
        if (!auth) return errorResponse('Unauthorized', 401);
        const { authUser, scope } = auth;

        const { searchParams } = new URL(request.url);
        const employee_id = searchParams.get('employee_id');
        const roster_id = searchParams.get('roster_id');
        const from_date = searchParams.get('from');
        const to_date = searchParams.get('to');

        const supabase = await createClient();

        let query = supabase
            .from('Shift')
            .select('*, Employee:employee_id(employee_id, first_name, last_name, role_title), Roster:roster_id(*), ShiftChecklistItem(status)')
            .eq('business_id', authUser.business_id)
            .order('shift_date', { ascending: false });

        if (scope !== 'all') query = query.eq('shift_status', 'published');
        if (scope === 'own') {
            const ownId = await callerEmployeeId(authUser, supabase);
            if (!ownId) return successResponse([], 'Found 0 shift(s)');
            query = query.eq('employee_id', ownId);
        }

        if (employee_id) query = query.eq('employee_id', employee_id);
        if (roster_id) query = query.eq('roster_id', roster_id);
        if (from_date) query = query.gte('shift_date', from_date);
        if (to_date) query = query.lte('shift_date', to_date);

        const { data: shifts, error } = await query;

        if (error) return errorResponse(error.message, 400);

        return successResponse(shifts, `Found ${shifts.length} shift(s)`);
    } catch (err) {
        console.error('List shifts error:', err);
        return errorResponse('Internal server error', 500);
    }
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
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, [
            'shift_date',
            'start_time',
            'end_time',
            'shift_type',
        ]);
        if (validationError) return errorResponse(validationError, 400);

        const { employee_id, roster_id, shift_type, notify, force } = body;
        const shift_date = localDateOf(body.shift_date);
        const start_time = normalizeLocalTimestamp(body.start_time);
        const end_time = normalizeLocalTimestamp(body.end_time);

        if (!isValidShiftSpan({ start_time, end_time })) {
            return errorResponse('start_time must be before end_time', 400);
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
                return errorResponse('Cannot create shifts or rosters for past dates', 400);
            }
            if (start_time < nowLocal) {
                return errorResponse('Cannot create a shift that starts in the past.', 400);
            }
        }

        let correctionReason = '';
        if (isCorrection) {
            if (!employee_id) {
                return errorResponse('Choose who worked this shift. A past shift must be assigned to someone.', 400);
            }
            const check = await checkPastShiftCorrection(createAdminClient(), {
                authUser,
                today: nowLocal.slice(0, 10),
                dates: [shift_date],
                employeeIds: [employee_id],
                reason: body.correction?.reason,
            });
            if (!check.ok) return errorResponse(check.error, check.status);
            correctionReason = check.reason;
        }

        const supabase = await createClient();

        if (employee_id) {
            // The employee must be in this business (the FK alone runs past
            // RLS) and still active.
            const employee = await loadBusinessEmployee(supabase, authUser.business_id, employee_id);
            if (!employee) return errorResponse('Employee not found in this business.', 404);
            if (employee.status !== 'active') {
                return errorResponse('This employee is no longer active and cannot be rostered.', 409);
            }

            // 1. Approved leave is a HARD block — `force` (the owner's
            //    "Continue anyway" for an overlap) never overrides it. Every
            //    day the shift touches counts, so an overnight shift ending
            //    on a leave day is caught. The check throws rather than
            //    answering "no leave" when the read fails.
            const days = shiftCalendarDays({ start_time, end_time });
            let leaveConflicts;
            try {
                leaveConflicts = await checkShiftConflictWithLeave(authUser.business_id, employee_id, days.first, days.last);
            } catch (checkErr) {
                if (checkErr instanceof LeaveConflictCheckError) return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
                throw checkErr;
            }
            if (leaveConflicts.length > 0) {
                return errorResponse(describeLeaveBlock(leaveConflicts[0], shift_date), 409);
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
                if (overlapError) return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
                const overlapping = (candidates ?? []).find((c: { shift_id: string; shift_date: string; start_time: string; end_time: string; shift_type: string }) => shiftsOverlap({ start_time, end_time }, c));

                if (overlapping) {
                    return successResponse({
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
            if (!roster) return errorResponse('Roster not found in this business.', 404);
            if (roster.status === 'locked') return errorResponse(ROSTER_LOCKED_MESSAGE, 409);
            if (shift_date < localDateOf(roster.start_date) || shift_date > localDateOf(roster.end_date)) {
                return errorResponse('The shift date is outside the selected roster.', 400);
            }
            target_roster_id = roster.roster_id;
        } else {
            let resolved;
            try {
                resolved = await resolveRostersForDates(supabase, authUser.business_id, authUser.user_id, [shift_date]);
            } catch (rosterErr) {
                console.error('Roster linkage error:', rosterErr);
                return errorResponse('Failed to create roster grouping', 400);
            }
            if (resolved.lockedDates.has(shift_date)) return errorResponse(ROSTER_LOCKED_MESSAGE, 409);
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
            return errorResponse(error.message, 400);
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
            await notifyShiftPublished(shift.shift_id).catch(err =>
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

        return successResponse(
            correction ? { ...shift, correction } : shift,
            isCorrection ? 'Past shift added' : 'Shift created successfully',
            201
        );
    } catch (err) {
        console.error('Create shift error:', err);
        return errorResponse('Internal server error', 500);
    }
}
