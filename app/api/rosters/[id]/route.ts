import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';

import { notifyRosterPublished } from '@/lib/notifications';

interface RouteParams {
    params: Promise<{ id: string }>;
}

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
 * Update roster dates or publish it
 * Access: Owner, Manager
 * 
 * Body:
 * {
 *   "start_date": "2026-03-03",
 *   "end_date": "2026-03-09",
 *   "status": "published"
 * }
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

        const updateData: Record<string, unknown> = {};

        if (body.start_date) updateData.start_date = body.start_date;
        if (body.end_date) updateData.end_date = body.end_date;

        if (Object.keys(updateData).length === 0) {
            return errorResponse('No valid fields to update', 400);
        }

        updateData.updated_at = new Date().toISOString();

        const { data: updated, error } = await supabase
            .from('Roster')
            .update(updateData)
            .eq('roster_id', id)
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
 * Delete a roster (draft only)
 * Access: Owner, Manager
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

        if (roster.status === 'published') {
            return errorResponse('Cannot delete a published roster. Unpublish it first.', 409);
        }

        // 1. Fetch all shift IDs belonging to this roster in this business
        const { data: shifts } = await supabase
            .from('Shift')
            .select('shift_id')
            .eq('roster_id', id)
            .eq('business_id', authUser.business_id);

        if (shifts && shifts.length > 0) {
            const shiftIds = shifts.map((s: any) => s.shift_id);

            // 2. Cleanly delete child records in parallel with explicit business_id index scoping
            await Promise.all([
                supabase
                    .from('ShiftChecklistItem')
                    .delete()
                    .eq('business_id', authUser.business_id)
                    .in('shift_id', shiftIds),
                supabase
                    .from('ShiftSwapRequest')
                    .delete()
                    .eq('business_id', authUser.business_id)
                    .in('shift_id', shiftIds)
            ]);
        }

        // 3. Delete shifts and roster record
        await supabase
            .from('Shift')
            .delete()
            .eq('business_id', authUser.business_id)
            .eq('roster_id', id);

        await supabase
            .from('Roster')
            .delete()
            .eq('business_id', authUser.business_id)
            .eq('roster_id', id);

        return successResponse(null, 'Roster and all associated shifts deleted');
    } catch (err) {
        console.error('Delete roster error:', err);
        return errorResponse('Internal server error', 500);
    }
}
