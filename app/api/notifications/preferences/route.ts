import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * GET /api/notifications/preferences
 *
 * Fetch notification preferences for the current user.
 *
 * Uses the admin client (service-role key, bypasses RLS) because
 * UserNotificationPreference has RLS policies that previously caused
 * reads to silently return [] on permission errors — making every
 * toggle snap back to its default (true) immediately after being saved.
 */
export async function GET() {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        const adminClient = createAdminClient();

        const { data: preferences, error } = await adminClient
            .from('UserNotificationPreference')
            .select('type, is_enabled')
            .eq('user_id', authUser.user_id);

        if (error) {
            // If the table doesn't exist yet, return empty array (defaults apply in the UI)
            console.warn('UserNotificationPreference fetch error:', error.message);
            return successResponse([]);
        }

        return successResponse(preferences || []);
    } catch (err) {
        console.error('Fetch preferences error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/notifications/preferences
 *
 * Update a single notification preference for the current user.
 * Body: { type: string, is_enabled: boolean }
 *
 * Uses the admin client to guarantee the upsert succeeds regardless of
 * the caller's RLS context (previously a createClient() write could be
 * silently dropped by a missing policy, while still returning 200 OK).
 */
export async function PATCH(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const { type, is_enabled } = body;

        if (!type) return errorResponse('Notification type is required', 400);
        if (typeof is_enabled !== 'boolean') return errorResponse('is_enabled must be a boolean', 400);

        const adminClient = createAdminClient();

        const { error } = await adminClient
            .from('UserNotificationPreference')
            .upsert({
                user_id: authUser.user_id,
                business_id: authUser.business_id,
                type,
                is_enabled,
                updated_at: new Date().toISOString(),
            }, {
                onConflict: 'user_id,type',
            });

        if (error) {
            console.error('Update preference error:', error);
            // Before migration 056 the preference had to belong to a "User"
            // row, which plain employees do not have. Say so plainly instead of
            // showing a database constraint name.
            if (/user_id_fkey|foreign key/i.test(error.message || '')) {
                return errorResponse('Notification settings cannot be saved for staff accounts yet. Ask the owner to apply the latest database update (migration 056).', 409);
            }
            return errorResponse(error.message, 400);
        }

        return successResponse(null, 'Preference updated');
    } catch (err) {
        console.error('Update preference error:', err);
        return errorResponse('Internal server error', 500);
    }
}
