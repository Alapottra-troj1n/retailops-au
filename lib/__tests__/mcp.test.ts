import { describe, it, expect } from 'vitest';
import { createHash } from 'crypto';
import type { AuthUser } from '@/lib/auth';
import {
    authorizationServerMetadata,
    isAllowedRedirectUri,
    protectedResourceMetadata,
    publicOrigin,
    validateAuthorizeRequest,
    validateRegistration,
    verifyPkce,
    withParams,
    wwwAuthenticate,
    type RegisteredClient,
} from '@/lib/mcp/oauth';
import { chatgptAllowed, handleBody, handleMessage, listTools, toolTitle, type McpSession } from '@/lib/mcp/server';
import { normaliseAssistantModules } from '@/lib/whatsapp/access';
import { ACTIONS } from '@/lib/whatsapp/actions';

const owner: AuthUser = {
    user_id: 'u1',
    email: 'o@example.com',
    role: 'owner',
    business_id: 'b1',
    first_name: 'Olive',
    last_name: 'Owner',
    can_order_liquor: false,
};

function session(over: Partial<McpSession> = {}): McpSession {
    const modules = over.modules ?? normaliseAssistantModules({});
    return {
        actor: owner,
        enabled: true,
        modules,
        businessName: 'Test Cafe',
        toolContext: () => ({ admin: {} as any, actor: over.actor ?? owner, timezone: 'Australia/Sydney', today: '2026-11-17', modules }),
        ...over,
    };
}

const client: RegisteredClient = {
    client_id: 'c1',
    client_secret_hash: null,
    client_name: 'ChatGPT',
    redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    token_endpoint_auth_method: 'none',
};

const verifier = 'a'.repeat(43) + 'bcdefghij';
const challenge = createHash('sha256').update(verifier).digest('base64url');

describe('PKCE', () => {
    it('accepts the matching S256 verifier and rejects others', () => {
        expect(verifyPkce(verifier, challenge)).toBe(true);
        expect(verifyPkce(verifier + 'x', challenge)).toBe(false);
        expect(verifyPkce('short', challenge)).toBe(false);
    });
});

describe('redirect URIs', () => {
    it('allows https and localhost http only', () => {
        expect(isAllowedRedirectUri('https://chatgpt.com/connector_platform_oauth_redirect')).toBe(true);
        expect(isAllowedRedirectUri('http://localhost:6274/oauth/callback')).toBe(true);
        expect(isAllowedRedirectUri('http://evil.com/cb')).toBe(false);
        expect(isAllowedRedirectUri('https://x.com/cb#frag')).toBe(false);
        expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false);
        expect(isAllowedRedirectUri(42)).toBe(false);
    });
});

describe('dynamic client registration', () => {
    it('accepts a ChatGPT-style body as a public client', () => {
        const v = validateRegistration({ client_name: 'ChatGPT', redirect_uris: client.redirect_uris, grant_types: ['authorization_code', 'refresh_token'] });
        expect(v).toMatchObject({ ok: true, client_name: 'ChatGPT', auth_method: 'none' });
    });
    it('rejects bad redirect URIs, grants and methods', () => {
        expect(validateRegistration({ redirect_uris: [] }).ok).toBe(false);
        expect(validateRegistration({ redirect_uris: ['http://evil.com'] }).ok).toBe(false);
        expect(validateRegistration({ redirect_uris: client.redirect_uris, grant_types: ['password'] }).ok).toBe(false);
        expect(validateRegistration({ redirect_uris: client.redirect_uris, token_endpoint_auth_method: 'private_key_jwt' }).ok).toBe(false);
    });
});

describe('authorize request', () => {
    const good = {
        response_type: 'code',
        client_id: 'c1',
        redirect_uri: client.redirect_uris[0],
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'xyz',
        scope: 'mcp',
    };
    it('passes a valid request', () => {
        const r = validateAuthorizeRequest(good, client);
        expect(r.ok).toBe(true);
    });
    it('never redirects for an unknown client or unregistered redirect URI', () => {
        expect(validateAuthorizeRequest(good, null)).toMatchObject({ ok: false, redirect: false });
        expect(validateAuthorizeRequest({ ...good, redirect_uri: 'https://evil.com/cb' }, client)).toMatchObject({ ok: false, redirect: false });
    });
    it('redirects other errors back with state', () => {
        expect(validateAuthorizeRequest({ ...good, code_challenge_method: 'plain' }, client)).toMatchObject({ redirect: true, error: 'invalid_request', state: 'xyz' });
        expect(validateAuthorizeRequest({ ...good, code_challenge: undefined }, client)).toMatchObject({ redirect: true, error: 'invalid_request' });
        expect(validateAuthorizeRequest({ ...good, response_type: 'token' }, client)).toMatchObject({ error: 'unsupported_response_type' });
        expect(validateAuthorizeRequest({ ...good, scope: 'mcp admin' }, client)).toMatchObject({ error: 'invalid_scope' });
    });
    it('defaults a missing scope to mcp', () => {
        const r = validateAuthorizeRequest({ ...good, scope: undefined }, client);
        expect(r.ok && r.request.scope).toBe('mcp');
    });
});

describe('metadata', () => {
    it('points the resource at our authorization server', () => {
        const o = 'https://app.example.com';
        expect(protectedResourceMetadata(o)).toMatchObject({ resource: `${o}/api/mcp`, authorization_servers: [o] });
        const as = authorizationServerMetadata(o);
        expect(as.issuer).toBe(o);
        expect(as.code_challenge_methods_supported).toEqual(['S256']);
        expect(as.registration_endpoint).toBe(`${o}/api/oauth/register`);
        expect(wwwAuthenticate(o, 'invalid_token')).toContain(`resource_metadata="${o}/.well-known/oauth-protected-resource/api/mcp"`);
    });
    it('builds the origin from forwarded headers', () => {
        const req = new Request('http://internal:3000/api/mcp', { headers: { 'x-forwarded-host': 'app.example.com', 'x-forwarded-proto': 'https' } });
        expect(publicOrigin(req)).toBe('https://app.example.com');
    });
    it('withParams keeps the existing query', () => {
        expect(withParams('https://x.com/cb?a=1', { code: 'c', state: null })).toBe('https://x.com/cb?a=1&code=c');
    });
});

describe('who may use ChatGPT', () => {
    it('owners only, and only while switched on', () => {
        expect(chatgptAllowed(owner, true).allowed).toBe(true);
        expect(chatgptAllowed(owner, false).allowed).toBe(false);
        expect(chatgptAllowed({ role: 'manager' }, true).allowed).toBe(false);
        expect(chatgptAllowed({ role: 'custom', base_role: 'manager' }, true).allowed).toBe(false);
    });
});

describe('MCP server', () => {
    it('initialize negotiates the protocol and describes the access', async () => {
        const r: any = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, session());
        expect(r.result.protocolVersion).toBe('2025-06-18');
        expect(r.result.capabilities.tools).toBeDefined();
        expect(r.result.instructions).toContain('Test Cafe');
        const unknown: any = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, session());
        expect(unknown.result.protocolVersion).toBe('2025-11-25');
    });

    it('notifications get no reply', async () => {
        expect(await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, session())).toBeNull();
        expect(await handleBody([{ jsonrpc: '2.0', method: 'notifications/initialized' }], session())).toBeNull();
    });

    it('lists read-only tools only, never a change action', async () => {
        const allEdit = normaliseAssistantModules({ roster: 'write', leave: 'write', approvals: 'edit' });
        const tools = listTools(session({ modules: allEdit }));
        const names = tools.map((t) => t.name);
        expect(names).toContain('get_roster');
        expect(names).toContain('get_sales_summary');
        for (const a of ACTIONS) expect(names).not.toContain(a.name);
        expect(tools.every((t) => t.annotations.readOnlyHint && t.inputSchema.type === 'object')).toBe(true);
    });

    it('follows the shared module levels', () => {
        const names = listTools(session({ modules: normaliseAssistantModules({ sales: 'none' }) })).map((t) => t.name);
        expect(names).not.toContain('get_sales_summary');
        expect(names).toContain('get_roster');
    });

    it('lists nothing when switched off or not the owner', () => {
        expect(listTools(session({ enabled: false }))).toEqual([]);
        expect(listTools(session({ actor: { ...owner, role: 'manager' } }))).toEqual([]);
    });

    it('refuses change actions and switched-off areas without touching the database', async () => {
        const call = (name: string, s = session()) =>
            handleMessage({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: {} } }, s) as Promise<any>;
        const change = await call('approve_leave_request');
        expect(change.result.isError).toBe(true);
        expect((await call('decide_leave_request')).result.content[0].text).toMatch(/only look things up/);
        const off = await call('get_sales_summary', session({ modules: normaliseAssistantModules({ sales: 'none' }) }));
        expect(off.result.content[0].text).toMatch(/No access/);
        const disabled = await call('get_roster', session({ enabled: false }));
        expect(disabled.result.content[0].text).toMatch(/turned off/);
    });

    it('reports bad params and unknown methods as JSON-RPC errors', async () => {
        const bad: any = await handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {} }, session());
        expect(bad.error.code).toBe(-32602);
        const missing: any = await handleMessage({ jsonrpc: '2.0', id: 4, method: 'nope' }, session());
        expect(missing.error.code).toBe(-32601);
        const invalid: any = await handleMessage({ id: 5, method: 'ping' }, session());
        expect(invalid.error.code).toBe(-32600);
    });

    it('answers batches and ping', async () => {
        const r = (await handleBody(
            [
                { jsonrpc: '2.0', id: 1, method: 'ping' },
                { jsonrpc: '2.0', method: 'notifications/initialized' },
            ],
            session()
        )) as any[];
        expect(r).toHaveLength(1);
        expect(r[0]).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    });

    it('titles tools for people', () => {
        expect(toolTitle('get_pending_approvals')).toBe('Get pending approvals');
    });
});
