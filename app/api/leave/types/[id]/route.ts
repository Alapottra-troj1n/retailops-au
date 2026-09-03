import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * GET /api/leave/types/[id]
 * 
 * Get a specific leave type
 * Access: Authenticated
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id } = await params;
        const supabase = await createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return errorResponse('Unauthorized', 401);

        const { data, error } = await supabase
            .from('LeaveType')
            .select('*')
            .eq('leave_type_id', id)
            .single();

        if (error || !data) return errorResponse('Leave type not found', 404);
        return successResponse(data);
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}

/**
 * PUT /api/leave/types/[id]
 * PATCH /api/leave/types/[id]
 * 
 * Update leave type configuration
 * Access: Owner
 */
async function handleUpdate(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id } = await params;
        const authUser = await requirePermission('leave', 'write', 'owner');
        if (!authUser) return errorResponse('Unauthorized or Insufficient Permissions', 403);

        const body = await request.json();
        const { name, is_paid, accrual_rate, max_carry_over, requires_doc } = body;

        const updates: Record<string, any> = {
            updated_at: new Date().toISOString()
        };

        if (name !== undefined) {
            if (!name.trim()) return errorResponse('Leave type name cannot be empty', 400);
            updates.name = name.trim();
        }
        if (is_paid !== undefined) updates.is_paid = Boolean(is_paid);
        if (accrual_rate !== undefined) {
            updates.accrual_rate = accrual_rate !== null && accrual_rate !== '' ? Number(accrual_rate) : null;
        }
        if (max_carry_over !== undefined) {
            updates.max_carry_over = max_carry_over !== null && max_carry_over !== '' ? Number(max_carry_over) : null;
        }
        if (requires_doc !== undefined) updates.requires_doc = Boolean(requires_doc);

        const supabase = await createClient();
        const { data, error } = await supabase
            .from('LeaveType')
            .update(updates)
            .eq('leave_type_id', id)
            .eq('business_id', authUser.business_id)
            .select()
            .single();

        if (error) return errorResponse(error.message);
        if (!data) return errorResponse('Leave type not found', 404);

        return successResponse(data, 'Leave type updated successfully');
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}

export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
    return handleUpdate(request, context);
}

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
    return handleUpdate(request, context);
}

/**
 * DELETE /api/leave/types/[id]
 * 
 * Delete a leave type and its associated balances
 * Access: Owner
 */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const { id } = await params;
        const authUser = await requirePermission('leave', 'delete', 'owner');
        if (!authUser) return errorResponse('Unauthorized or Insufficient Permissions', 403);

        const supabase = await createClient();

        // 1. Delete associated leave balances for this leave type
        const { error: balanceErr } = await supabase
            .from('LeaveBalance')
            .delete()
            .eq('leave_type_id', id)
            .eq('business_id', authUser.business_id);

        if (balanceErr) {
            console.error('Failed to remove associated balances for leave type:', balanceErr.message);
        }

        // 2. Delete the leave type record
        const { error } = await supabase
            .from('LeaveType')
            .delete()
            .eq('leave_type_id', id)
            .eq('business_id', authUser.business_id);

        if (error) return errorResponse(error.message);
        return successResponse(null, 'Leave type deleted successfully');
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
