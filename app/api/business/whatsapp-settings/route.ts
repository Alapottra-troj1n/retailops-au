import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { isWhatsAppConfigured } from '@/lib/whatsapp/cloud-api';
import {
    normaliseWhatsAppSettings,
    validateWhatsAppSettings,
    WHATSAPP_SETTINGS_COLUMNS,
} from '@/lib/whatsapp/access';

const NEEDS_MIGRATION = 'WhatsApp assistant settings need a database update (migration 053) before they can be saved.';

/** How many people in the business have linked a number. */
async function linkedCount(businessId: string): Promise<number> {
    const { count } = await createAdminClient()
        .from('WhatsAppLink')
        .select('link_id', { count: 'exact', head: true })
        .eq('business_id', businessId);
    return count ?? 0;
}

/**
 * GET /api/business/whatsapp-settings
 *
 * The owner's WhatsApp assistant switches, whether the app's WhatsApp number
 * is configured, and how many people have linked. Access: Owner.
 */
export async function GET() {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (authUser.role !== 'owner') return errorResponse('Forbidden', 403);

        const { data, error } = await createAdminClient()
            .from('Business')
            .select(WHATSAPP_SETTINGS_COLUMNS)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        if (error && !/whatsapp_/.test(error.message || '')) {
            console.error('Fetch WhatsApp settings error:', error.message);
            return errorResponse('Failed to load WhatsApp settings.', 500);
        }
        return successResponse({
            ...normaliseWhatsAppSettings(error ? null : (data as any)),
            configured: isWhatsAppConfigured(),
            migrated: !error,
            linked_count: error ? 0 : await linkedCount(authUser.business_id),
        });
    } catch (err) {
        console.error('Fetch WhatsApp settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/business/whatsapp-settings
 *
 * Body: { whatsapp_assistant_enabled?, whatsapp_allow_managers?, whatsapp_allow_staff? }
 *
 * Access: Owner. Takes effect on the next message: the webhook reads these on
 * every message, so switching off stops replies at once.
 */
export async function PATCH(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (authUser.role !== 'owner') return errorResponse('Only the owner can change WhatsApp assistant settings.', 403);

        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object') return errorResponse('Invalid request body.', 400);

        const result = validateWhatsAppSettings(body as Record<string, unknown>);
        if ('error' in result) return errorResponse(result.error, 400);

        const { data, error } = await createAdminClient()
            .from('Business')
            .update(result.updates)
            .eq('business_id', authUser.business_id)
            .select(WHATSAPP_SETTINGS_COLUMNS)
            .maybeSingle();
        if (error) {
            console.error('Update WhatsApp settings error:', error.message);
            return errorResponse(/whatsapp_/.test(error.message || '') ? NEEDS_MIGRATION : 'Failed to update WhatsApp settings.', 400);
        }
        return successResponse(
            {
                ...normaliseWhatsAppSettings(data as any),
                configured: isWhatsAppConfigured(),
                migrated: true,
                linked_count: await linkedCount(authUser.business_id),
            },
            'WhatsApp assistant settings updated'
        );
    } catch (err) {
        console.error('Update WhatsApp settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}
