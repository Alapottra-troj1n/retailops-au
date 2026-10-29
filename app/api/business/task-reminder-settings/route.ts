import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import {
    normaliseTaskReminderSettings,
    validateTaskReminderSettings,
} from '@/lib/task-reminders';

const COLUMNS = 'task_reminders_enabled, task_reminder_interval_minutes';
const NEEDS_MIGRATION = 'Task reminder settings need a database update (migration 049) before they can be saved.';

/**
 * GET /api/business/task-reminder-settings
 *
 * Whether staff are reminded about unfinished tasks during a shift, and how
 * often. See lib/task-reminders.ts.
 *
 * Access: Owner, Manager (read). Falls back to the defaults (on, every hour)
 * on a database without migration 049.
 */
export async function GET() {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (authUser.role !== 'owner' && authUser.role !== 'manager') return errorResponse('Forbidden', 403);

        // Admin client, scoped to the caller's business from verified claims.
        const { data, error } = await createAdminClient()
            .from('Business')
            .select(COLUMNS)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        if (error && !/task_reminder/.test(error.message || '')) {
            console.error('Fetch task reminder settings error:', error.message);
            return errorResponse('Failed to load task reminder settings.', 500);
        }
        return successResponse(normaliseTaskReminderSettings(error ? null : data));
    } catch (err) {
        console.error('Fetch task reminder settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/business/task-reminder-settings
 *
 * Body: { task_reminders_enabled?: boolean, task_reminder_interval_minutes?: number }
 *
 * Access: Owner
 */
export async function PATCH(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (authUser.role !== 'owner') return errorResponse('Only the owner can change task reminder settings.', 403);

        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object') return errorResponse('Invalid request body.', 400);

        const result = validateTaskReminderSettings(body as Record<string, unknown>);
        if ('error' in result) return errorResponse(result.error, 400);

        const admin = createAdminClient();
        const { data, error } = await admin
            .from('Business')
            .update(result.updates)
            .eq('business_id', authUser.business_id)
            .select(COLUMNS)
            .maybeSingle();
        if (error) {
            console.error('Update task reminder settings error:', error.message);
            return errorResponse(/task_reminder/.test(error.message || '') ? NEEDS_MIGRATION : 'Failed to update task reminder settings.', 400);
        }
        return successResponse(normaliseTaskReminderSettings(data), 'Task reminder settings updated');
    } catch (err) {
        console.error('Update task reminder settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}
