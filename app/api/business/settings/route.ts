import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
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

        // 1. Fetch business table settings
        const { data: business, error } = await supabase
            .from('Business')
            .select('notify_managers_attendance')
            .eq('business_id', authUser.business_id)
            .single();

        if (error) return errorResponse(error.message, 400);

        // 2. Fetch all managers in the business
        const { data: users } = await supabase
            .from('User')
            .select('user_id')
            .eq('business_id', authUser.business_id)
            .eq('role', 'manager');

        const managerIds = users?.map((u: any) => u.user_id) || [];

        // 3. For other settings, determine collective state.
        // Default is true (enabled) for these types.
        const collectivePrefs = {
            notify_managers_shifts: true,
            notify_managers_timesheets: true,
            notify_managers_leave: true,
            notify_managers_new_members: true,
        };

        if (managerIds.length > 0) {
            // Fetch any disabled preferences for these managers
            const { data: disabledPrefs } = await supabase
                .from('UserNotificationPreference')
                .select('type')
                .in('user_id', managerIds)
                .eq('is_enabled', false)
                .in('type', ['SHIFT_SWAP_REQUESTED', 'TIMESHEET_SUBMITTED', 'LEAVE_REQUESTED', 'EMPLOYEE_JOINED']);

            if (disabledPrefs) {
                disabledPrefs.forEach((p: any) => {
                    if (p.type === 'SHIFT_SWAP_REQUESTED') collectivePrefs.notify_managers_shifts = false;
                    if (p.type === 'TIMESHEET_SUBMITTED') collectivePrefs.notify_managers_timesheets = false;
                    if (p.type === 'LEAVE_REQUESTED') collectivePrefs.notify_managers_leave = false;
                    if (p.type === 'EMPLOYEE_JOINED') collectivePrefs.notify_managers_new_members = false;
                });
            }
        }

        return successResponse({
            notify_managers_attendance: business.notify_managers_attendance,
            ...collectivePrefs,
        });
    } catch (err) {
        console.error('Fetch business settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/business/settings
 * Update global business settings
 * Access: Owner
 */
export async function PATCH(request: NextRequest) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const supabase = await createClient();
        const adminClient = createAdminClient();

        // 1. Update Business table settings
        if ('notify_managers_attendance' in body) {
            const { error: busUpdateError } = await supabase
                .from('Business')
                .update({ notify_managers_attendance: Boolean(body.notify_managers_attendance) })
                .eq('business_id', authUser.business_id);

            if (busUpdateError) {
                console.error('Failed to update business attendance setting:', busUpdateError.message);
                return errorResponse('Failed to update settings.', 400);
            }
        }

        // 2. Fetch all managers in the business
        const { data: users } = await supabase
            .from('User')
            .select('user_id')
            .eq('business_id', authUser.business_id)
            .eq('role', 'manager');

        const managerIds = users?.map((u: any) => u.user_id) || [];

        // 3. Batch upsert manager preferences for other types
        const typesMap: Record<string, string> = {
            notify_managers_shifts: 'SHIFT_SWAP_REQUESTED',
            notify_managers_timesheets: 'TIMESHEET_SUBMITTED',
            notify_managers_leave: 'LEAVE_REQUESTED',
            notify_managers_new_members: 'EMPLOYEE_JOINED'
        };

        if (managerIds.length > 0) {
            for (const [bodyKey, prefType] of Object.entries(typesMap)) {
                if (bodyKey in body) {
                    const isEnabled = Boolean(body[bodyKey]);
                    
                    // Upsert preference for each manager
                    const upsertData = managerIds.map((uid: string) => ({
                        user_id: uid,
                        business_id: authUser.business_id,
                        type: prefType,
                        is_enabled: isEnabled,
                        updated_at: new Date().toISOString()
                    }));

                    const { error: prefError } = await adminClient
                        .from('UserNotificationPreference')
                        .upsert(upsertData, {
                            onConflict: 'user_id,type'
                        });

                    if (prefError) {
                        console.error(`Failed to batch update preference ${prefType}:`, prefError.message);
                        return errorResponse('Failed to update manager preferences. Please try again.', 400);
                    }
                }
            }
        }

        return successResponse(null, 'Settings updated successfully');
    } catch (err) {
        console.error('Update business settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}
