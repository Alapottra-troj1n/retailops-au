import type { AuthUser } from '@/lib/auth';
import { describeModuleLevels, type AssistantModules } from '@/lib/whatsapp/access';
import { isLookupTool, lookupToolsFor, runTool, type ToolContext } from '@/lib/whatsapp/tools';

/**
 * The MCP server ChatGPT talks to (Model Context Protocol, Streamable HTTP,
 * stateless: every POST carries a bearer token and is answered with JSON).
 *
 * SAME RULES AS THE WHATSAPP ASSISTANT
 *   The tools are lib/whatsapp/tools.ts, offered through canUseArea(): the
 *   owner's own access AND the owner's level per module (Business.whatsapp_modules,
 *   one setting shared by WhatsApp and ChatGPT). Payroll, pay rates, TFN, bank
 *   details and settings have no tool, so no prompt can reach them.
 *
 * PHASE 1: LOOK-UPS ONLY
 *   Only the read tools are listed or runnable, even where a module is set to
 *   Add & edit. Each is annotated readOnlyHint so ChatGPT shows it as safe.
 *
 * OWNERS ONLY
 *   chatgptAllowed() is checked on every request, so a role change or the
 *   owner's switch takes effect on the next call, whatever tokens exist.
 */

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
export const SERVER_INFO = { name: 'au-payroll', title: 'AU Payroll', version: '1.0.0' };

export const OWNER_ONLY_REASON = 'The ChatGPT connector is only available to the business owner.';
export const TURNED_OFF_REASON = 'ChatGPT access is turned off. The owner can turn it on in Settings → ChatGPT.';

export function chatgptAllowed(
    user: Pick<AuthUser, 'role' | 'base_role'>,
    enabled: boolean
): { allowed: true } | { allowed: false; reason: string } {
    if ((user.base_role ?? user.role) !== 'owner') return { allowed: false, reason: OWNER_ONLY_REASON };
    if (!enabled) return { allowed: false, reason: TURNED_OFF_REASON };
    return { allowed: true };
}

export interface McpSession {
    actor: AuthUser;
    enabled: boolean;
    modules: AssistantModules;
    businessName: string;
    /** Builds the tool context lazily: tools/list never touches the database. */
    toolContext: () => ToolContext;
}

type JsonRpcId = string | number | null;
interface JsonRpcRequest {
    jsonrpc: '2.0';
    id?: JsonRpcId;
    method: string;
    params?: Record<string, unknown>;
}

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

const ok = (id: JsonRpcId, result: unknown) => ({ jsonrpc: '2.0' as const, id, result });
const err = (id: JsonRpcId, code: number, message: string) => ({ jsonrpc: '2.0' as const, id, error: { code, message } });

/** "get_pending_approvals" → "Get pending approvals". */
export function toolTitle(name: string): string {
    const words = name.replace(/_/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
}

export function listTools(session: McpSession) {
    if (!chatgptAllowed(session.actor, session.enabled).allowed) return [];
    return lookupToolsFor(session.actor, session.modules).map((t) => ({
        name: t.name,
        title: toolTitle(t.name),
        description: t.description,
        inputSchema: { type: 'object', properties: {}, ...(t.parameters as object) },
        annotations: { title: toolTitle(t.name), readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }));
}

function instructions(session: McpSession): string {
    const ctx = session.toolContext();
    return [
        `You are connected to AU Payroll for ${session.businessName}, as its owner (${session.actor.first_name || 'owner'}).`,
        `Business timezone: ${ctx.timezone}. Today is ${ctx.today}. Dates are YYYY-MM-DD in that timezone.`,
        `Access the owner allows, per area: ${describeModuleLevels(session.modules)}.`,
        'This connection can look things up only; it cannot change anything yet. If asked to make a change, say so and suggest doing it in the app.',
        'Payroll, pay rates, tax file numbers, bank details and settings are never available here.',
    ].join('\n');
}

function toolResult(value: unknown) {
    const isError = !!value && typeof value === 'object' && 'error' in (value as object);
    const text = isError ? String((value as { error: unknown }).error) : JSON.stringify(value, null, 2);
    return {
        content: [{ type: 'text', text }],
        ...(!isError && value && typeof value === 'object' && !Array.isArray(value) ? { structuredContent: value } : {}),
        isError,
    };
}

async function callTool(session: McpSession, params: Record<string, unknown> | undefined) {
    const name = params?.name;
    if (typeof name !== 'string') return { invalid: 'params.name is required.' } as const;
    const rawArgs = params?.arguments ?? {};
    if (typeof rawArgs !== 'object' || Array.isArray(rawArgs) || rawArgs === null) return { invalid: 'params.arguments must be an object.' } as const;
    const args = rawArgs as Record<string, unknown>;

    const gate = chatgptAllowed(session.actor, session.enabled);
    if (!gate.allowed) return toolResult({ error: gate.reason });

    if (!isLookupTool(name)) {
        return toolResult({ error: `${name} is not available. This connection can only look things up for now.` });
    }
    if (!lookupToolsFor(session.actor, session.modules).some((t) => t.name === name)) {
        return toolResult({ error: 'That area is set to No access for AI assistants. The owner can change it in Settings.' });
    }
    // No phone and no turn: runTool refuses every change action, a second lock behind isLookupTool.
    const result = await runTool(session.toolContext(), name, args);
    return toolResult(result);
}

/** Handle one JSON-RPC message. Returns null for notifications (no reply). */
export async function handleMessage(message: unknown, session: McpSession): Promise<object | null> {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return err(null, INVALID_REQUEST, 'Invalid request.');
    const m = message as Partial<JsonRpcRequest> & { result?: unknown; error?: unknown };
    // A response from the client (we never send requests to it): nothing to say.
    if (m.method === undefined && ('result' in m || 'error' in m)) return null;
    if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') return err(m.id ?? null, INVALID_REQUEST, 'Invalid request.');
    const isNotification = m.id === undefined;
    const id = (m.id ?? null) as JsonRpcId;

    if (isNotification) return null;

    switch (m.method) {
        case 'initialize': {
            const asked = m.params?.protocolVersion;
            const protocolVersion = typeof asked === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(asked) ? asked : LATEST_PROTOCOL_VERSION;
            return ok(id, {
                protocolVersion,
                capabilities: { tools: { listChanged: false } },
                serverInfo: SERVER_INFO,
                instructions: instructions(session),
            });
        }
        case 'ping':
            return ok(id, {});
        case 'tools/list':
            return ok(id, { tools: listTools(session) });
        case 'tools/call': {
            const result = await callTool(session, m.params);
            if ('invalid' in result) return err(id, INVALID_PARAMS, result.invalid as string);
            return ok(id, result);
        }
        case 'resources/list':
            return ok(id, { resources: [] });
        case 'resources/templates/list':
            return ok(id, { resourceTemplates: [] });
        case 'prompts/list':
            return ok(id, { prompts: [] });
        default:
            return err(id, METHOD_NOT_FOUND, `Method not found: ${m.method}`);
    }
}

/** Handle a POST body: one message or a batch. Returns null when nothing needs a reply. */
export async function handleBody(body: unknown, session: McpSession): Promise<object | object[] | null> {
    if (Array.isArray(body)) {
        if (body.length === 0) return err(null, INVALID_REQUEST, 'Empty batch.');
        const replies = (await Promise.all(body.map((msg) => handleMessage(msg, session)))).filter((r): r is object => r !== null);
        return replies.length ? replies : null;
    }
    return handleMessage(body, session);
}

export const parseErrorReply = () => err(null, PARSE_ERROR, 'Parse error.');
