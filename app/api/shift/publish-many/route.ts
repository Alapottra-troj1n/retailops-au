import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireAnyPermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { notifyShiftPublished } from '@/lib/notifications';

interface ShiftRow {
    shift_id: string;
    employee_id: string | null;
    roster_id: string | null;
    shift_status: string;
}

/**
 * POST /api/shift/publish-many
 *
 * Publishes a hand-picked set of draft shifts (the roster's bulk selection).
 * Already-published shifts are left alone and reported as skipped. Each
 * affected roster is marked published, and every assigned employee is
 * notified exactly as a single-shift publish would.
 *
 * Body: { "ids": ["uuid", ...] }
 * Response: { publishedCount, skippedCount, notifiedCount }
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
            return errorResponse('Select at least one shift to publish.', 400);
        }

        const supabase = await createClient();

        const { data, error: loadError } = await supabase
            .from('Shift')
            .select('shift_id, employee_id, roster_id, shift_status')
            .eq('business_id', authUser.business_id)
            .in('shift_id', ids);
        if (loadError) return errorResponse('Failed to load shifts', 500);

        const shifts = (data ?? []) as ShiftRow[];
        const drafts = shifts.filter(s => s.shift_status !== 'published');
        const skippedCount = shifts.length - drafts.length;

        if (drafts.length === 0) {
            return successResponse(
                { publishedCount: 0, skippedCount, notifiedCount: 0 },
                'Every selected shift is already published'
            );
        }

        const now = new Date().toISOString();
        const draftIds = drafts.map(s => s.shift_id);

        // 1. Publish the shifts
        const { error: updateError } = await supabase
            .from('Shift')
            .update({ shift_status: 'published', updated_at: now })
            .eq('business_id', authUser.business_id)
            .in('shift_id', draftIds);
        if (updateError) return errorResponse(updateError.message, 400);

        // 2. A roster holding a published shift is itself published (same rule as
        //    single-shift publish); published_at is stamped only the first time.
        const rosterIds = Array.from(new Set(drafts.map(s => s.roster_id).filter(Boolean))) as string[];
        if (rosterIds.length > 0) {
            const { data: rosters } = await supabase
                .from('Roster')
                .select('roster_id, status, published_at')
                .eq('business_id', authUser.business_id)
                .in('roster_id', rosterIds);
            for (const roster of rosters ?? []) {
                if (roster.status === 'published') continue;
                await supabase
                    .from('Roster')
                    .update({
                        status: 'published',
                        published_at: roster.published_at ?? now,
                        updated_at: now,
                    })
                    .eq('roster_id', roster.roster_id);
            }
        }

        // 3. Notify assigned employees (non-blocking, in parallel)
        const assigned = drafts.filter(s => s.employee_id);
        await Promise.allSettled(
            assigned.map(s =>
                notifyShiftPublished(s.shift_id).catch((err: Error) =>
                    console.error(`[Notify] bulk publish notification failed for ${s.shift_id}:`, err)
                )
            )
        );

        return successResponse(
            { publishedCount: drafts.length, skippedCount, notifiedCount: assigned.length },
            skippedCount > 0
                ? `${drafts.length} shift(s) published, ${skippedCount} already published`
                : `${drafts.length} shift(s) published`
        );
    } catch (err) {
        console.error('Bulk publish shifts error:', err);
        return errorResponse('Internal server error', 500);
    }
}
