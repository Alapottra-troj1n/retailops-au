import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getBusinessTimezone } from '@/lib/auth';
import { requireAnyPermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';
import { notifyShiftDeleted } from '@/lib/notifications';

interface DeletableShift {
    shift_id: string;
    roster_id: string | null;
    shift_status: string;
    shift_date: string;
    start_time: string;
    end_time: string;
    Employee: { email: string; first_name: string; user_id: string | null; business_id: string } | null;
}

/*
 * These endpoints serve TWO modules.
 *
 * They are the roster's shift surface — creating, editing, deleting and
 * notifying the shifts a roster is made of — and also how the "My Shifts"
 * screens read and act on a person's own shift. Guarded on 'shifts' alone,
 * "Roster: Full access" opened the roster and then refused every operation the
 * roster exists to perform.
 *
 * requireAnyPermission widens, never narrows: everyone authorised under
 * 'shifts' still is.
 */

/**
 * POST /api/shift/delete-many
 *
 * Batch deletes shifts by their IDs. Used by "Undo Copy" and by the roster's
 * bulk selection.
 *
 * Applies the same guard as DELETE /api/shift/[id]: a published shift that has
 * already started is never deleted — it is reported back as skipped instead of
 * silently erasing worked time. Drafts can always be deleted.
 *
 * Response: { deletedCount, skippedCount, skipped: [{ shift_id, reason }] }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireAnyPermission(['roster', 'shifts'], 'write', 'owner', 'manager');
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
            .select('*, Employee:employee_id(email, first_name, user_id, business_id)')
            .in('shift_id', ids)
            .eq('business_id', authUser.business_id);

        if (loadError) return errorResponse('Failed to load shifts', 500);

        // 2. Split into deletable vs. already-started published shifts
        const tz = await getBusinessTimezone(authUser.business_id);
        const nowIso = new Date().toISOString();
        const nowBusinessStr = `${getDateInTimezone(nowIso, tz)}T${getTimeInTimezone(nowIso, tz)}:00`;

        const deletable: DeletableShift[] = [];
        const skipped: { shift_id: string; reason: string }[] = [];
        for (const shift of (targets ?? []) as unknown as DeletableShift[]) {
            if (shift.shift_status !== 'draft' && nowBusinessStr >= shift.start_time) {
                skipped.push({ shift_id: shift.shift_id, reason: 'Published shift has already started' });
            } else {
                deletable.push(shift);
            }
        }

        if (deletable.length === 0) {
            return successResponse(
                { deletedCount: 0, skippedCount: skipped.length, skipped },
                skipped.length > 0 ? 'No shifts deleted: every selected shift has already started.' : 'Nothing to delete'
            );
        }

        // 3. Delete
        const deletableIds = deletable.map(s => s.shift_id);
        const { error: deleteError } = await supabase
            .from('Shift')
            .delete()
            .eq('business_id', authUser.business_id)
            .in('shift_id', deletableIds);

        if (deleteError) return errorResponse('Failed to delete shifts', 500);

        // 4. A published roster left with no shifts reverts to draft (same rule as single delete)
        const rosterIds = Array.from(new Set(deletable.map(s => s.roster_id).filter(Boolean))) as string[];
        for (const rosterId of rosterIds) {
            const { count, error: countError } = await supabase
                .from('Shift')
                .select('shift_id', { count: 'exact', head: true })
                .eq('roster_id', rosterId);
            if (!countError && count === 0) {
                await supabase
                    .from('Roster')
                    .update({ status: 'draft', updated_at: new Date().toISOString() })
                    .eq('roster_id', rosterId);
            }
        }

        // 5. Notify employees whose published shifts were removed (non-blocking, in parallel)
        const notifications = deletable
            .filter((shift) => shift.shift_status === 'published' && shift.Employee)
            .map((shift) => {
                const shiftTime = `${shift.start_time.split('T')[1]?.substring(0, 5)} - ${shift.end_time.split('T')[1]?.substring(0, 5)}`;
                return notifyShiftDeleted(
                    shift.Employee!.email,
                    shift.Employee!.first_name,
                    shift.shift_date,
                    shiftTime,
                    shift.Employee!.business_id,
                    shift.Employee!.user_id ?? undefined
                ).catch((err: Error) =>
                    console.error(`[Notify] Batch shift delete notification failed for ${shift.shift_id}:`, err)
                );
            });
        if (notifications.length > 0) await Promise.allSettled(notifications);

        return successResponse(
            { deletedCount: deletable.length, skippedCount: skipped.length, skipped },
            skipped.length > 0
                ? `${deletable.length} shift(s) deleted, ${skipped.length} skipped because they had already started`
                : `${deletable.length} shift(s) deleted successfully`
        );
    } catch (err) {
        console.error('Batch delete shifts error:', err);
        return errorResponse('Internal server error', 500);
    }
}
