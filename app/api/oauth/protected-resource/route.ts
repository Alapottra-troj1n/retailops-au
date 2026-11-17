import { NextRequest } from 'next/server';
import { protectedResourceMetadata, publicOrigin } from '@/lib/mcp/oauth';
import { corsPreflight, oauthJson } from '@/lib/mcp/http';

/**
 * Protected resource metadata for /api/mcp (RFC 9728). Served at
 * /.well-known/oauth-protected-resource and .../api/mcp through rewrites in
 * next.config.ts. Tells ChatGPT which authorization server to use.
 */
export const dynamic = 'force-dynamic';

export function GET(request: NextRequest) {
    return oauthJson(protectedResourceMetadata(publicOrigin(request)), 200, { 'Cache-Control': 'public, max-age=300' });
}

export const OPTIONS = corsPreflight;
