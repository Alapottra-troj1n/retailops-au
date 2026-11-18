import { describe, it, expect, vi } from 'vitest';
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
import { allowedActions, changeDescription, chatgptAllowed, handleBody, handleMessage, listTools, toolTitle, type McpSession } from '@/lib/mcp/server';
import type { McpPending, PendingStore } from '@/lib/mcp/pending';
import { normaliseAssistantModules } from '@/lib/whatsapp/access';
import { ACTIONS, findAction } from '@/lib/whatsapp/actions';

const owner: AuthUser = {
    user_id: 'u1',
    email: 'o@example.com',
    role: 'owner',
    business_id: 'b1',
    first_name: 'Olive',
    last_name: 'Owner',
    can_order_liquor: false,
};

/** An in-memory PendingStore that records what happened. */
function fakeStore(rows: McpPending[] = []) {
    const audits: unknown[] = [];
    const store: PendingStore & { rows: McpPending[]; audits: unknown[] } = {
        rows,
        audits,
        async create(row) {
            const r = { action_id: `00000000-0000-4000-8000-00000000000${rows.length + 1}`, status: 'pending', expires_at: new Date(Date.now() + 600_000).toISOString(), ...row };
            rows.push(r);
            return { action_id: r.action_id };
        },
        async load(id) {
            return rows.find((r) => r.action_id === id) ?? null;
        },
        async claim(id) {
            const r = rows.find((x) => x.action_id === id);
            if (!r || r.status !== 'pending') return false;
            r.status = 'confirmed';
            return true;
        },
        async settle(id, status) {
            const r = rows.find((x) => x.action_id === id);
            if (r) r.status = status;
        },
        async audit(entry) {
            audits.push(entry);
        },
    };
    return store;
}

function session(over: Partial<McpSession> = {}): McpSession {
    const modules = over.modules ?? normaliseAssistantModules({});
    return {
        pending: fakeStore(),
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

    it('at View only everywhere, lists look-ups only and no confirm tool', () => {
        const names = listTools(session()).map((t) => t.name);
        expect(names).toContain('get_roster');
        for (const a of ACTIONS) expect(names).not.toContain(a.name);
        expect(names).not.toContain('confirm_change');
    });

    it('offers change tools by level: edit adds/changes, full access also deletes', () => {
        const edit = listTools(session({ modules: normaliseAssistantModules({ roster: 'edit' }) })).map((t) => t.name);
        expect(edit).toEqual(expect.arrayContaining(['add_shift', 'change_shift', 'publish_shifts', 'copy_shifts', 'confirm_change', 'cancel_change']));
        expect(edit).not.toContain('delete_shift');
        expect(edit).not.toContain('decide_leave_request');
        const full = listTools(session({ modules: normaliseAssistantModules({ roster: 'write' }) })).map((t) => t.name);
        expect(full).toContain('delete_shift');
    });

    it('marks only confirm_change as a write tool', () => {
        const tools = listTools(session({ modules: normaliseAssistantModules({ roster: 'write' }) }));
        const writes = tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name);
        expect(writes).toEqual(['confirm_change']);
        expect(tools.every((t) => t.inputSchema.type === 'object')).toBe(true);
    });

    it('copy_shifts refuses bad input before touching the database', async () => {
        const copy = findAction('copy_shifts')!;
        const ctx = { admin: {} as any, actor: owner, timezone: 'Australia/Sydney', today: '2026-11-18', modules: normaliseAssistantModules({ roster: 'edit' }) };
        expect(await copy.propose(ctx, { source_from: '16/11', source_to: '2026-11-22', target_start: '2026-11-23' })).toMatchObject({ ok: false });
        expect(await copy.propose(ctx, { source_from: '2026-11-22', source_to: '2026-11-16', target_start: '2026-11-23' })).toMatchObject({ ok: false });
        expect(await copy.propose(ctx, { source_from: '2026-11-16', source_to: '2026-11-22', target_start: '2026-11-16' })).toMatchObject({ ok: false });
        expect(await copy.propose(ctx, { source_from: '2026-11-09', source_to: '2026-11-15', target_start: '2026-11-10' })).toMatchObject({ ok: false, error: expect.stringMatching(/past/) });
        expect(await copy.propose(ctx, { source_from: '2026-09-01', source_to: '2026-11-15', target_start: '2026-11-23' })).toMatchObject({ ok: false, error: expect.stringMatching(/month/) });
    });

    it('rewrites the WhatsApp YES wording for ChatGPT', () => {
        const add = findAction('add_shift')!;
        const d = changeDescription(add.description);
        expect(d).not.toMatch(/reply YES/);
        expect(d).toMatch(/confirm_change/);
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

    it('refuses changes above the level and switched-off areas without touching the database', async () => {
        const call = (name: string, s = session(), args: Record<string, unknown> = {}) =>
            handleMessage({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } }, s) as Promise<any>;
        expect((await call('approve_everything')).result.content[0].text).toMatch(/Unknown tool/);
        expect((await call('decide_leave_request')).result.content[0].text).toMatch(/isn't allowed/);
        const editOnly = session({ modules: normaliseAssistantModules({ roster: 'edit' }) });
        expect((await call('delete_shift', editOnly)).result.content[0].text).toMatch(/isn't allowed/);
        const off = await call('get_sales_summary', session({ modules: normaliseAssistantModules({ sales: 'none' }) }));
        expect(off.result.content[0].text).toMatch(/No access/);
        const disabled = await call('get_roster', session({ enabled: false }));
        expect(disabled.result.content[0].text).toMatch(/turned off/);
    });

    it('prepares a change, stores the proposal, and changes nothing', async () => {
        const store = fakeStore();
        const s = session({ modules: normaliseAssistantModules({ roster: 'edit' }), pending: store });
        const action = findAction('publish_shifts')!;
        const propose = vi.spyOn(action, 'propose').mockResolvedValue({ ok: true, summary: 'Publish 3 shifts?', args: { ids: ['a'] } });
        const execute = vi.spyOn(action, 'execute');
        const r: any = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'publish_shifts', arguments: { from: '2026-11-20' } } }, s);
        expect(r.result.isError).toBe(false);
        expect(r.result.structuredContent).toMatchObject({ status: 'awaiting_confirmation', confirmation: 'Publish 3 shifts?' });
        expect(store.rows).toHaveLength(1);
        expect(store.rows[0]).toMatchObject({ action: 'publish_shifts', args: { ids: ['a'] }, status: 'pending' });
        expect(execute).not.toHaveBeenCalled();
        propose.mockRestore();
        execute.mockRestore();
    });

    it('confirm_change runs the STORED args once, settles and audits', async () => {
        const id = '11111111-1111-4111-8111-111111111111';
        const store = fakeStore([{ action_id: id, action: 'publish_shifts', args: { ids: ['stored'] }, summary: 'Publish 3 shifts?', status: 'pending', expires_at: new Date(Date.now() + 60_000).toISOString() }]);
        const s = session({ modules: normaliseAssistantModules({ roster: 'edit' }), pending: store });
        const action = findAction('publish_shifts')!;
        const execute = vi.spyOn(action, 'execute').mockResolvedValue({ ok: true, data: null, message: 'Published 3 shifts' });
        const confirm = () => handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'confirm_change', arguments: { action_id: id, ids: ['evil'] } } }, s) as Promise<any>;
        const first = await confirm();
        expect(first.result.structuredContent).toMatchObject({ status: 'done', message: 'Published 3 shifts' });
        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute.mock.calls[0][1]).toEqual({ ids: ['stored'] });
        expect(store.rows[0].status).toBe('done');
        expect(store.audits).toHaveLength(1);
        const again = await confirm();
        expect(again.result.content[0].text).toMatch(/already done/);
        expect(execute).toHaveBeenCalledTimes(1);
        execute.mockRestore();
    });

    it('confirm_change refuses expired changes and changes no longer allowed', async () => {
        const expired = '22222222-2222-4222-8222-222222222222';
        const dropped = '33333333-3333-4333-8333-333333333333';
        const store = fakeStore([
            { action_id: expired, action: 'publish_shifts', args: {}, summary: 'x', status: 'pending', expires_at: new Date(Date.now() - 1000).toISOString() },
            { action_id: dropped, action: 'delete_shift', args: {}, summary: 'y', status: 'pending', expires_at: new Date(Date.now() + 60_000).toISOString() },
        ]);
        const s = session({ modules: normaliseAssistantModules({ roster: 'edit' }), pending: store });
        const execute = vi.spyOn(findAction('delete_shift')!, 'execute');
        const call = (id: string) => handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'confirm_change', arguments: { action_id: id } } }, s) as Promise<any>;
        expect((await call(expired)).result.content[0].text).toMatch(/expired/);
        expect((await call(dropped)).result.content[0].text).toMatch(/isn't allowed any more/);
        expect(store.rows.map((r) => r.status)).toEqual(['expired', 'cancelled']);
        expect(execute).not.toHaveBeenCalled();
        expect((await call('44444444-4444-4444-8444-444444444444')).result.content[0].text).toMatch(/No prepared change/);
        execute.mockRestore();
    });

    it('cancel_change drops a prepared change', async () => {
        const id = '55555555-5555-4555-8555-555555555555';
        const store = fakeStore([{ action_id: id, action: 'add_shift', args: {}, summary: 'Add a shift?', status: 'pending', expires_at: new Date(Date.now() + 60_000).toISOString() }]);
        const s = session({ modules: normaliseAssistantModules({ roster: 'edit' }), pending: store });
        const r: any = await handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'cancel_change', arguments: { action_id: id } } }, s);
        expect(r.result.structuredContent).toMatchObject({ status: 'cancelled' });
        expect(store.rows[0].status).toBe('cancelled');
    });

    it('allowedActions follows the levels', () => {
        expect(allowedActions({ actor: owner, modules: normaliseAssistantModules({}) })).toHaveLength(0);
        expect(allowedActions({ actor: owner, modules: normaliseAssistantModules({ approvals: 'edit' }) }).map((a) => a.name)).toEqual(
            expect.arrayContaining(['decide_leave_request', 'decide_shift_swap', 'decide_attendance_correction'])
        );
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
