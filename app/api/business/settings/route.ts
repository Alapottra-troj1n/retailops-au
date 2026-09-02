import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';

// The 5 boolean columns that live directly on the Business table.
// This list is the single source of truth for both GET and PATCH.
const BUSINESS_NOTIFICATION_COLUMNS = [
    'notify_managers_attendance',
    'notify_managers_shifts',
    'notify_managers_timesheets',
    'notify_managers_leave',
    'notify_managers_new_members',
] as const;

type NotificationKey = typeof BUSINESS_NOTIFICATION_COLUMNS[number];

/** Default values returned when a column hasn't been migrated yet in the DB. */
const NOTIFICATION_DEFAULTS: Record<NotificationKey, boolean> = {
    notify_managers_attendance: false,
    notify_managers_shifts: true,
    notify_managers_timesheets: true,
    notify_managers_leave: true,
    notify_managers_new_members: true,
};

/**
 * GET /api/business/settings
 * Fetch global business settings
 * Access: Owner
 */
export async function GET() {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        // Admin client bypasses RLS — safe here because requireRole('owner') has
        // already verified the caller owns this business.
        const adminClient = createAdminClient();

        const { data: business, error } = await adminClient
            .from('Business')
            .select(BUSINESS_NOTIFICATION_COLUMNS.join(', '))
            .eq('business_id', authUser.business_id)
            .single();

        if (error) {
            console.error('Fetch business settings error:', error.message);
            return errorResponse(error.message, 400);
        }

        // Apply defaults for any column that doesn't exist yet (pre-035 DB).
        const result: Record<string, boolean> = {};
        for (const key of BUSINESS_NOTIFICATION_COLUMNS) {
            result[key] = (business as any)?.[key] ?? NOTIFICATION_DEFAULTS[key];
        }

        return successResponse(result);
    } catch (err) {
        console.error('Fetch business settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/business/settings
 * Update global business settings
 * Access: Owner
 *
 * Body can include any subset of the 5 notification boolean keys.
 * Only the keys present in the body will be updated.
 */
export async function PATCH(request: NextRequest) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();

        // Build the update payload — only include valid notification columns.
        const updates: Partial<Record<NotificationKey, boolean>> = {};
        for (const key of BUSINESS_NOTIFICATION_COLUMNS) {
            if (key in body) {
                updates[key] = Boolean(body[key]);
            }
        }

        if (Object.keys(updates).length === 0) {
            return errorResponse('No valid settings provided.', 400);
        }

        const adminClient = createAdminClient();

        const { error } = await adminClient
            .from('Business')
            .update(updates)
            .eq('business_id', authUser.business_id);

        if (error) {
            console.error('Update business settings error:', error.message);
            return errorResponse('Failed to update settings.', 400);
        }

        return successResponse(null, 'Settings updated successfully');
    } catch (err) {
        console.error('Update business settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}
