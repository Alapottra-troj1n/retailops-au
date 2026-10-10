import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser, getBusinessTimezone } from '@/lib/auth';
import { hasAccess } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createNotification } from '@/lib/notifications';
import { resyncShiftTasksSafely } from '@/lib/checklist-engine';
import { businessNow, hasShiftStarted } from '@/lib/business-time';
import { isActiveSwap, isSwapStale, receiverProblem } from '@/lib/swap-rules';
import { LeaveConflictCheckError, ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';

interface RouteParams {
    params: Promise<{ id: string }>;
}

/**
 * Every status transition below is a write guarded on the status it expects.
 * When the guard matches nothing, someone else got there first (a second
 * claimant, another manager, a cancel) and the caller is told so — before any
 * notification goes out — instead of receiving a success for nothing.
 */
const NO_LONGER_OPEN = 'This request is no longer open — someone else may have claimed it, or it was cancelled.';

function noRowsChanged(rows: unknown): boolean {
    return !Array.isArray(rows) || rows.length === 0;
}

/**
 * PUT /api/shifts/swaps/[id]
 *
 * Handle multi-stage swap actions
 * Access: Owner, Manager, Employee (involved)
 *
 * Body:
 * {
 *   "action": "accept" | "decline" | "approve" | "reject" | "cancel",
 *   "manager_note": "string" (optional)
 * }
 *
 * Each action is valid in exactly one state (ROSTER_AUDIT 5.5):
 *   accept / decline — pending_acceptance (a direct offer, or an open pool claim)
 *   approve / reject — pending_approval
 *   cancel           — either pending state; approved, rejected, cancelled and
 *                      expired requests are history and stay as they are.
 * Accept/decline used to check only WHO was acting, so an approved, rejected
 * or expired request could be sent back to pending_approval and approved a
 * second time, re-applying moves that had since been undone.
 */
export async function PUT(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        // Employees must have an employee_id linked to their account
        if (authUser.role === 'employee' && !authUser.employee_id) {
            return errorResponse('Valid employee profile required to manage shift swaps.', 401);
        }

        const { id } = await params;
        const body = await request.json();
        const { action, manager_note } = body; // action: 'accept' | 'decline' | 'approve' | 'reject' | 'cancel'

        const adminDb = createAdminClient();

        // 1. Fetch the request scoped to this business
        const { data: swapRequest, error: findError } = await adminDb
            .from('ShiftSwapRequest')
            .select('*')
            .eq('request_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (findError || !swapRequest) {
            console.error(`[Swap API] Request not found or error:`, findError);
            return errorResponse('Swap request not found', 404);
        }

        // Fetch related shift separately
        const { data: shift, error: shiftError } = await adminDb
            .from('Shift')
            .select('*')
            .eq('shift_id', swapRequest.shift_id)
            .eq('business_id', authUser.business_id)
            .single();

        if (shiftError || !shift) return errorResponse('Original shift not found', 404);
        swapRequest.Shift = shift;

        // The colleague's shift, for a two-way swap.
        let targetShift: Record<string, any> | null = null;
        if (swapRequest.target_shift_id) {
            const { data } = await adminDb
                .from('Shift')
                .select('*')
                .eq('shift_id', swapRequest.target_shift_id)
                .eq('business_id', authUser.business_id)
                .single();
            targetShift = data ?? null;
        }

        const employeeId = authUser.employee_id;
        // Business wall-clock time for every started/expired decision (§6).
        const nowLocal = businessNow(await getBusinessTimezone(authUser.business_id));

        /** Parties to this request, for the manager-notification exemption (9.20). */
        const partyUserIds = async (): Promise<string[]> => {
            const ids = [swapRequest.requester_id, swapRequest.target_employee_id].filter(Boolean);
            if (ids.length === 0) return [];
            const { data } = await adminDb
                .from('Employee')
                .select('employee_id, user_id')
                .eq('business_id', authUser.business_id)
                .in('employee_id', ids);
            const rows = Array.isArray(data) ? data : data ? [data] : [];
            return rows.map((r: { user_id?: string | null }) => r.user_id).filter(Boolean) as string[];
        };

        const expire = async () => {
            await adminDb
                .from('ShiftSwapRequest')
                .update({ status: 'expired', updated_at: new Date().toISOString() })
                .eq('request_id', id)
                .eq('business_id', authUser.business_id)
                // Only an in-flight request expires; never overwrite a decision.
                .in('status', ['pending_acceptance', 'pending_approval']);
        };

        /** A manager's decision, as a guarded pending_approval → status write. */
        const decide = (status: 'approved' | 'rejected') =>
            adminDb
                .from('ShiftSwapRequest')
                .update({
                    status,
                    manager_id: authUser.user_id,
                    manager_note: manager_note || null,
                    updated_at: new Date().toISOString(),
                })
                .eq('request_id', id)
                .eq('business_id', authUser.business_id)
                .eq('status', 'pending_approval')
                .select('request_id');

        /** Undo an approval claim when the shifts could not be moved. */
        const releaseClaim = async () => {
            const { error: releaseErr } = await adminDb
                .from('ShiftSwapRequest')
                .update({ status: 'pending_approval', manager_id: null, manager_note: null, updated_at: new Date().toISOString() })
                .eq('request_id', id)
                .eq('business_id', authUser.business_id)
                .eq('status', 'approved');
            if (releaseErr) console.error('[Swap API] Could not release approval claim', { request_id: id, error: releaseErr.message });
        };

        // 2. Handle Actions

        // ACTION: Cancel (by Requester or Owner)
        if (action === 'cancel') {
            if (swapRequest.requester_id !== employeeId && authUser.role !== 'owner') {
                return errorResponse('Only the requester can cancel this.', 403);
            }
            // 5.7 — only a request still in flight can be withdrawn. An approved
            // swap is the record of why a shift changed hands; it used to be
            // hard-deleted here, and the audit trail with it.
            if (!isActiveSwap(swapRequest.status)) {
                return errorResponse(`This request is already ${String(swapRequest.status).replace('_', ' ')} and can no longer be cancelled.`, 400);
            }
            const { data: cancelled, error } = await adminDb
                .from('ShiftSwapRequest')
                .update({ status: 'cancelled', updated_at: new Date().toISOString() })
                .eq('request_id', id)
                .eq('business_id', authUser.business_id)
                .in('status', ['pending_acceptance', 'pending_approval'])
                .select('request_id');

            if (error) return errorResponse(error.message, 400);
            // Approved, rejected or expired between the read above and this write.
            if (noRowsChanged(cancelled)) return errorResponse(NO_LONGER_OPEN, 409);
            return successResponse(null, 'Request cancelled.');
        }

        // ACTION: Accept/Decline (by Target Employee or Pool Claimant)
        if (action === 'accept' || action === 'decline') {
            // 5.5 — only an open invitation can be answered.
            if (swapRequest.status !== 'pending_acceptance') {
                return errorResponse('This request is no longer open.', 400);
            }

            if (isSwapStale(swapRequest, [shift, targetShift], nowLocal)) {
                await expire();
                return errorResponse('This shift has already started. The request has expired.', 400);
            }

            const isPoolClaim = !swapRequest.target_employee_id;

            if (!isPoolClaim && swapRequest.target_employee_id !== employeeId) {
                return errorResponse('Only the target employee can respond to this invitation.', 403);
            }

            if (isPoolClaim && action === 'decline') {
                return errorResponse('An open shift cannot be declined — simply leave it for someone else.', 400);
            }

            if (action === 'accept') {
                if (!employeeId) return errorResponse('Valid employee profile required to claim shifts.', 401);

                if (isPoolClaim && employeeId === swapRequest.requester_id) {
                    return errorResponse('You cannot claim your own shift.', 400);
                }

                // Safety rail: the person taking the shift must be free and
                // not on approved leave (they give away their own shift in a
                // two-way swap, so it is excluded from the overlap check).
                const problem = await receiverProblem(
                    adminDb, authUser.business_id, employeeId, shift,
                    { exclude: [swapRequest.target_shift_id], who: 'You' }
                );
                if (problem) {
                    return errorResponse(
                        problem.startsWith('You already')
                            ? 'You cannot claim this shift because you have an overlapping shift.'
                            : problem,
                        400
                    );
                }
            }

            const newStatus = action === 'accept' ? 'pending_approval' : 'rejected';
            const updateFields: Record<string, unknown> = { status: newStatus, updated_at: new Date().toISOString() };

            if (isPoolClaim && action === 'accept') {
                updateFields.target_employee_id = employeeId;
            }

            // Guarded on the status just checked, so two people claiming the
            // same pool shift at once cannot both win — and the loser is told
            // so (409) before anyone is notified, instead of a false success.
            const { data: answered, error } = await adminDb
                .from('ShiftSwapRequest')
                .update(updateFields)
                .eq('request_id', id)
                .eq('business_id', authUser.business_id)
                .eq('status', 'pending_acceptance')
                .select('request_id');

            if (error) return errorResponse(error.message, 400);
            if (noRowsChanged(answered)) return errorResponse(NO_LONGER_OPEN, 409);

            const parties = [...await partyUserIds(), authUser.user_id];

            // 1. Notify Manager that a swap/transfer is now ready for approval
            if (action === 'accept') {
                try {
                    const { data: managers } = await adminDb
                        .from('User')
                        .select('user_id')
                        .eq('business_id', authUser.business_id)
                        .in('role', ['manager', 'owner']);

                    const managerUserIds = (managers || []).map((m: { user_id: string }) => m.user_id);
                    if (managerUserIds.length > 0) {
                        await createNotification({
                            business_id: authUser.business_id,
                            user_ids: managerUserIds,
                            actor_id: authUser.user_id,
                            // Its own type, so the link lands on Approvals; the
                            // offer itself (SHIFT_SWAP_REQUESTED) lands on the
                            // target's My Shifts, where it can be answered.
                            type: 'SHIFT_SWAP_APPROVAL_NEEDED',
                            title: swapRequest.target_shift_id ? 'Swap Ready for Approval' : 'Transfer Ready for Approval',
                            message: `A shift ${swapRequest.target_shift_id ? 'swap' : 'transfer'} was accepted and needs your final approval.`,
                            entity_id: id,
                            entity_type: 'shift_swap_request',
                            party_user_ids: parties,
                        });
                    }
                } catch (notifyErr) {
                    console.error('Failed to notify managers:', notifyErr);
                }
            }

            // 2. Notify the Requester about the decision
            try {
                const { data: requester } = await adminDb
                    .from('Employee')
                    .select('user_id')
                    .eq('employee_id', swapRequest.requester_id)
                    .eq('business_id', authUser.business_id)
                    .single();

                if (requester?.user_id) {
                    await createNotification({
                        business_id: authUser.business_id,
                        user_ids: [requester.user_id],
                        actor_id: authUser.user_id,
                        type: action === 'accept' ? 'SHIFT_SWAP_ACCEPTED' : 'SHIFT_SWAP_REJECTED',
                        title: action === 'accept' ? 'Shift Request Accepted' : 'Shift Request Declined',
                        message: action === 'accept'
                            ? `${authUser.first_name || 'A colleague'} accepted your shift request. It is now awaiting manager approval.`
                            : `${authUser.first_name || 'A colleague'} declined your shift request.`,
                        entity_id: id,
                        entity_type: 'shift_swap_request',
                        party_user_ids: [requester.user_id],
                    });
                }
            } catch (notifyErr) {
                console.error('Failed to notify requester:', notifyErr);
            }

            return successResponse(null, action === 'accept'
                ? 'Request accepted. Awaiting manager approval.'
                : 'Request declined successfully.');
        }

        // ACTION: Approve/Reject (by Manager/Owner)
        if (action === 'approve' || action === 'reject') {
            // Managers and owners, or anyone whose roles reach Roster at
            // Add & edit — approving moves shifts, which is a roster edit.
            // View only can see the queue but not decide it.
            const isAdmin = authUser.role === 'manager' || authUser.role === 'owner';
            if (!isAdmin && !hasAccess(authUser.permissions, 'roster', 'write')) {
                return errorResponse('Only managers, owners or a role with Roster edit access can approve/reject swaps.', 403);
            }
            // A Roster grant does not let someone decide a swap they are part of.
            if (
                !isAdmin &&
                authUser.employee_id &&
                (swapRequest.requester_id === authUser.employee_id ||
                    swapRequest.target_employee_id === authUser.employee_id)
            ) {
                return errorResponse('You cannot approve or reject a swap you are part of.', 403);
            }

            if (swapRequest.status !== 'pending_approval') {
                return errorResponse('This request is not awaiting manager approval.', 400);
            }

            // --- ROLE VALIDATION FOR APPROVAL ---
            // If the requester is a manager, only an owner can approve it.
            const { data: requesterEmp } = await adminDb
                .from('Employee')
                .select('user_id')
                .eq('employee_id', swapRequest.requester_id)
                .eq('business_id', authUser.business_id)
                .single();

            let reqRole = 'employee';
            if (requesterEmp?.user_id) {
                const { data: userData } = await adminDb
                    .from('User')
                    .select('role')
                    .eq('user_id', requesterEmp.user_id)
                    .single();
                if (userData) reqRole = userData.role;
            }

            if (reqRole === 'manager' && authUser.role !== 'owner') {
                return errorResponse('Only an owner can approve a manager\'s shift swap request.', 403);
            }
            // ------------------------------------

            if (action === 'approve') {
                // --- POINT OF NO RETURN CHECK (business time, §6) ---
                if (hasShiftStarted(shift, nowLocal) || (targetShift && hasShiftStarted(targetShift, nowLocal))) {
                    await expire();
                    return errorResponse('This shift has already started or passed. The request has expired.', 400);
                }

                // --- RE-VALIDATE AGAINST THE SHIFTS AS THEY ARE NOW (5.6) ---
                // The request may be days old. A shift reassigned A→C after A
                // asked would otherwise move C's shift to B on approval.
                const targetEmpId: string | null = swapRequest.target_employee_id || null;
                if (!targetEmpId) {
                    return errorResponse('Nobody has accepted this request yet.', 400);
                }
                if (shift.employee_id !== swapRequest.requester_id) {
                    return errorResponse('This shift no longer belongs to the person who offered it. The request cannot be approved.', 409);
                }
                if (swapRequest.target_shift_id) {
                    if (!targetShift) return errorResponse('The shift offered in exchange no longer exists.', 409);
                    if (targetShift.employee_id !== targetEmpId) {
                        return errorResponse('The shift offered in exchange no longer belongs to that colleague. The request cannot be approved.', 409);
                    }
                    if (targetShift.shift_status && targetShift.shift_status !== 'published') {
                        return errorResponse('The shift offered in exchange is no longer published.', 409);
                    }
                }
                if (shift.shift_status && shift.shift_status !== 'published') {
                    return errorResponse('This shift is no longer published.', 409);
                }

                // Whoever RECEIVES a shift must be active, free and not on leave.
                const targetProblem = await receiverProblem(
                    adminDb, authUser.business_id, targetEmpId, shift,
                    { exclude: [swapRequest.target_shift_id], who: 'The colleague taking this shift' }
                );
                if (targetProblem) return errorResponse(targetProblem, 409);

                if (targetShift) {
                    const requesterProblem = await receiverProblem(
                        adminDb, authUser.business_id, swapRequest.requester_id, targetShift,
                        { exclude: [swapRequest.shift_id], who: 'The requester' }
                    );
                    if (requesterProblem) return errorResponse(requesterProblem, 409);
                }
                // --------------------------------

                // Claim the decision BEFORE touching any shift: a guarded
                // pending_approval → approved write. If another manager
                // rejected, or the requester cancelled, in the meantime, this
                // matches nothing and no shift moves. If a move below fails,
                // the claim is released back to pending_approval.
                const { data: claimed, error: claimErr } = await decide('approved');
                if (claimErr) return errorResponse(claimErr.message, 400);
                if (noRowsChanged(claimed)) return errorResponse(NO_LONGER_OPEN, 409);

                // 1. Move the original shift — guarded on its current owner,
                //    so a concurrent reassignment makes this a no-op, not a theft.
                const stamp = new Date().toISOString();
                const { data: moved1, error: shift1Err } = await adminDb
                    .from('Shift')
                    .update({ employee_id: targetEmpId, updated_at: stamp })
                    .eq('shift_id', swapRequest.shift_id)
                    .eq('business_id', authUser.business_id)
                    .eq('employee_id', swapRequest.requester_id)
                    .select('shift_id');

                if (shift1Err || (Array.isArray(moved1) && moved1.length === 0)) {
                    await releaseClaim();
                    return errorResponse('Failed to update primary shift', 400);
                }

                // 2. If it was a swap, move the colleague's shift the other way.
                //    If that fails, put the first shift back: a half-applied swap
                //    leaves one person with both shifts (AUDIT_FINDINGS §9).
                if (swapRequest.target_shift_id) {
                    const { data: moved2, error: shift2Err } = await adminDb
                        .from('Shift')
                        .update({ employee_id: swapRequest.requester_id, updated_at: stamp })
                        .eq('shift_id', swapRequest.target_shift_id)
                        .eq('business_id', authUser.business_id)
                        .eq('employee_id', targetEmpId)
                        .select('shift_id');

                    if (shift2Err || (Array.isArray(moved2) && moved2.length === 0)) {
                        const { error: revertErr } = await adminDb
                            .from('Shift')
                            .update({ employee_id: swapRequest.requester_id, updated_at: new Date().toISOString() })
                            .eq('shift_id', swapRequest.shift_id)
                            .eq('business_id', authUser.business_id)
                            .eq('employee_id', targetEmpId);
                        if (revertErr) {
                            console.error('[Swap API] CRITICAL: swap half-applied and the revert failed', {
                                request_id: id, shift_id: swapRequest.shift_id, error: revertErr.message,
                            });
                            return errorResponse('The swap could not be completed and the first shift could not be restored. Please check both shifts on the roster.', 500);
                        }
                        await releaseClaim();
                        return errorResponse('The swap could not be completed. Nothing was changed.', 400);
                    }
                }

                // The shifts changed hands: re-check their tasks for the new people
                // (order tasks are role-restricted). Ticked tasks are kept.
                await resyncShiftTasksSafely(
                    [swapRequest.shift_id, swapRequest.target_shift_id].filter(Boolean) as string[],
                    authUser.business_id,
                    adminDb
                );
            } else {
                // Reject: the same guarded transition. An unguarded write here
                // could turn an approval that had just moved the shifts into
                // "rejected", or resurrect a cancelled request as rejected.
                const { data: rejected, error } = await decide('rejected');
                if (error) return errorResponse(error.message, 400);
                if (noRowsChanged(rejected)) return errorResponse(NO_LONGER_OPEN, 409);
            }

            // Notify involved employees about manager's decision
            try {
                const { data: requester } = await adminDb
                    .from('Employee')
                    .select('user_id')
                    .eq('employee_id', swapRequest.requester_id)
                    .eq('business_id', authUser.business_id)
                    .single();

                const { data: target } = swapRequest.target_employee_id
                    ? await adminDb
                        .from('Employee')
                        .select('user_id')
                        .eq('employee_id', swapRequest.target_employee_id)
                        .eq('business_id', authUser.business_id)
                        .single()
                    : { data: null };

                const involvedUserIds = [requester?.user_id, target?.user_id].filter(Boolean) as string[];

                if (involvedUserIds.length > 0) {
                    const isSwap = !!swapRequest.target_shift_id;
                    await createNotification({
                        business_id: authUser.business_id,
                        user_ids: involvedUserIds,
                        actor_id: authUser.user_id,
                        // Their own type (5.10). Reusing SHIFT_SWAP_REQUESTED meant
                        // anyone who muted "Shift Requests" never heard the outcome
                        // of their own swap.
                        type: action === 'approve'
                            ? (isSwap ? 'SHIFT_SWAP_APPROVED' : 'SHIFT_TRANSFER_APPROVED')
                            : 'SHIFT_SWAP_REJECTED',
                        title: action === 'approve'
                            ? `Shift ${isSwap ? 'Swap' : 'Transfer'} Approved`
                            : `Shift ${isSwap ? 'Swap' : 'Transfer'} Rejected`,
                        message: action === 'approve'
                            ? `The ${isSwap ? 'swap' : 'transfer'} has been approved and shifts have been updated.`
                            : `The ${isSwap ? 'swap' : 'transfer'} request was rejected by a manager. ${manager_note ? `Reason: ${manager_note}` : ''}`,
                        entity_id: id,
                        entity_type: 'shift_swap_request',
                        // Both are parties: a manager's own swap outcome is not
                        // silenced by the manager-notification switch (9.20).
                        party_user_ids: involvedUserIds,
                    });
                }
            } catch (notifyErr) {
                console.error('Failed to notify employees of decision:', notifyErr);
            }

            return successResponse(null, action === 'approve' ? 'Request approved successfully' : 'Request rejected');
        }

        return errorResponse('Invalid action', 400);
    } catch (err) {
        if (err instanceof LeaveConflictCheckError) return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
        console.error('Update swap action error:', err);
        return errorResponse('Internal server error', 500);
    }
}
