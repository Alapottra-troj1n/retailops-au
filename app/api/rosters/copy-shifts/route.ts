import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { toResponse } from '@/lib/action-result';
import { copyShiftsRange } from '@/lib/roster-copy-actions';

/**
 * POST /api/rosters/copy-shifts
 *
 * Copies shifts from a source date range [source_from, source_to]
 * to a target start date [target_start].
 *
 * Payload: { source_from: string, source_to: string, target_start: string,
 *            copy_tasks?: boolean, keep_assigned?: boolean }
 *
 * Copies are always DRAFTS, even into a published roster (4.4): they used to
 * inherit "published" and go live without anyone being told. Overnight shifts
 * keep ending the next morning (2.1). Each copy joins the roster that covers
 * its date — no overlapping roster is ever created (4.6).
 *
 * A copy is skipped and reported (never created) when it would overlap
 * another shift of the same employee, fall on their approved leave, belong to
 * an inactive employee, start in the past, or land in a locked roster — the
 * same rules as copy-many and duplicate.
 *
 * The rules live in lib/roster-copy-actions.ts, shared with the AI assistants.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['source_from', 'source_to', 'target_start']);
        if (validationError) return errorResponse(validationError, 400);

        return toResponse(await copyShiftsRange(await createClient(), authUser, body));
    } catch (err) {
        console.error('Copy shifts error:', err);
        return errorResponse('Internal server error', 500);
    }
}
