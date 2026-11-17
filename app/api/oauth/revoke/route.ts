import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { authenticateClient, revokeToken } from '@/lib/mcp/oauth';
import { OAUTH_CORS, corsPreflight, oauthError, readForm } from '@/lib/mcp/http';

/** POST /api/oauth/revoke (RFC 7009). Revoking either token ends the connection. */
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
    const form = await readForm(request);
    const admin = createAdminClient();
    const client = await authenticateClient(admin, request, form);
    if (!client) return oauthError('invalid_client', 'Unknown client or wrong credentials.', 401);
    const token = form.get('token');
    if (token) await revokeToken(admin, client, token);
    return new NextResponse(null, { status: 200, headers: OAUTH_CORS });
}

export const OPTIONS = corsPreflight;
