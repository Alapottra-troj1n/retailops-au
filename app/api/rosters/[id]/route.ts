import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getBusinessTimezone } from '@/lib/auth';
import { businessNow, localDateOf } from '@/lib/business-time';
import { ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';
import { releaseSwapTargets, ROSTER_LOCKED_MESSAGE, screenShiftsForDelete, type DeleteCandidate } from '@/lib/roster-guards';

interface RouteParams {
    params: Promise<{ id: string }>;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * GET /api/rosters/[id]
 *
 * Get a specific roster with shifts
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
    try {
        // Supervisors may VIEW rosters (read-only); mutations remain owner/manager.
        const authUser = await requirePermission('roster', 'read', 'owner', 'manager', 'supervisor');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        const [rosterRes, shiftsRes] = await Promise.all([
            supabase
                .from('Roster')
                .select('*')
                .eq('roster_id', id)
                .eq('business_id', authUser.business_id)
                .single(),
            supabase
                .from('Shift')
                .select('*, Employee:employee_id ( employee_id, first_name, last_name, role_title )')
                .eq('roster_id', id)
                .eq('business_id', authUser.business_id)
        ]);

        if (rosterRes.error || !rosterRes.data) return errorResponse('Roster not found', 404);

        const roster = {
            ...rosterRes.data,
            Shift: shiftsRes.data || []
        };

        return successResponse(roster);
    } catch (err) {
        console.error('Get roster error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PUT /api/rosters/[id]
 *
 * Update roster dates
 * Access: Owner, Manager
 *
 * Body:
 * {
 *   "start_date": "2026-03-03",
 *   "end_date": "2026-03-09"
 * }
 *
 * Refused (4.6): an end before the start, dates that would overlap another
 * roster, and a shrink that would leave any of its shifts outside it. A locked
 * roster cannot be changed.
 */
export async function PUT(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json();
        const supabase = await createClient();

        // Check roster exists and belongs to this business
        const { data: existing, error: findError } = await supabase
            .from('Roster')
            .select('*')
            .eq('roster_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (findError || !existing) return errorResponse('Roster not found', 404);
        if (existing.status === 'locked') return errorResponse(ROSTER_LOCKED_MESSAGE, 409);

        const updateData: Record<string, unknown> = {};

        if (body.start_date) updateData.start_date = body.start_date;
        if (body.end_date) updateData.end_date = body.end_date;

        if (Object.keys(updateData).length === 0) {
            return errorResponse('No valid fields to update', 400);
        }

        const newStart = localDateOf(String(updateData.start_date ?? existing.start_date));
        const newEnd = localDateOf(String(updateData.end_date ?? existing.end_date));
        if (!ISO_DATE.test(newStart) || !ISO_DATE.test(newEnd)) {
            return errorResponse('Dates must be in YYYY-MM-DD format.', 400);
        }
        if (newEnd < newStart) return errorResponse('end_date must not be before start_date', 400);

        // No overlap with another roster
        const { data: clash, error: clashError } = await supabase
            .from('Roster')
            .select('roster_id, start_date, end_date')
            .eq('business_id', authUser.business_id)
            .neq('roster_id', id)
            .lte('start_date', newEnd)
            .gte('end_date', newStart)
            .limit(1);
        if (clashError) return errorResponse('Failed to check other rosters', 500);
        if (clash && clash.length > 0) {
            return errorResponse(
                `These dates overlap another roster (${localDateOf(clash[0].start_date)} to ${localDateOf(clash[0].end_date)}).`,
                409
            );
        }

        // Cannot shrink past its own shifts
        const { count: outside, error: outsideError } = await supabase
            .from('Shift')
            .select('shift_id', { count: 'exact', head: true })
            .eq('business_id', authUser.business_id)
            .eq('roster_id', id)
            .or(`shift_date.lt.${newStart},shift_date.gt.${newEnd}T23:59:59`);
        if (outsideError) return errorResponse('Failed to check the roster\'s shifts', 500);
        if ((outside ?? 0) > 0) {
            return errorResponse(`${outside} shift(s) in this roster fall outside the new dates. Move or delete them first.`, 409);
        }

        updateData.start_date = newStart;
        updateData.end_date = newEnd;
        updateData.updated_at = new Date().toISOString();

        const { data: updated, error } = await supabase
            .from('Roster')
            .update(updateData)
            .eq('roster_id', id)
            .eq('business_id', authUser.business_id)
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);

        return successResponse(updated);
    } catch (err) {
        console.error('Update roster error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/rosters/[id]
 *
 * Delete a roster and its DRAFT shifts.
 * Access: Owner, Manager
 *
 * Refused (409) when the roster is published or locked, or when it holds any
 * published shift — worked or upcoming. Those are removed one by one through
 * the shift delete, which guards started shifts and tells the employee
 * (4.1 / 4.2). Draft rosters holding published shifts exist in live data, and
 * this used to delete them without a word to anyone. Also refused when any of
 * its draft shifts is being worked (clock-in or acted-on tasks).
 *
 * Order, so a failure cannot leave half a roster behind:
 *   1. swap requests that target one of its shifts are cancelled and unhooked
 *      (their FK would otherwise block the delete — 4.3);
 *   2. the Roster row is deleted in ONE statement. Shift.roster_id cascades,
 *      and the shifts' tasks, overrides and own swap requests cascade from
 *      the shifts, so the database removes everything or nothing.
 * Every step's error is checked; a failure returns an error, never 200.
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('roster', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = await createClient();

        const { data: roster, error: findError } = await supabase
            .from('Roster')
            .select('roster_id, status')
            .eq('roster_id', id)
            .eq('business_id', authUser.business_id)
            .single();

        if (findError || !roster) return errorResponse('Roster not found', 404);

        if (roster.status === 'locked') return errorResponse(ROSTER_LOCKED_MESSAGE, 409);
        if (roster.status === 'published') {
            return errorResponse('Cannot delete a published roster. Unpublish it first.', 409);
        }

        // 1. Its shifts — and whether any is published
        const { data: shifts, error: shiftsError } = await supabase
            .from('Shift')
            .select('shift_id, shift_status, employee_id, start_time, end_time')
            .eq('roster_id', id)
            .eq('business_id', authUser.business_id);
        if (shiftsError) return errorResponse('Failed to load the roster\'s shifts', 500);

        const published = (shifts ?? []).filter((s: { shift_status: string }) => s.shift_status === 'published');
        if (published.length > 0) {
            return errorResponse(
                `This roster has ${published.length} published shift(s). Delete or unpublish them from the roster first — staff are told when a published shift is removed.`,
                409
            );
        }

        // A draft shift someone is already working (clock-in, ticked tasks)
        // would lose those tasks through the cascade: refuse, same rule as
        // the single and bulk shift delete.
        const tz = await getBusinessTimezone(authUser.business_id);
        let screened;
        try {
            screened = await screenShiftsForDelete(supabase, authUser.business_id, (shifts ?? []) as DeleteCandidate[], businessNow(tz), tz);
        } catch (checkErr) {
            console.error('Delete roster check error:', checkErr);
            return errorResponse(ROSTER_CHECK_FAILED_MESSAGE, 503);
        }
        if (screened.refused.length > 0) {
            const n = screened.refused.length;
            return errorResponse(
                `This roster has ${n} shift${n === 1 ? '' : 's'} that ${n === 1 ? 'is' : 'are'} already being worked (clocked in or tasks completed), so it cannot be deleted.`,
                409,
                { refused: screened.refused.map(r => ({ shift_id: r.shift.shift_id, reason: r.reason })) }
            );
        }

        // 2. Release swap requests that target any of these shifts
        const shiftIds = (shifts ?? []).map((s: { shift_id: string }) => s.shift_id);
        const released = await releaseSwapTargets(supabase, authUser.business_id, shiftIds);
        if (released.error) return errorResponse(`Could not clear swap requests for this roster: ${released.error}`, 500);

        // 3. One statement: the roster, and through its cascade every shift
        const { error: deleteError } = await supabase
            .from('Roster')
            .delete()
            .eq('business_id', authUser.business_id)
            .eq('roster_id', id);
        if (deleteError) return errorResponse(`Failed to delete the roster: ${deleteError.message}`, 500);

        // Confirm: RLS can silently turn a delete into "0 rows".
        const { data: still } = await supabase.from('Roster').select('roster_id').eq('roster_id', id).maybeSingle();
        if (still) return errorResponse('The roster could not be deleted.', 500);

        return successResponse(null, 'Roster and all associated shifts deleted');
    } catch (err) {
        console.error('Delete roster error:', err);
        return errorResponse('Internal server error', 500);
    }
}
