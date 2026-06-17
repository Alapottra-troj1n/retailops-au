import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * GET /api/business/settings
 * Fetch global business settings
 * Access: Owner
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const supabase = await createClient();

        const { data: business, error } = await supabase
            .from('Business')
            .select('notify_managers_attendance')
            .eq('business_id', authUser.business_id)
            .single();

        if (error) return errorResponse(error.message, 400);

        return successResponse(business);
    } catch (err) {
        console.error('Fetch business settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/business/settings
 * Update global business settings
 * Access: Owner
 * Body: { notify_managers_attendance: boolean }
 */
export async function PATCH(request: NextRequest) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        
        // Ensure we only update allowed fields
        const updateData: Record<string, any> = {};
        if ('notify_managers_attendance' in body) {
            updateData.notify_managers_attendance = Boolean(body.notify_managers_attendance);
        }

        if (Object.keys(updateData).length === 0) {
            return errorResponse('No valid fields to update', 400);
        }

        const supabase = await createClient();

        const { data: business, error } = await supabase
            .from('Business')
            .update(updateData)
            .eq('business_id', authUser.business_id)
            .select('notify_managers_attendance')
            .single();

        if (error) return errorResponse(error.message, 400);

        return successResponse(business, 'Settings updated successfully');
    } catch (err) {
        console.error('Update business settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}
