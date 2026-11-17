import { NextResponse } from 'next/server';

/**
 * Response helpers for the OAuth endpoints. OAuth clients read RFC 6749
 * shaped errors ({ error, error_description }), not the app's
 * { success, error } envelope, so these routes do not use api-helpers.
 */

export const OAUTH_CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Protocol-Version',
};

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

export function oauthJson(body: unknown, status = 200, extra: Record<string, string> = {}) {
    return NextResponse.json(body, { status, headers: { ...OAUTH_CORS, ...NO_STORE, ...extra } });
}

export function oauthError(error: string, description: string, status = 400, extra: Record<string, string> = {}) {
    return oauthJson({ error, error_description: description }, status, extra);
}

export function corsPreflight() {
    return new NextResponse(null, { status: 204, headers: OAUTH_CORS });
}

/** A form-encoded body (the token and revoke endpoints), or JSON as a courtesy. */
export async function readForm(request: Request): Promise<URLSearchParams> {
    const type = request.headers.get('content-type') ?? '';
    if (type.includes('application/json')) {
        const json = await request.json().catch(() => ({}));
        const params = new URLSearchParams();
        if (json && typeof json === 'object') {
            for (const [k, v] of Object.entries(json)) if (typeof v === 'string') params.set(k, v);
        }
        return params;
    }
    return new URLSearchParams(await request.text());
}

export function clientIp(request: Request): string {
    return request.headers.get('x-forwarded-for')?.split(',')[0].trim() || request.headers.get('x-real-ip') || 'unknown';
}
