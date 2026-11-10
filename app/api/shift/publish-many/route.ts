import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { toResponse } from '@/lib/action-result';
import { publishShifts } from '@/lib/shift-actions';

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
 * The rules live in lib/shift-actions.ts, shared with the owner's WhatsApp
 * assistant.
 *
 * Response: { publishedCount, skippedCount, notifiedCount, refused: [{ shift_id, reason }] }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['ids']);
        if (validationError) return errorResponse(validationError, 400);

        const supabase = await createClient();
        return toResponse(await publishShifts(supabase, authUser, body.ids));
    } catch (err) {
        console.error('Bulk publish shifts error:', err);
        return errorResponse('Internal server error', 500);
    }
}
