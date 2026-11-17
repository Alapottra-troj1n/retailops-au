import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { consumeRateLimit } from '@/lib/rate-limit';
import { authenticateClient, exchangeCode, refreshTokens } from '@/lib/mcp/oauth';
import { clientIp, corsPreflight, oauthError, oauthJson, readForm } from '@/lib/mcp/http';

/**
 * POST /api/oauth/token: authorization_code (with PKCE) and refresh_token
 * grants. See lib/mcp/oauth.ts for lifetimes and rotation.
 */
export const dynamic = 'force-dynamic';

const TOKEN_RULE = { limit: 120, windowMs: 60 * 60_000 };

export async function POST(request: NextRequest) {
    const limited = await consumeRateLimit('mcp-token', clientIp(request), TOKEN_RULE.limit, TOKEN_RULE.windowMs);
    if (!limited.allowed) return oauthError('slow_down', 'Too many requests. Try again later.', 429);

    const form = await readForm(request);
    const admin = createAdminClient();
    const client = await authenticateClient(admin, request, form);
    if (!client) return oauthError('invalid_client', 'Unknown client or wrong credentials.', 401, { 'WWW-Authenticate': 'Basic' });

    const grant = form.get('grant_type');
    const result =
        grant === 'authorization_code'
            ? await exchangeCode(admin, client, form)
            : grant === 'refresh_token'
              ? await refreshTokens(admin, client, form)
              : null;

    if (!result) return oauthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token.');
    if (!result.ok) return oauthError(result.error, result.description, result.error === 'server_error' ? 500 : 400);
    return oauthJson(result.tokens);
}

export const OPTIONS = corsPreflight;
