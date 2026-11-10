import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/lib/auth';
import { getBusinessTimezone } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { hasAccess } from '@/lib/permissions/modules';
import { createNotification } from '@/lib/notifications';
import { resyncShiftTasksSafely } from '@/lib/checklist-engine';
import { businessNow, hasShiftStarted } from '@/lib/business-time';
import { isActiveSwap, isSwapStale, receiverProblem } from '@/lib/swap-rules';
import { actionFail, actionOk, type ActionResult } from '@/lib/action-result';

/**
 * Every action on a shift swap request — the rules, outside the route.
 *
 * Moved verbatim from app/api/shifts/swaps/[id]/route.ts so the owner's
 * WhatsApp assistant approves and rejects swaps through exactly the same
 * checks (see lib/action-result.ts). It already read and wrote through the
 * admin client, scoped to the actor's business on every query.
 *
 * Every status transition below is a write guarded on the status it expects.
 * When the guard matches nothing, someone else got there first (a second
 * claimant, another manager, a cancel) and the caller is told so — before any
 * notification goes out — instead of receiving a success for nothing.
 *
 * Each action is valid in exactly one state (ROSTER_AUDIT 5.5):
 *   accept / decline — pending_acceptance (a direct offer, or an open pool claim)
 *   approve / reject — pending_approval
 *   cancel           — either pending state; approved, rejected, cancelled and
 *                      expired requests are history and stay as they are.
 *
 * @throws LeaveConflictCheckError when leave cannot be read — the route answers 503.
 */
const NO_LONGER_OPEN = 'This request is no longer open — someone else may have claimed it, or it was cancelled.';

function noRowsChanged(rows: unknown): boolean {
    return !Array.isArray(rows) || rows.length === 0;
}

export type SwapAction = 'accept' | 'decline' | 'approve' | 'reject' | 'cancel';

export async function actOnSwap(
    authUser: AuthUser,
    id: string,
    input: { action: SwapAction | string; manager_note?: string | null },
    /** leaveDb: see receiverProblem. Omitted by the app route (its session reads leave). */
    opts: { leaveDb?: SupabaseClient } = {}
): Promise<ActionResult> {
    const { action, manager_note } = input;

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
        return actionFail(404, 'Swap request not found');
    }

    // Fetch related shift separately
    const { data: shift, error: shiftError } = await adminDb
        .from('Shift')
        .select('*')
        .eq('shift_id', swapRequest.shift_id)
        .eq('business_id', authUser.business_id)
        .single();

    if (shiftError || !shift) return actionFail(404, 'Original shift not found');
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
            return actionFail(403, 'Only the requester can cancel this.');
        }
        // 5.7 — only a request still in flight can be withdrawn. An approved
        // swap is the record of why a shift changed hands; it used to be
        // hard-deleted here, and the audit trail with it.
        if (!isActiveSwap(swapRequest.status)) {
            return actionFail(400, `This request is already ${String(swapRequest.status).replace('_', ' ')} and can no longer be cancelled.`);
        }
        const { data: cancelled, error } = await adminDb
            .from('ShiftSwapRequest')
            .update({ status: 'cancelled', updated_at: new Date().toISOString() })
            .eq('request_id', id)
            .eq('business_id', authUser.business_id)
            .in('status', ['pending_acceptance', 'pending_approval'])
            .select('request_id');

        if (error) return actionFail(400, error.message);
        // Approved, rejected or expired between the read above and this write.
        if (noRowsChanged(cancelled)) return actionFail(409, NO_LONGER_OPEN);
        return actionOk(null, 'Request cancelled.');
    }

    // ACTION: Accept/Decline (by Target Employee or Pool Claimant)
    if (action === 'accept' || action === 'decline') {
        // 5.5 — only an open invitation can be answered.
        if (swapRequest.status !== 'pending_acceptance') {
            return actionFail(400, 'This request is no longer open.');
        }

        if (isSwapStale(swapRequest, [shift, targetShift], nowLocal)) {
            await expire();
            return actionFail(400, 'This shift has already started. The request has expired.');
        }

        const isPoolClaim = !swapRequest.target_employee_id;

        if (!isPoolClaim && swapRequest.target_employee_id !== employeeId) {
            return actionFail(403, 'Only the target employee can respond to this invitation.');
        }

        if (isPoolClaim && action === 'decline') {
            return actionFail(400, 'An open shift cannot be declined — simply leave it for someone else.');
        }

        if (action === 'accept') {
            if (!employeeId) return actionFail(401, 'Valid employee profile required to claim shifts.');

            if (isPoolClaim && employeeId === swapRequest.requester_id) {
                return actionFail(400, 'You cannot claim your own shift.');
            }

            // Safety rail: the person taking the shift must be free and
            // not on approved leave (they give away their own shift in a
            // two-way swap, so it is excluded from the overlap check).
            const problem = await receiverProblem(
                adminDb, authUser.business_id, employeeId, shift,
                { exclude: [swapRequest.target_shift_id], who: 'You', leaveDb: opts.leaveDb }
            );
            if (problem) {
                return actionFail(400, problem.startsWith('You already')
                        ? 'You cannot claim this shift because you have an overlapping shift.'
                        : problem);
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

        if (error) return actionFail(400, error.message);
        if (noRowsChanged(answered)) return actionFail(409, NO_LONGER_OPEN);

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

        return actionOk(null, action === 'accept'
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
            return actionFail(403, 'Only managers, owners or a role with Roster edit access can approve/reject swaps.');
        }
        // A Roster grant does not let someone decide a swap they are part of.
        if (
            !isAdmin &&
            authUser.employee_id &&
            (swapRequest.requester_id === authUser.employee_id ||
                swapRequest.target_employee_id === authUser.employee_id)
        ) {
            return actionFail(403, 'You cannot approve or reject a swap you are part of.');
        }

        if (swapRequest.status !== 'pending_approval') {
            return actionFail(400, 'This request is not awaiting manager approval.');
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
            return actionFail(403, 'Only an owner can approve a manager\'s shift swap request.');
        }
        // ------------------------------------

        if (action === 'approve') {
            // --- POINT OF NO RETURN CHECK (business time, §6) ---
            if (hasShiftStarted(shift, nowLocal) || (targetShift && hasShiftStarted(targetShift, nowLocal))) {
                await expire();
                return actionFail(400, 'This shift has already started or passed. The request has expired.');
            }

            // --- RE-VALIDATE AGAINST THE SHIFTS AS THEY ARE NOW (5.6) ---
            // The request may be days old. A shift reassigned A→C after A
            // asked would otherwise move C's shift to B on approval.
            const targetEmpId: string | null = swapRequest.target_employee_id || null;
            if (!targetEmpId) {
                return actionFail(400, 'Nobody has accepted this request yet.');
            }
            if (shift.employee_id !== swapRequest.requester_id) {
                return actionFail(409, 'This shift no longer belongs to the person who offered it. The request cannot be approved.');
            }
            if (swapRequest.target_shift_id) {
                if (!targetShift) return actionFail(409, 'The shift offered in exchange no longer exists.');
                if (targetShift.employee_id !== targetEmpId) {
                    return actionFail(409, 'The shift offered in exchange no longer belongs to that colleague. The request cannot be approved.');
                }
                if (targetShift.shift_status && targetShift.shift_status !== 'published') {
                    return actionFail(409, 'The shift offered in exchange is no longer published.');
                }
            }
            if (shift.shift_status && shift.shift_status !== 'published') {
                return actionFail(409, 'This shift is no longer published.');
            }

            // Whoever RECEIVES a shift must be active, free and not on leave.
            const targetProblem = await receiverProblem(
                adminDb, authUser.business_id, targetEmpId, shift,
                { exclude: [swapRequest.target_shift_id], who: 'The colleague taking this shift', leaveDb: opts.leaveDb }
            );
            if (targetProblem) return actionFail(409, targetProblem);

            if (targetShift) {
                const requesterProblem = await receiverProblem(
                    adminDb, authUser.business_id, swapRequest.requester_id, targetShift,
                    { exclude: [swapRequest.shift_id], who: 'The requester', leaveDb: opts.leaveDb }
                );
                if (requesterProblem) return actionFail(409, requesterProblem);
            }
            // --------------------------------

            // Claim the decision BEFORE touching any shift: a guarded
            // pending_approval → approved write. If another manager
            // rejected, or the requester cancelled, in the meantime, this
            // matches nothing and no shift moves. If a move below fails,
            // the claim is released back to pending_approval.
            const { data: claimed, error: claimErr } = await decide('approved');
            if (claimErr) return actionFail(400, claimErr.message);
            if (noRowsChanged(claimed)) return actionFail(409, NO_LONGER_OPEN);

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
                return actionFail(400, 'Failed to update primary shift');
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
                        return actionFail(500, 'The swap could not be completed and the first shift could not be restored. Please check both shifts on the roster.');
                    }
                    await releaseClaim();
                    return actionFail(400, 'The swap could not be completed. Nothing was changed.');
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
            if (error) return actionFail(400, error.message);
            if (noRowsChanged(rejected)) return actionFail(409, NO_LONGER_OPEN);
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

        return actionOk(null, action === 'approve' ? 'Request approved successfully' : 'Request rejected');
    }

    return actionFail(400, 'Invalid action');
}
