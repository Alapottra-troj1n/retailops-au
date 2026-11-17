import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { consumeRateLimit } from '@/lib/rate-limit';
import { registerClient, validateRegistration } from '@/lib/mcp/oauth';
import { clientIp, corsPreflight, oauthError, oauthJson } from '@/lib/mcp/http';

/**
 * POST /api/oauth/register: dynamic client registration (RFC 7591).
 *
 * Open by design: registering grants nothing. A client still needs an owner
 * to sign in and press Allow on /oauth/authorize, and codes only go to the
 * redirect URIs registered here. Rate limited per address.
 */
export const dynamic = 'force-dynamic';

const REGISTER_RULE = { limit: 20, windowMs: 60 * 60_000 };

export async function POST(request: NextRequest) {
    const limited = await consumeRateLimit('mcp-register', clientIp(request), REGISTER_RULE.limit, REGISTER_RULE.windowMs);
    if (!limited.allowed) return oauthError('slow_down', 'Too many registrations. Try again later.', 429);

    const body = await request.json().catch(() => null);
    const v = validateRegistration(body);
    if (!v.ok) return oauthError(v.error, v.description);

    const created = await registerClient(createAdminClient(), v);
    if (!created) return oauthError('server_error', 'Could not register the client.', 500);

    return oauthJson(
        {
            client_id: created.client_id,
            ...(created.client_secret ? { client_secret: created.client_secret, client_secret_expires_at: 0 } : {}),
            client_id_issued_at: Math.floor(Date.now() / 1000),
            client_name: v.client_name,
            redirect_uris: v.redirect_uris,
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: v.auth_method,
            scope: 'mcp',
        },
        201
    );
}

export const OPTIONS = corsPreflight;
