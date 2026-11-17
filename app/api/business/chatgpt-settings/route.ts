import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { mcpResourceUrl, publicOrigin, revokeConnection } from '@/lib/mcp/oauth';

/**
 * /api/business/chatgpt-settings — the owner's ChatGPT connector (migration 063).
 *
 *   GET     { chatgpt_enabled, migrated, mcp_url, connections[] }
 *   PATCH   { chatgpt_enabled: boolean }
 *   DELETE  ?connection_id=…   disconnect one ChatGPT account
 *
 * What ChatGPT may look up is the shared AI-assistant module levels, saved
 * through /api/business/whatsapp-settings. Access: Owner.
 */

async function ownerOrError() {
    const user = await getAuthUser();
    if (!user) return { error: errorResponse('Unauthorized', 401) } as const;
    if (user.role !== 'owner') return { error: errorResponse('Only the owner can manage the ChatGPT connection.', 403) } as const;
    return { user } as const;
}

async function status(request: NextRequest, businessId: string) {
    const admin = createAdminClient();
    const { data: business, error } = await admin.from('Business').select('*').eq('business_id', businessId).maybeSingle();
    if (error) throw new Error(error.message);
    const row = (business as Record<string, any> | null) ?? null;
    const migrated = !!row && 'chatgpt_enabled' in row;

    let connections: Array<{ connection_id: string; client_name: string; created_at: string; last_used_at: string | null }> = [];
    if (migrated) {
        const { data } = await admin
            .from('McpConnection')
            .select('connection_id, client_name, created_at, last_used_at')
            .eq('business_id', businessId)
            .is('revoked_at', null)
            .gt('refresh_expires_at', new Date().toISOString())
            .order('created_at', { ascending: false });
        connections = data ?? [];
    }

    return {
        chatgpt_enabled: row?.chatgpt_enabled === true,
        migrated,
        mcp_url: mcpResourceUrl(publicOrigin(request)),
        connections,
    };
}

export async function GET(request: NextRequest) {
    try {
        const who = await ownerOrError();
        if ('error' in who) return who.error;
        return successResponse(await status(request, who.user.business_id));
    } catch (err) {
        console.error('Fetch ChatGPT settings error:', err);
        return errorResponse('Failed to load ChatGPT settings.', 500);
    }
}

export async function PATCH(request: NextRequest) {
    try {
        const who = await ownerOrError();
        if ('error' in who) return who.error;
        const body = await request.json().catch(() => null);
        if (!body || typeof body.chatgpt_enabled !== 'boolean') return errorResponse('chatgpt_enabled must be true or false.', 400);

        const { error } = await createAdminClient()
            .from('Business')
            .update({ chatgpt_enabled: body.chatgpt_enabled })
            .eq('business_id', who.user.business_id);
        if (error) {
            console.error('Update ChatGPT settings error:', error.message);
            return errorResponse('ChatGPT settings need a database update (migration 063) first.', 400);
        }
        return successResponse(await status(request, who.user.business_id), body.chatgpt_enabled ? 'ChatGPT access turned on' : 'ChatGPT access turned off');
    } catch (err) {
        console.error('Update ChatGPT settings error:', err);
        return errorResponse('Internal server error', 500);
    }
}

export async function DELETE(request: NextRequest) {
    try {
        const who = await ownerOrError();
        if ('error' in who) return who.error;
        const id = request.nextUrl.searchParams.get('connection_id');
        if (!id) return errorResponse('connection_id is required.', 400);

        const admin = createAdminClient();
        const { data } = await admin
            .from('McpConnection')
            .select('connection_id')
            .eq('connection_id', id)
            .eq('business_id', who.user.business_id)
            .maybeSingle();
        if (!data) return errorResponse('Connection not found.', 404);
        await revokeConnection(admin, id);
        return successResponse(await status(request, who.user.business_id), 'ChatGPT disconnected');
    } catch (err) {
        console.error('Disconnect ChatGPT error:', err);
        return errorResponse('Internal server error', 500);
    }
}
