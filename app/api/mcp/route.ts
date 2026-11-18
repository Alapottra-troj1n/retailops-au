import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { businessToday } from '@/lib/business-time';
import { resolveTimezone } from '@/lib/timezone-utils';
import { consumeRateLimit } from '@/lib/rate-limit';
import { loadActor } from '@/lib/whatsapp/actor';
import { normaliseWhatsAppSettings } from '@/lib/whatsapp/access';
import { connectionForAccessToken, publicOrigin, revokeConnection, wwwAuthenticate } from '@/lib/mcp/oauth';
import { handleBody, parseErrorReply, type McpSession } from '@/lib/mcp/server';
import { createPendingStore } from '@/lib/mcp/pending';

/**
 * /api/mcp: the MCP endpoint ChatGPT connects to (migration 063).
 *
 * POST  JSON-RPC (one message or a batch), bearer token required. Answered
 *       with application/json; there is no server-to-client stream, so GET
 *       returns 405 as the Streamable HTTP transport allows.
 *
 * Every request re-reads the connection, the owner (loadActor: role,
 * deactivation, business) and the Business switches, so turning ChatGPT off,
 * disconnecting it or changing a module level takes effect on the next call.
 */

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** 300 calls per owner per hour: far above a conversation, bounds a runaway loop. */
const MCP_RULE = { limit: 300, windowMs: 60 * 60_000 };

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version',
    'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
};

function unauthorized(origin: string, invalid: boolean) {
    return NextResponse.json(
        { error: invalid ? 'invalid_token' : 'unauthorized', error_description: invalid ? 'The access token is invalid or expired.' : 'A bearer token is required.' },
        { status: 401, headers: { ...CORS, 'WWW-Authenticate': wwwAuthenticate(origin, invalid ? 'invalid_token' : undefined) } }
    );
}

export async function OPTIONS() {
    return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET() {
    return NextResponse.json({ error: 'Use POST.' }, { status: 405, headers: { ...CORS, Allow: 'POST, OPTIONS' } });
}

export async function DELETE() {
    return NextResponse.json({ error: 'This server keeps no sessions.' }, { status: 405, headers: { ...CORS, Allow: 'POST, OPTIONS' } });
}

export async function POST(request: NextRequest) {
    const origin = publicOrigin(request);
    const header = request.headers.get('authorization') ?? '';
    const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
    if (!token) return unauthorized(origin, false);

    const admin = createAdminClient();
    const connection = await connectionForAccessToken(admin, token);
    if (!connection) return unauthorized(origin, true);

    const actor = await loadActor(admin, connection);
    if (!actor) {
        // Deactivated, moved business or deleted: the connection dies with them.
        await revokeConnection(admin, connection.connection_id);
        return unauthorized(origin, true);
    }

    const limited = await consumeRateLimit('mcp', actor.user_id, MCP_RULE.limit, MCP_RULE.windowMs);
    if (!limited.allowed) {
        return NextResponse.json(
            { error: 'Too many requests. Try again later.' },
            { status: 429, headers: { ...CORS, 'Retry-After': String(limited.retryAfterSeconds || 60) } }
        );
    }

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return NextResponse.json(parseErrorReply(), { status: 400, headers: CORS });
    }

    // select('*'): a database without 063 has no chatgpt_enabled and reads as off.
    const { data: business } = await admin.from('Business').select('*').eq('business_id', actor.business_id).maybeSingle();
    const row = (business as Record<string, any> | null) ?? null;
    const timezone = resolveTimezone(row?.timezone);
    const settings = normaliseWhatsAppSettings(row);

    const session: McpSession = {
        actor,
        enabled: row?.chatgpt_enabled === true,
        modules: settings.whatsapp_modules,
        businessName: row?.business_name || 'your business',
        toolContext: () => ({ admin, actor, timezone, today: businessToday(timezone), modules: settings.whatsapp_modules }),
        pending: createPendingStore(admin, { business_id: actor.business_id, user_id: actor.user_id, connection_id: connection.connection_id }),
    };

    const [reply] = await Promise.all([
        handleBody(body, session),
        // Shown in Settings as "last used". A failure here must not fail the call.
        admin
            .from('McpConnection')
            .update({ last_used_at: new Date().toISOString() })
            .eq('connection_id', connection.connection_id)
            .then(() => undefined, () => undefined),
    ]);
    if (reply === null) return new NextResponse(null, { status: 202, headers: CORS });
    return NextResponse.json(reply, { headers: CORS });
}
