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
import { accessReport, allowedActions, changeDescription, chatgptAllowed, handleBody, handleMessage, listTools, toolTitle, type McpSession } from '@/lib/mcp/server';
import type { McpPending, PendingStore } from '@/lib/mcp/pending';
import { ASSISTANT_MODULES, AREA_MODULE, normaliseAssistantModules } from '@/lib/whatsapp/access';
import { ACTIONS, findAction } from '@/lib/whatsapp/actions';
import { lookupToolsFor } from '@/lib/whatsapp/tools';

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

    /*
     * 2026-12-18: an owner set every area to Full access and ChatGPT still said
     * it was read-only. ChatGPT keeps the tool list and instructions from when
     * the connector was created; both were cut to the levels of that moment
     * (look-ups only, "this connection can only look things up"), and ChatGPT
     * never asked again. The list and instructions no longer depend on levels.
     */
    /** An initialize or tools/call reply, typed for the assertions below. */
    type Reply = { result: { isError?: boolean; content: Array<{ text: string }>; structuredContent?: Record<string, unknown>; instructions?: string } };
    const reply = (r: object | null) => r as unknown as Reply;

    const FULL = normaliseAssistantModules({ roster: 'write', attendance: 'write', leave: 'write', approvals: 'write', tasks: 'write', orders: 'write', sales: 'write' });
    const NONE = normaliseAssistantModules({ roster: 'none', attendance: 'none', leave: 'none', approvals: 'none', tasks: 'none', orders: 'none', sales: 'none' });

    it('lists the same tools at every level, so a list ChatGPT cached never goes stale', () => {
        const names = (modules = normaliseAssistantModules({})) => listTools(session({ modules })).map((t) => t.name);
        const viewOnly = names();
        expect(viewOnly).toEqual(names(FULL));
        expect(viewOnly).toEqual(names(NONE));
        for (const a of ACTIONS) expect(viewOnly).toContain(a.name);
        expect(viewOnly).toEqual(expect.arrayContaining(['get_access_levels', 'get_roster', 'confirm_change', 'cancel_change']));
    });

    it('gives the same instructions at every level, and never calls the connection read-only', async () => {
        const instructions = async (modules: ReturnType<typeof normaliseAssistantModules>) =>
            reply(await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, session({ modules }))).result.instructions;
        const viewOnly = await instructions(normaliseAssistantModules({}));
        expect(viewOnly).toBe(await instructions(FULL));
        expect(viewOnly).not.toMatch(/only look things up|View only|Full access/);
        expect(viewOnly).toMatch(/get_access_levels/);
    });

    it('a ChatGPT that cached the list at View only can make the change once the owner raises the level', async () => {
        const cached = listTools(session()).map((t) => t.name);
        expect(cached).toContain('add_shift');

        const store = fakeStore();
        const action = findAction('add_shift')!;
        const propose = vi.spyOn(action, 'propose').mockResolvedValue({ ok: true, summary: 'Add a shift for Sam?', args: { a: 1 } });
        const call = async (modules: ReturnType<typeof normaliseAssistantModules>) =>
            reply(await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'add_shift', arguments: {} } }, session({ modules, pending: store })));

        const before = await call(normaliseAssistantModules({}));
        expect(before.result.isError).toBe(true);
        expect(before.result.content[0].text).toBe(
            'Roster is set to View only for AI assistants; this change needs Add & edit. The owner can raise it in Settings → ChatGPT. A new level applies to the next request; ChatGPT does not need to reconnect.'
        );
        expect(propose).not.toHaveBeenCalled();

        const after = await call(FULL);
        expect(after.result.structuredContent).toMatchObject({ status: 'awaiting_confirmation', confirmation: 'Add a shift for Sam?' });
        propose.mockRestore();
    });

    it('get_access_levels reports the levels as they are now', async () => {
        const modules = normaliseAssistantModules({ roster: 'write', sales: 'none' });
        const r = reply(await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_access_levels', arguments: {} } }, session({ modules })));
        const report = r.result.structuredContent as ReturnType<typeof accessReport>;
        expect(report.chatgpt_enabled).toBe(true);
        expect(report.areas.find((a) => a.area === 'Roster')).toMatchObject({ level: 'Full access', allows: 'Also delete shifts.' });
        expect(report.areas.find((a) => a.area === 'Sales')).toMatchObject({ level: 'No access' });
        expect(report.areas.find((a) => a.area === 'Leave')).toMatchObject({ level: 'View only' });
        expect(report.changes_allowed_now).toEqual(expect.arrayContaining(['add_shift', 'delete_shift', 'copy_shifts']));
        expect(report.changes_allowed_now).not.toContain('decide_leave_request');
        expect(accessReport({ actor: owner, modules: normaliseAssistantModules({}), enabled: true }).changes_allowed_now).toEqual([]);
    });

    it('the level still decides each call: Add & edit adds and changes but does not delete', async () => {
        const store = fakeStore();
        const s = session({ modules: normaliseAssistantModules({ roster: 'edit' }), pending: store });
        const del = reply(await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'delete_shift', arguments: {} } }, s));
        expect(del.result.content[0].text).toMatch(/^Roster is set to Add & edit for AI assistants; this change needs Full access\./);
        expect(store.rows).toHaveLength(0);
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

    it('follows the shared module levels on each call, naming the area that is off', async () => {
        const s = session({ modules: normaliseAssistantModules({ sales: 'none' }) });
        const r = reply(await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_sales_summary', arguments: {} } }, s));
        expect(r.result.content[0].text).toMatch(/^Sales is set to No access for AI assistants\./);
    });

    it('lists nothing for anyone but the owner, and still lists while switched off', async () => {
        expect(listTools(session({ actor: { ...owner, role: 'manager' } }))).toEqual([]);
        // The list ChatGPT keeps stays complete; each call says it is off.
        expect(listTools(session({ enabled: false })).map((t) => t.name)).toEqual(listTools(session()).map((t) => t.name));
        const r = reply(await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_access_levels', arguments: {} } }, session({ enabled: false })));
        expect(r.result.content[0].text).toMatch(/turned off/);
    });

    it('refuses changes above the level and switched-off areas without touching the database', async () => {
        const call = (name: string, s = session(), args: Record<string, unknown> = {}) =>
            handleMessage({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } }, s) as Promise<any>;
        expect((await call('approve_everything')).result.content[0].text).toMatch(/Unknown tool/);
        expect((await call('decide_leave_request')).result.content[0].text).toMatch(/^Approvals is set to View only for AI assistants; this change needs Add & edit/);
        const editOnly = session({ modules: normaliseAssistantModules({ roster: 'edit' }) });
        expect((await call('delete_shift', editOnly)).result.content[0].text).toMatch(/this change needs Full access/);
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

/* ── Access levels, every module (2026-12-16) ───────────────────────────────
   The owner set Sales to Full access and ChatGPT still said it was read-only:
   there was no tool to ADD takings. These pin what each level actually gives,
   per module, so a level that grants nothing is caught here.
   Since server 2.2.0 the tool LIST is the same at every level and each CALL is
   checked, so toolsAt() is what a call at that level is let through: the same
   two checks callTool() makes (lookupToolsFor for look-ups, allowedActions for
   changes). */
describe('ChatGPT access levels', () => {
    const LEVELS = ['none', 'read', 'edit', 'write'] as const;
    const toolsAt = (mod: string, level: (typeof LEVELS)[number]) => {
        const s = session({ modules: normaliseAssistantModules({ ...Object.fromEntries(ASSISTANT_MODULES.map((m) => [m.key, 'none'])), [mod]: level }) });
        return [...lookupToolsFor(s.actor, s.modules).map((t) => t.name), ...allowedActions(s).map((a) => a.name)];
    };

    it('Sales: None hides it, View looks up, Add & edit adds and decides, Full also deletes', () => {
        const none = toolsAt('sales', 'none');
        expect(none).not.toContain('get_sales_summary');
        expect(none).not.toContain('add_sales_entry');

        const view = toolsAt('sales', 'read');
        expect(view).toEqual(expect.arrayContaining(['get_sales_summary', 'get_sales_entries']));
        expect(view).not.toContain('add_sales_entry');

        const edit = toolsAt('sales', 'edit');
        expect(edit).toEqual(expect.arrayContaining(['add_sales_entry', 'decide_sales_entry', 'correct_sales_entry']));
        expect(edit).not.toContain('delete_sales_entry');

        const full = toolsAt('sales', 'write');
        expect(full).toEqual(expect.arrayContaining(['add_sales_entry', 'decide_sales_entry', 'correct_sales_entry', 'delete_sales_entry']));
    });

    for (const m of ASSISTANT_MODULES) {
        it(`${m.label}: each level adds what it says and never leaks another module`, () => {
            const own = (need: 'write' | 'delete') => ACTIONS.filter((a) => AREA_MODULE[a.area] === m.key && a.need === need).map((a) => a.name);
            const others = ACTIONS.filter((a) => AREA_MODULE[a.area] !== m.key).map((a) => a.name);
            const adds = own('write');
            const deletes = own('delete');

            expect(toolsAt(m.key, 'none').some((n) => adds.includes(n) || deletes.includes(n))).toBe(false);
            expect(toolsAt(m.key, 'read').some((n) => adds.includes(n) || deletes.includes(n))).toBe(false);

            const edit = toolsAt(m.key, 'edit');
            expect(edit).toEqual(expect.arrayContaining(adds));
            for (const d of deletes) expect(edit).not.toContain(d);

            const full = toolsAt(m.key, 'write');
            expect(full).toEqual(expect.arrayContaining([...adds, ...deletes]));

            // Add & edit and Full access must each give something View does not.
            expect(adds.length).toBeGreaterThan(0);
            expect(deletes.length).toBeGreaterThan(0);
            for (const level of LEVELS) for (const o of others) expect(toolsAt(m.key, level)).not.toContain(o);
        });
    }
});

describe('add_sales_entry', () => {
    const add = findAction('add_sales_entry')!;
    /** A fake admin client whose ShiftSale select returns `existing`. */
    const adminWith = (existing: unknown[]) => ({
        from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: existing, error: null }) }) }) }),
    }) as any;
    const ctx = (existing: unknown[] = []) => ({ admin: adminWith(existing), actor: owner, timezone: 'Australia/Sydney', today: '2026-12-16', modules: normaliseAssistantModules({ sales: 'edit' }) });

    it('needs Add & edit, not Full access', () => {
        expect(add.need).toBe('write');
        expect(add.area).toBe('sales');
    });

    it('refuses bad input before asking', async () => {
        expect(await add.propose(ctx(), { trading_date: '16/12/2026', clerks: [{ clerk: 'Clerk 1', cash_sales: 10 }] })).toMatchObject({ ok: false });
        expect(await add.propose(ctx(), { trading_date: '2026-12-17', clerks: [{ clerk: 'Clerk 1', cash_sales: 10 }] })).toMatchObject({ ok: false, error: expect.stringMatching(/not happened/) });
        expect(await add.propose(ctx(), { trading_date: '2026-12-16', clerks: [] })).toMatchObject({ ok: false });
        expect(await add.propose(ctx(), { trading_date: '2026-12-16', clerks: [{ clerk: 'Clerk 1' }] })).toMatchObject({ ok: false, error: expect.stringMatching(/cash/) });
        expect(await add.propose(ctx(), { trading_date: '2026-12-16', clerks: [{ clerk: 'Clerk 1', cash_sales: -5 }] })).toMatchObject({ ok: false });
        expect(await add.propose(ctx(), { trading_date: '2026-12-16', clerks: [{ clerk: '', cash_sales: 5 }] })).toMatchObject({ ok: false });
    });

    it('asks with the figures and total, and keeps dollars as given', async () => {
        const p = await add.propose(ctx(), { trading_date: '2026-12-15', clerks: [{ clerk: 'Clerk 1', cash_sales: '$1,200.50', eftpos_sales: 800 }, { clerk: 'Clerk 2', eftpos_sales: 99.999 }] });
        expect(p).toMatchObject({ ok: true });
        if (!p.ok) return;
        expect(p.summary).toMatch(/Clerk 1: cash \$1200\.50, EFTPOS \$800\.00/);
        expect(p.summary).toMatch(/Clerk 2: cash —, EFTPOS \$100\.00/);
        expect(p.summary).toMatch(/total \$2100\.50/);
        expect((p.args.clerks as any[])[0]).toMatchObject({ clerk: 'Clerk 1', cash_sales: 1200.5, eftpos_sales: 800 });
    });

    it('names takings already on that day and refuses an exact repeat', async () => {
        const existing = [{ operator_label: 'Clerk 1', cash_sales: 100, eftpos_sales: 50 }];
        const repeat = await add.propose(ctx(existing), { trading_date: '2026-12-15', clerks: [{ clerk: 'clerk 1', cash_sales: 100, eftpos_sales: 50 }] });
        expect(repeat).toMatchObject({ ok: false, error: expect.stringMatching(/already recorded/) });
        const more = await add.propose(ctx(existing), { trading_date: '2026-12-15', clerks: [{ clerk: 'Clerk 2', cash_sales: 70 }] });
        expect(more).toMatchObject({ ok: true, summary: expect.stringMatching(/already has 1 entry/) });
    });
});
