import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * OAuth 2.1 for the ChatGPT connector (migration 063).
 *
 * WHY OUR OWN AUTHORIZATION SERVER
 *   ChatGPT connects to a remote MCP server with OAuth: it discovers the
 *   server from /.well-known metadata, registers itself (dynamic client
 *   registration, RFC 7591), sends the owner to /oauth/authorize, and
 *   exchanges the code with PKCE. The owner signs in with their normal app
 *   login, so no second password exists.
 *
 * WHAT IS STORED
 *   Codes and tokens are random 32-byte values; only their SHA-256 is kept.
 *   A database leak therefore hands out nothing usable.
 *
 * LIFETIMES
 *   code 5 minutes, one use · access token 1 hour · refresh token 60 days,
 *   rotated on every use (the old one stops working at once).
 *
 * The pure helpers come first (tested in lib/__tests__/mcp.test.ts); the
 * database functions take the admin client, since the tables are service-role
 * only.
 */

export const MCP_SCOPE = 'mcp';
export const CODE_TTL_MS = 5 * 60_000;
export const ACCESS_TTL_MS = 60 * 60_000;
export const REFRESH_TTL_MS = 60 * 24 * 60 * 60_000;

export const AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'] as const;
export type AuthMethod = (typeof AUTH_METHODS)[number];

// ── Pure helpers ─────────────────────────────────────────────────────────────

export function randomToken(prefix: string): string {
    return `${prefix}_${randomBytes(32).toString('base64url')}`;
}

export function sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

/** PKCE S256: base64url(SHA-256(verifier)) === challenge. Plain is not accepted. */
export function verifyPkce(verifier: string, challenge: string): boolean {
    if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
    const expected = createHash('sha256').update(verifier).digest('base64url');
    const a = Buffer.from(expected);
    const b = Buffer.from(challenge);
    return a.length === b.length && timingSafeEqual(a, b);
}

export function safeEqualHex(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * A redirect URI we will send a code to: https anywhere, or http only on
 * this machine (for local testing with MCP Inspector). No fragments.
 */
export function isAllowedRedirectUri(raw: unknown): raw is string {
    if (typeof raw !== 'string' || raw.length > 2000) return false;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return false;
    }
    if (url.hash) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

/**
 * The public origin of this deployment, as the caller sees it. The issuer and
 * every metadata URL are built from it, so they always match the address
 * ChatGPT used (Vercel preview, production or a custom domain).
 */
export function publicOrigin(request: Request): string {
    const override = process.env.MCP_PUBLIC_URL;
    if (override) return override.replace(/\/+$/, '');
    const headers = request.headers;
    const host = headers.get('x-forwarded-host') ?? headers.get('host');
    if (host) {
        const proto = headers.get('x-forwarded-proto') ?? (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https');
        return `${proto.split(',')[0].trim()}://${host.split(',')[0].trim()}`;
    }
    return new URL(request.url).origin;
}

export function mcpResourceUrl(origin: string): string {
    return `${origin}/api/mcp`;
}

export function authorizationServerMetadata(origin: string) {
    return {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/api/oauth/token`,
        registration_endpoint: `${origin}/api/oauth/register`,
        revocation_endpoint: `${origin}/api/oauth/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: [...AUTH_METHODS],
        revocation_endpoint_auth_methods_supported: [...AUTH_METHODS],
        scopes_supported: [MCP_SCOPE],
        service_documentation: `${origin}/owner/settings#chatgpt-connector`,
    };
}

export function protectedResourceMetadata(origin: string) {
    return {
        resource: mcpResourceUrl(origin),
        authorization_servers: [origin],
        scopes_supported: [MCP_SCOPE],
        bearer_methods_supported: ['header'],
        resource_name: 'RetailOps AU',
    };
}

/** The WWW-Authenticate header a 401 from /api/mcp carries, pointing at the metadata. */
export function wwwAuthenticate(origin: string, error?: 'invalid_token'): string {
    const parts = [`resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp"`, `scope="${MCP_SCOPE}"`];
    if (error) parts.unshift(`error="${error}"`);
    return `Bearer ${parts.join(', ')}`;
}

export interface RegisteredClient {
    client_id: string;
    client_secret_hash: string | null;
    client_name: string;
    redirect_uris: string[];
    token_endpoint_auth_method: AuthMethod;
}

/** Validate an RFC 7591 registration body. */
export function validateRegistration(
    body: unknown
): { ok: true; client_name: string; redirect_uris: string[]; auth_method: AuthMethod } | { ok: false; error: string; description: string } {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { ok: false, error: 'invalid_client_metadata', description: 'Body must be a JSON object.' };
    }
    const b = body as Record<string, unknown>;
    const uris = b.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) {
        return { ok: false, error: 'invalid_redirect_uri', description: 'redirect_uris must list 1 to 10 URIs.' };
    }
    if (!uris.every(isAllowedRedirectUri)) {
        return { ok: false, error: 'invalid_redirect_uri', description: 'Each redirect URI must be https (or http on localhost) with no fragment.' };
    }
    const grants = b.grant_types;
    if (grants !== undefined && (!Array.isArray(grants) || grants.some((g) => g !== 'authorization_code' && g !== 'refresh_token'))) {
        return { ok: false, error: 'invalid_client_metadata', description: 'Only authorization_code and refresh_token grants are supported.' };
    }
    const method = b.token_endpoint_auth_method ?? 'none';
    if (typeof method !== 'string' || !(AUTH_METHODS as readonly string[]).includes(method)) {
        return { ok: false, error: 'invalid_client_metadata', description: `token_endpoint_auth_method must be one of ${AUTH_METHODS.join(', ')}.` };
    }
    const rawName = typeof b.client_name === 'string' ? b.client_name.trim() : '';
    return {
        ok: true,
        client_name: (rawName || 'AI assistant').slice(0, 80),
        redirect_uris: uris as string[],
        auth_method: method as AuthMethod,
    };
}

export interface AuthorizeRequest {
    client_id: string;
    redirect_uri: string;
    code_challenge: string;
    state: string | null;
    scope: string;
    resource: string | null;
}

/**
 * Check the /oauth/authorize query against the registered client.
 *
 * An unknown client or redirect URI is shown on our page, never redirected:
 * sending an error to an unverified URI is how open redirects happen. Anything
 * else wrong is reported back to the (verified) redirect URI, as OAuth expects.
 */
export function validateAuthorizeRequest(
    params: Record<string, string | undefined>,
    client: RegisteredClient | null
):
    | { ok: true; request: AuthorizeRequest }
    | { ok: false; redirect: false; message: string }
    | { ok: false; redirect: true; redirect_uri: string; state: string | null; error: string; description: string } {
    if (!client) return { ok: false, redirect: false, message: 'This connection link is not valid. Start again from ChatGPT.' };
    const redirectUri = params.redirect_uri;
    if (!redirectUri || !client.redirect_uris.includes(redirectUri)) {
        return { ok: false, redirect: false, message: 'This connection link points somewhere we do not recognise. Start again from ChatGPT.' };
    }
    const state = params.state ?? null;
    const fail = (error: string, description: string) =>
        ({ ok: false, redirect: true, redirect_uri: redirectUri, state, error, description }) as const;

    if (params.response_type !== 'code') return fail('unsupported_response_type', 'response_type must be code.');
    if (!params.code_challenge || !/^[A-Za-z0-9\-_]{43}$/.test(params.code_challenge)) {
        return fail('invalid_request', 'A PKCE code_challenge is required.');
    }
    if ((params.code_challenge_method ?? 'plain') !== 'S256') return fail('invalid_request', 'code_challenge_method must be S256.');
    const requested = (params.scope ?? MCP_SCOPE).split(/\s+/).filter(Boolean);
    if (requested.some((s) => s !== MCP_SCOPE)) return fail('invalid_scope', `Only the "${MCP_SCOPE}" scope is available.`);

    return {
        ok: true,
        request: {
            client_id: client.client_id,
            redirect_uri: redirectUri,
            code_challenge: params.code_challenge,
            state,
            scope: MCP_SCOPE,
            resource: params.resource ?? null,
        },
    };
}

/** redirect_uri with the given params appended (keeps any existing query). */
export function withParams(uri: string, params: Record<string, string | null | undefined>): string {
    const url = new URL(uri);
    for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v);
    return url.toString();
}

// ── Database ─────────────────────────────────────────────────────────────────

export async function registerClient(
    admin: SupabaseClient,
    input: { client_name: string; redirect_uris: string[]; auth_method: AuthMethod }
): Promise<{ client_id: string; client_secret: string | null } | null> {
    const client_id = randomToken('aupc');
    const client_secret = input.auth_method === 'none' ? null : randomToken('aups');
    const { error } = await admin.from('McpOAuthClient').insert({
        client_id,
        client_secret_hash: client_secret ? sha256(client_secret) : null,
        client_name: input.client_name,
        redirect_uris: input.redirect_uris,
        token_endpoint_auth_method: input.auth_method,
    });
    if (error) {
        console.error('[mcp-oauth] register:', error.message);
        return null;
    }
    return { client_id, client_secret };
}

export async function loadClient(admin: SupabaseClient, clientId: string | undefined | null): Promise<RegisteredClient | null> {
    if (!clientId || clientId.length > 200) return null;
    const { data } = await admin
        .from('McpOAuthClient')
        .select('client_id, client_secret_hash, client_name, redirect_uris, token_endpoint_auth_method')
        .eq('client_id', clientId)
        .maybeSingle();
    return (data as RegisteredClient | null) ?? null;
}

/**
 * Authenticate the client at the token endpoint. Public clients (PKCE) send
 * only client_id; confidential ones also prove the secret, by Basic header or
 * in the body, as they registered.
 */
export async function authenticateClient(
    admin: SupabaseClient,
    request: Request,
    form: URLSearchParams
): Promise<RegisteredClient | null> {
    let clientId = form.get('client_id');
    let secret = form.get('client_secret');
    const header = request.headers.get('authorization');
    if (header?.toLowerCase().startsWith('basic ')) {
        try {
            const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
            const idx = decoded.indexOf(':');
            if (idx > 0) {
                clientId = decodeURIComponent(decoded.slice(0, idx));
                secret = decodeURIComponent(decoded.slice(idx + 1));
            }
        } catch {
            return null;
        }
    }
    const client = await loadClient(admin, clientId);
    if (!client) return null;
    if (client.token_endpoint_auth_method === 'none') return client;
    if (!secret || !client.client_secret_hash) return null;
    return safeEqualHex(sha256(secret), client.client_secret_hash) ? client : null;
}

export async function createAuthorizationCode(
    admin: SupabaseClient,
    req: AuthorizeRequest,
    who: { user_id: string; business_id: string }
): Promise<string | null> {
    const code = randomToken('aupcode');
    const { error } = await admin.from('McpOAuthCode').insert({
        code_hash: sha256(code),
        client_id: req.client_id,
        business_id: who.business_id,
        user_id: who.user_id,
        redirect_uri: req.redirect_uri,
        code_challenge: req.code_challenge,
        scope: req.scope,
        resource: req.resource,
        expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
    });
    if (error) {
        console.error('[mcp-oauth] create code:', error.message);
        return null;
    }
    return code;
}

export interface TokenPair {
    access_token: string;
    token_type: 'Bearer';
    expires_in: number;
    refresh_token: string;
    scope: string;
}

function newPair() {
    const access = randomToken('aupat');
    const refresh = randomToken('auprt');
    const now = Date.now();
    return {
        tokens: { access_token: access, token_type: 'Bearer' as const, expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: MCP_SCOPE },
        hashes: {
            access_hash: sha256(access),
            access_expires_at: new Date(now + ACCESS_TTL_MS).toISOString(),
            refresh_hash: sha256(refresh),
            refresh_expires_at: new Date(now + REFRESH_TTL_MS).toISOString(),
        },
    };
}

type GrantResult = { ok: true; tokens: TokenPair } | { ok: false; error: 'invalid_grant' | 'server_error'; description: string };

/**
 * authorization_code grant. The code is claimed atomically (used_at set once),
 * so a replayed code fails even if two requests race. A new connection
 * replaces any earlier one this owner made from the same client.
 */
export async function exchangeCode(
    admin: SupabaseClient,
    client: RegisteredClient,
    form: URLSearchParams
): Promise<GrantResult> {
    const code = form.get('code');
    const verifier = form.get('code_verifier');
    if (!code || !verifier) return { ok: false, error: 'invalid_grant', description: 'code and code_verifier are required.' };

    const { data: row } = await admin
        .from('McpOAuthCode')
        .update({ used_at: new Date().toISOString() })
        .eq('code_hash', sha256(code))
        .is('used_at', null)
        .gt('expires_at', new Date().toISOString())
        .select('client_id, business_id, user_id, redirect_uri, code_challenge, scope')
        .maybeSingle();

    if (!row) return { ok: false, error: 'invalid_grant', description: 'The code is invalid, expired or already used.' };
    if (row.client_id !== client.client_id) return { ok: false, error: 'invalid_grant', description: 'The code was issued to another client.' };
    const redirectUri = form.get('redirect_uri');
    if (redirectUri && redirectUri !== row.redirect_uri) return { ok: false, error: 'invalid_grant', description: 'redirect_uri does not match.' };
    if (!verifyPkce(verifier, row.code_challenge)) return { ok: false, error: 'invalid_grant', description: 'PKCE verification failed.' };

    const now = new Date().toISOString();
    await admin
        .from('McpConnection')
        .update({ revoked_at: now })
        .eq('user_id', row.user_id)
        .eq('client_id', client.client_id)
        .is('revoked_at', null);

    const pair = newPair();
    const { error } = await admin.from('McpConnection').insert({
        business_id: row.business_id,
        user_id: row.user_id,
        client_id: client.client_id,
        client_name: client.client_name,
        scope: row.scope,
        ...pair.hashes,
    });
    if (error) {
        console.error('[mcp-oauth] create connection:', error.message);
        return { ok: false, error: 'server_error', description: 'Could not create the connection.' };
    }
    return { ok: true, tokens: pair.tokens };
}

/**
 * refresh_token grant, with rotation. The update is conditional on the old
 * refresh hash, so of two racing refreshes only one wins; the loser gets
 * invalid_grant and ChatGPT asks the owner to reconnect.
 */
export async function refreshTokens(
    admin: SupabaseClient,
    client: RegisteredClient,
    form: URLSearchParams
): Promise<GrantResult> {
    const refresh = form.get('refresh_token');
    if (!refresh) return { ok: false, error: 'invalid_grant', description: 'refresh_token is required.' };
    const pair = newPair();
    const { data } = await admin
        .from('McpConnection')
        .update(pair.hashes)
        .eq('refresh_hash', sha256(refresh))
        .eq('client_id', client.client_id)
        .is('revoked_at', null)
        .gt('refresh_expires_at', new Date().toISOString())
        .select('connection_id')
        .maybeSingle();
    if (!data) return { ok: false, error: 'invalid_grant', description: 'The refresh token is invalid, expired or revoked.' };
    return { ok: true, tokens: pair.tokens };
}

/** RFC 7009: revoke by either token. Always succeeds from the caller's view. */
export async function revokeToken(admin: SupabaseClient, client: RegisteredClient, token: string): Promise<void> {
    const hash = sha256(token);
    const now = new Date().toISOString();
    for (const column of ['access_hash', 'refresh_hash'] as const) {
        await admin
            .from('McpConnection')
            .update({ revoked_at: now })
            .eq(column, hash)
            .eq('client_id', client.client_id)
            .is('revoked_at', null);
    }
}

export interface ActiveConnection {
    connection_id: string;
    business_id: string;
    user_id: string;
    client_name: string;
    last_used_at: string | null;
}

/** The connection a bearer token belongs to, if the token is live. */
export async function connectionForAccessToken(admin: SupabaseClient, token: string): Promise<ActiveConnection | null> {
    if (!token || token.length > 200) return null;
    const { data } = await admin
        .from('McpConnection')
        .select('connection_id, business_id, user_id, client_name, last_used_at, access_expires_at, revoked_at')
        .eq('access_hash', sha256(token))
        .maybeSingle();
    if (!data || data.revoked_at || new Date(data.access_expires_at).getTime() <= Date.now()) return null;
    return data as ActiveConnection;
}

export async function revokeConnection(admin: SupabaseClient, connectionId: string): Promise<void> {
    await admin.from('McpConnection').update({ revoked_at: new Date().toISOString() }).eq('connection_id', connectionId).is('revoked_at', null);
}
