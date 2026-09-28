import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { businessNow, localDateOf } from '@/lib/business-time';
import { ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';
import { notifyShiftDeleted } from '@/lib/notifications';
import { releaseSwapTargets, screenShiftsForDelete, shiftTimeLabel, syncRosterStatus } from '@/lib/roster-guards';

interface DeletableShift {
    shift_id: string;
    employee_id: string | null;
    roster_id: string | null;
    shift_status: string;
    shift_date: string;
    start_time: string;
    end_time: string;
    Employee: { email: string; first_name: string; user_id: string | null; business_id: string } | null;
    Roster: { status: string | null } | null;
}

/*
 * Roster work: needs 'roster' at the DELETE level, the same as deleting one
 * shift (ROSTER_AUDIT.md 1.2, 1.4). It used to accept 'shifts' ("My Shifts")
 * and only 'write', so an add-and-edit role could bulk-delete.
 */

/**
 * POST /api/shift/delete-many
 *
 * Batch deletes shifts by their IDs. Used by "Undo Copy" and by the roster's
 * bulk selection.
 *
 * Applies the same guard as DELETE /api/shift/[id] (screenShiftsForDelete): a
 * published shift that has already started, and any shift — draft included —
 * that is being worked (clock-in or acted-on tasks), is never deleted; it is
 * reported back as skipped with the reason instead of silently erasing worked
 * time and ticked tasks. A shift in a locked roster is skipped too. Swap requests that offered a deleted shift as
 * their target are cancelled first, so one of them can no longer fail the
 * whole batch through its foreign key (4.3).
 *
 * Response: { deletedCount, skippedCount, skipped: [{ shift_id, reason }] }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('roster', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['ids']);
        if (validationError) return errorResponse(validationError, 400);

        const { ids } = body;
        if (!Array.isArray(ids) || ids.length === 0) {
            return successResponse({ deletedCount: 0, skippedCount: 0, skipped: [] }, 'No IDs provided, nothing to delete');
        }

        const supabase = await createClient();

        // 1. Load the targets (scoped to this business) with the employee for notifications
        const { data: targets, error: loadError } = await supabase
            .from('Shift')
            .select('*, Employee:employee_id(email, first_name, user_id, business_id), Roster:roster_id(status)')
            .in('shift_id', ids)
            .eq('business_id', authUser.business_id);

        if (loadError) return errorResponse('Failed to load shifts', 500);

        // 2. Split into deletable vs. already-started published shifts (business clock)
        const tz = await getBusinessTimezone(authUser.business_id);
        const nowLocal = businessNow(tz);

        let screened;
        try {
            screened = await screenShiftsForDelete(supabase, authUser.business_id, (targets ?? []) as unknown as DeletableShift[], nowLocal, tz);
        } catch (checkErr) {
            console.error('Batch delete check error:', checkErr);
            return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
        }

        const deletable: DeletableShift[] = [];
        const skipped: { shift_id: string; reason: string }[] = screened.refused.map(r => ({ shift_id: r.shift.shift_id, reason: r.reason }));
        for (const shift of screened.deletable) {
            if (shift.Roster?.status === 'locked') {
                skipped.push({ shift_id: shift.shift_id, reason: 'The roster is locked' });
            } else {
                deletable.push(shift);
            }
        }

        if (deletable.length === 0) {
            return successResponse(
                { deletedCount: 0, skippedCount: skipped.length, skipped },
                skipped.length > 0 ? 'No shifts deleted: none of the selected shifts can be deleted.' : 'Nothing to delete'
            );
        }

        // 3. Release swap requests that target these shifts, then delete
        const deletableIds = deletable.map(s => s.shift_id);
        const released = await releaseSwapTargets(supabase, authUser.business_id, deletableIds);
        if (released.error) return errorResponse('Could not clear swap requests for these shifts', 500);

        const { error: deleteError } = await supabase
            .from('Shift')
            .delete()
            .eq('business_id', authUser.business_id)
            .in('shift_id', deletableIds);

        if (deleteError) return errorResponse('Failed to delete shifts', 500);

        // 4. Roster status follows what is left in it (same rule as single delete)
        await syncRosterStatus(supabase, authUser.business_id, deletable.map(s => s.roster_id));

        // 5. Notify employees whose published shifts were removed (non-blocking, in parallel)
        const notifications = deletable
            .filter((shift) => shift.shift_status === 'published' && shift.Employee)
            .map((shift) =>
                notifyShiftDeleted(
                    shift.Employee!.email,
                    shift.Employee!.first_name,
                    localDateOf(shift.shift_date),
                    shiftTimeLabel(shift),
                    shift.Employee!.business_id,
                    shift.Employee!.user_id ?? undefined
                ).catch((err: Error) =>
                    console.error(`[Notify] Batch shift delete notification failed for ${shift.shift_id}:`, err)
                )
            );
        if (notifications.length > 0) await Promise.allSettled(notifications);

        return successResponse(
            { deletedCount: deletable.length, skippedCount: skipped.length, skipped },
            skipped.length > 0
                ? `${deletable.length} shift(s) deleted, ${skipped.length} skipped`
                : `${deletable.length} shift(s) deleted successfully`
        );
    } catch (err) {
        console.error('Batch delete shifts error:', err);
        return errorResponse('Internal server error', 500);
    }
}
