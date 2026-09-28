import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { notifyShiftPublished } from '@/lib/notifications';
import { ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';
import { screenForPublish, syncRosterStatus } from '@/lib/roster-guards';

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
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['ids']);
        if (validationError) return errorResponse(validationError, 400);

        const { ids } = body;
        if (!Array.isArray(ids) || ids.length === 0) {
            return errorResponse('Select at least one shift to publish.', 400);
        }

        const supabase = await createClient();

        const { data, error: loadError } = await supabase
            .from('Shift')
            .select('shift_id, employee_id, roster_id, shift_status, shift_date, start_time, end_time, Roster:roster_id(status)')
            .eq('business_id', authUser.business_id)
            .in('shift_id', ids);
        if (loadError) return errorResponse('Failed to load shifts', 500);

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
            return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
        }

        if (toPublish.length === 0) {
            return successResponse(
                { publishedCount: 0, skippedCount, notifiedCount: 0, refused },
                refused.length > 0
                    ? `No shifts published: ${refused.map(r => r.reason).join('; ')}`
                    : 'Every selected shift is already published'
            );
        }

        const now = new Date().toISOString();
        const publishIds = toPublish.map(s => s.shift_id);

        // 1. Publish the shifts
        const { error: updateError } = await supabase
            .from('Shift')
            .update({ shift_status: 'published', updated_at: now })
            .eq('business_id', authUser.business_id)
            .in('shift_id', publishIds);
        if (updateError) return errorResponse(updateError.message, 400);

        // 2. A roster holding a published shift is itself published, and
        //    published_at is stamped on every publish (4.2 / 4.5).
        await syncRosterStatus(supabase, authUser.business_id, toPublish.map(s => s.roster_id), { publishedNow: true });

        // 3. Notify assigned employees (non-blocking, in parallel)
        const assigned = toPublish.filter(s => s.employee_id);
        await Promise.allSettled(
            assigned.map(s =>
                notifyShiftPublished(s.shift_id).catch((err: Error) =>
                    console.error(`[Notify] bulk publish notification failed for ${s.shift_id}:`, err)
                )
            )
        );

        const parts = [`${toPublish.length} shift(s) published`];
        if (skippedCount > 0) parts.push(`${skippedCount} already published`);
        if (refused.length > 0) parts.push(`${refused.length} not published`);
        return successResponse(
            { publishedCount: toPublish.length, skippedCount, notifiedCount: assigned.length, refused },
            parts.join(', ')
        );
    } catch (err) {
        console.error('Bulk publish shifts error:', err);
        return errorResponse('Internal server error', 500);
    }
}
