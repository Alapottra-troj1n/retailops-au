import { NextRequest } from 'next/server';
import { authorizationServerMetadata, publicOrigin } from '@/lib/mcp/oauth';
import { corsPreflight, oauthJson } from '@/lib/mcp/http';

/**
 * OAuth authorization server metadata (RFC 8414). Served at
 * /.well-known/oauth-authorization-server through a rewrite in next.config.ts.
 */
export const dynamic = 'force-dynamic';

export function GET(request: NextRequest) {
    return oauthJson(authorizationServerMetadata(publicOrigin(request)), 200, { 'Cache-Control': 'public, max-age=300' });
}

export const OPTIONS = corsPreflight;
