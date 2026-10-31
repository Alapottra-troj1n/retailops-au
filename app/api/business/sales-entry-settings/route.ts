import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import {
    normaliseSalesReminderSettings,
    normaliseThreshold,
    validateSalesReminderSettings,
    validateSalesThreshold,
} from '@/lib/sales-entry';

const COLUMNS = 'sales_variance_threshold, sales_reminder_enabled, sales_reminder_lead_minutes';
const NEEDS_MIGRATION = 'Sales Entry settings need a database update (migration 051) before they can be saved.';
const MISSING_COLUMN = /sales_variance_threshold|sales_reminder/;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function shape(row: Record<string, any> | null | undefined) {
    return {
        sales_variance_threshold: normaliseThreshold(row?.sales_variance_threshold),
        ...normaliseSalesReminderSettings(row),
    };
}

/**
 * GET /api/business/sales-entry-settings
 *
 * The Sales Entry settings: the mismatch limit (how far the safe drop may be
 * from cash sales before the owner is notified) and the "Enter your sales"
 * reminder (on/off, minutes before the shift ends). See lib/sales-entry.ts.
 *
 * Access: Owner, Manager (read). Defaults ($2.00, on, 30 minutes) on a
 * database without migration 051.
 */
export async function GET() {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (authUser.role !== 'owner' && authUser.role !== 'manager') return errorResponse('Forbidden', 403);

        const { data, error } = await createAdminClient()
            .from('Business')
            .select(COLUMNS)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        if (error && !MISSING_COLUMN.test(error.message || '')) {
            console.error('Fetch sales entry settings error:', error.message);
            return errorResponse('Failed to load sales entry settings.', 500);
        }
        return successResponse(shape(error ? null : data));
    } catch (err) {
        console.error('Fetch sales entry settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/business/sales-entry-settings
 *
 * Body: any of { sales_variance_threshold: number, sales_reminder_enabled:
 * boolean, sales_reminder_lead_minutes: number }
 *
 * Access: Owner. A new limit applies to entries submitted from now on; flags
 * already raised stay as they were.
 */
export async function PATCH(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (authUser.role !== 'owner') return errorResponse('Only the owner can change the sales mismatch limit.', 403);

        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object') return errorResponse('Invalid request body.', 400);

        const input = body as Record<string, unknown>;
        const updates: Record<string, unknown> = {};

        if ('sales_variance_threshold' in input) {
            const result = validateSalesThreshold(input.sales_variance_threshold);
            if ('error' in result) return errorResponse(result.error, 400);
            updates.sales_variance_threshold = result.value;
        }
        const reminder = validateSalesReminderSettings(input);
        if ('error' in reminder) return errorResponse(reminder.error, 400);
        Object.assign(updates, reminder.updates);

        if (Object.keys(updates).length === 0) return errorResponse('No valid settings provided.', 400);

        const admin = createAdminClient();
        const { data: before } = await admin
            .from('Business')
            .select(COLUMNS)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        const { data, error } = await admin
            .from('Business')
            .update(updates)
            .eq('business_id', authUser.business_id)
            .select(COLUMNS)
            .maybeSingle();
        if (error) {
            console.error('Update sales entry settings error:', error.message);
            return errorResponse(MISSING_COLUMN.test(error.message || '') ? NEEDS_MIGRATION : 'Failed to update the Sales Entry settings.', 400);
        }

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'Business',
            recordId: authUser.business_id,
            action: 'UPDATE',
            changedBy: authUser.user_id,
            beforeValue: before ?? null,
            afterValue: data ?? updates,
            reason: 'Sales Entry settings changed',
        });

        return successResponse(shape(data), 'Sales Entry settings updated');
    } catch (err) {
        console.error('Update sales entry settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}
