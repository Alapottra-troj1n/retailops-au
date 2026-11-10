import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { isWhatsAppConfigured } from '@/lib/whatsapp/cloud-api';
import { normaliseWhatsAppSettings, validateWhatsAppSettings } from '@/lib/whatsapp/access';

const NEEDS_MIGRATION = 'WhatsApp assistant settings need a database update (migration 053) before they can be saved.';
const NEEDS_MODULES_MIGRATION = 'Choosing modules needs a database update (migration 059) first.';

/** Whether the owner has linked a number (0 or 1). The assistant is owners only. */
async function linkedCount(businessId: string, userId: string): Promise<number> {
    const { count } = await createAdminClient()
        .from('WhatsAppLink')
        .select('link_id', { count: 'exact', head: true })
        .eq('business_id', businessId)
        .eq('user_id', userId);
    return count ?? 0;
}

/**
 * The Business row, whole. select('*') rather than a column list so a database
 * missing migration 053 or 059 still reads; the flags say which is missing.
 */
async function loadBusiness(businessId: string) {
    const { data, error } = await createAdminClient()
        .from('Business')
        .select('*')
        .eq('business_id', businessId)
        .maybeSingle();
    return {
        row: (data as Record<string, any> | null) ?? null,
        error,
        migrated: !!data && 'whatsapp_assistant_enabled' in data,
        modulesMigrated: !!data && 'whatsapp_modules' in data,
    };
}

/**
 * GET /api/business/whatsapp-settings
 *
 * The owner's WhatsApp assistant switch and module choices, whether the app's
 * WhatsApp number is configured, and whether the owner has linked.
 * Access: Owner.
 */
export async function GET() {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        if (authUser.role !== 'owner') return errorResponse('Forbidden', 403);

        const biz = await loadBusiness(authUser.business_id);
        if (biz.error) {
            console.error('Fetch WhatsApp settings error:', biz.error.message);
            return errorResponse('Failed to load WhatsApp settings.', 500);
        }
        return successResponse({
            ...normaliseWhatsAppSettings(biz.row),
            configured: isWhatsAppConfigured(),
            migrated: biz.migrated,
            modules_migrated: biz.modulesMigrated,
            linked_count: biz.migrated ? await linkedCount(authUser.business_id, authUser.user_id) : 0,
        });
    } catch (err) {
        console.error('Fetch WhatsApp settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/business/whatsapp-settings
 *
 * Body: { whatsapp_assistant_enabled?: boolean, whatsapp_modules?: { roster?: boolean, ... } }
 *
 * whatsapp_modules may name only the modules being changed; it is merged over
 * the stored map. Access: Owner. Takes effect on the next message: the webhook
 * reads these on every message, so switching off stops replies at once.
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

        const biz = await loadBusiness(authUser.business_id);
        if (biz.error || !biz.row) return errorResponse('Failed to update WhatsApp settings.', 400);
        if (!biz.migrated) return errorResponse(NEEDS_MIGRATION, 400);

        const update: Record<string, unknown> = {};
        if (result.updates.whatsapp_assistant_enabled !== undefined) {
            update.whatsapp_assistant_enabled = result.updates.whatsapp_assistant_enabled;
        }
        if (result.updates.whatsapp_modules) {
            if (!biz.modulesMigrated) return errorResponse(NEEDS_MODULES_MIGRATION, 400);
            update.whatsapp_modules = {
                ...normaliseWhatsAppSettings(biz.row).whatsapp_modules,
                ...result.updates.whatsapp_modules,
            };
        }

        const { data, error } = await createAdminClient()
            .from('Business')
            .update(update)
            .eq('business_id', authUser.business_id)
            .select('*')
            .maybeSingle();
        if (error) {
            console.error('Update WhatsApp settings error:', error.message);
            return errorResponse('Failed to update WhatsApp settings.', 400);
        }
        return successResponse(
            {
                ...normaliseWhatsAppSettings(data as any),
                configured: isWhatsAppConfigured(),
                migrated: true,
                modules_migrated: biz.modulesMigrated,
                linked_count: await linkedCount(authUser.business_id, authUser.user_id),
            },
            'WhatsApp assistant settings updated'
        );
    } catch (err) {
        console.error('Update WhatsApp settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}
