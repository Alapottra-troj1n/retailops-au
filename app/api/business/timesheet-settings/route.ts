import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import {
    loadTimesheetSettings,
    validateTimesheetSettings,
} from '@/lib/timesheet-settings';

/**
 * GET /api/business/timesheet-settings
 *
 * The business's timesheet rules: auto-approve, grace, rounding, pay-week
 * start and super rate. See lib/timesheet-settings.ts for the shape.
 *
 * Access: Owner, Manager. Managers read it because the manager timesheet page
 * needs the pay-week start to draw the same week the owner sees, and the super
 * rate to show super beside a gross figure they are already allowed to see.
 * Nothing here is sensitive; only the owner may change it.
 */
export async function GET() {
    try {
        // Timesheets read, not owner/manager only: a custom role or add-on
        // on /manager/timesheets needs the same pay-week start, or its weeks
        // are drawn from a different day than everyone else's.
        const authUser = await requirePermission('timesheets', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Forbidden', 403);

        // Admin client bypasses RLS — safe here because the caller's business
        // is taken from their verified claims, never from the request.
        const settings = await loadTimesheetSettings(createAdminClient(), authUser.business_id);
        return successResponse(settings);
    } catch (err) {
        console.error('Fetch timesheet settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/business/timesheet-settings
 *
 * Body: any subset of the settings keys. Validated against the same bounds the
 * migration enforces, so a bad value is refused in words rather than as a
 * constraint error.
 *
 * Access: Owner
 */
export async function PATCH(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (authUser.role !== 'owner') return errorResponse('Only the owner can change timesheet settings.', 403);

        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object') return errorResponse('Invalid request body.', 400);

        const result = validateTimesheetSettings(body as Record<string, unknown>);
        if ('error' in result) return errorResponse(result.error, 400);

        const adminClient = createAdminClient();
        const { error } = await adminClient
            .from('Business')
            .update(result.updates)
            .eq('business_id', authUser.business_id);

        if (error) {
            console.error('Update timesheet settings error:', error.message);
            return errorResponse('Failed to update timesheet settings.', 400);
        }

        const settings = await loadTimesheetSettings(adminClient, authUser.business_id);
        return successResponse(settings, 'Timesheet settings updated');
    } catch (err) {
        console.error('Update timesheet settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}
