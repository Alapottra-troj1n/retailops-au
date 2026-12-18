import type { AuthUser } from '@/lib/auth';
import { toFriendlyError } from '@/lib/friendly-error';
import {
    AREA_MODULE,
    ASSISTANT_MODULES,
    canUseArea,
    normaliseAssistantModules,
    type AssistantArea,
    type AssistantModules,
} from '@/lib/whatsapp/access';
import { ACCESS_LEVEL_LABELS } from '@/lib/permissions/modules';
import { ACTIONS, findAction, type ActionDef } from '@/lib/whatsapp/actions';
import { isLookupTool, lookupToolArea, lookupToolsFor, runTool, type ToolContext } from '@/lib/whatsapp/tools';
import type { PendingStore } from './pending';

/**
 * The MCP server ChatGPT talks to (Model Context Protocol, Streamable HTTP,
 * stateless: every POST carries a bearer token and is answered with JSON).
 *
 * SAME RULES AS THE WHATSAPP ASSISTANT
 *   Look-ups are lib/whatsapp/tools.ts and changes are lib/whatsapp/actions.ts,
 *   offered through canUseArea(): the owner's own access AND the owner's level
 *   per module (Business.whatsapp_modules, one setting shared by WhatsApp and
 *   ChatGPT). Payroll, pay rates, TFN, bank details and settings have no tool,
 *   so no prompt can reach them.
 *
 * CHANGES ARE ALWAYS TWO STEPS (Phase 2, migration 064)
 *   1. The change tool (add_shift, decide_leave_request, ...) only PREPARES:
 *      the action's propose() checks it and writes the sentence to confirm;
 *      it is stored in McpPendingAction. Nothing in the business changes.
 *   2. confirm_change(action_id), called once the owner has said yes, runs
 *      the stored arguments (never new ones from the model) through the
 *      action's execute(): the same rule functions the app's routes use.
 *      The level is re-checked first, and an AuditLog row is written.
 *   confirm_change is annotated as a write (destructive) tool, so ChatGPT asks
 *   the owner to approve it in its own UI too.
 *
 * OWNERS ONLY
 *   chatgptAllowed() is checked on every request, so a role change or the
 *   owner's switch takes effect on the next call, whatever tokens exist.
 *
 * THE TOOL LIST DOES NOT DEPEND ON THE LEVELS (2.2.0)
 *   ChatGPT keeps the tool list and the instructions it was given when the
 *   connector was created or last refreshed, and does not ask again when the
 *   owner changes a level. Both used to be cut to the levels of that moment, so
 *   an owner who raised an area to Full access kept a ChatGPT that listed
 *   look-ups only and had been told "this connection can only look things up"
 *   — and it said so. Now every tool the owner's role could ever use is
 *   listed, the instructions name no levels, and the level is checked on each
 *   call: a refusal says which level the area is on and what it needs.
 *   get_access_levels reports the levels as they are now.
 */

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
export const SERVER_INFO = { name: 'retailops-au', title: 'RetailOps AU', version: '2.2.0' };

export const OWNER_ONLY_REASON = 'The ChatGPT connector is only available to the business owner.';
export const TURNED_OFF_REASON = 'ChatGPT access is turned off. The owner can turn it on in Settings → ChatGPT.';
const APPLIES_AT_ONCE = 'A new level applies to the next request; ChatGPT does not need to reconnect.';

/** The owner's module that governs `area`, with its label. */
function moduleFor(area: AssistantArea) {
    const key = AREA_MODULE[area];
    return ASSISTANT_MODULES.find((m) => m.key === key)!;
}

/** "Roster is set to No access for AI assistants. …" */
export function noAccessReason(area: AssistantArea): string {
    return `${moduleFor(area).label} is set to No access for AI assistants. The owner can change it in Settings → ChatGPT. ${APPLIES_AT_ONCE}`;
}

/** "Roster is set to View only for AI assistants; this change needs Add & edit. …" */
export function notAllowedChangeReason(action: Pick<ActionDef, 'area' | 'need'>, modules: AssistantModules): string {
    const mod = moduleFor(action.area);
    const current = ACCESS_LEVEL_LABELS[modules[mod.key] ?? 'none'];
    const needed = ACCESS_LEVEL_LABELS[action.need === 'delete' ? 'write' : 'edit'];
    return `${mod.label} is set to ${current} for AI assistants; this change needs ${needed}. The owner can raise it in Settings → ChatGPT. ${APPLIES_AT_ONCE}`;
}

export const CONFIRM_TOOL = 'confirm_change';
export const CANCEL_TOOL = 'cancel_change';
export const ACCESS_TOOL = 'get_access_levels';

/** Every module at its ceiling: what the tool LIST is built from, never what a call is allowed. */
const EVERY_LEVEL: AssistantModules = normaliseAssistantModules(
    Object.fromEntries(ASSISTANT_MODULES.map((m) => [m.key, m.ceiling]))
);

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
    /** Prepared changes for this connection. */
    pending: PendingStore;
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

/** The change actions this owner may prepare, by their levels. */
export function allowedActions(session: Pick<McpSession, 'actor' | 'modules'>): ActionDef[] {
    return ACTIONS.filter((a) => canUseArea(session.actor, a.area, session.modules, a.need));
}

const PREPARE_NOTE =
    ' This only PREPARES the change and returns the exact sentence to confirm, plus an action_id. Nothing changes until you show the owner that sentence, they say yes, and you call confirm_change with the action_id.';

/** The WhatsApp wording ("reply YES") swapped for this two-step flow. */
export function changeDescription(description: string): string {
    return description.replace(/\s*Proposes the change;[^.]*\.\s*$/, '') + PREPARE_NOTE;
}

const ACTION_ID_SCHEMA = {
    type: 'object',
    properties: { action_id: { type: 'string', description: 'The action_id a change tool returned.' } },
    required: ['action_id'],
};

/** The live levels, for get_access_levels: what ChatGPT may do in each area right now. */
export function accessReport(session: Pick<McpSession, 'actor' | 'modules' | 'enabled'>) {
    return {
        chatgpt_enabled: session.enabled,
        areas: ASSISTANT_MODULES.map((m) => {
            const level = session.modules[m.key];
            const levels = m.levels as Partial<Record<string, string>>;
            return {
                area: m.label,
                level: ACCESS_LEVEL_LABELS[level],
                allows: level === 'none' ? 'Nothing: ChatGPT will not touch this area.' : levels[level] ?? '',
            };
        }),
        changes_allowed_now: allowedActions(session).map((a) => a.name),
        note: `These are the levels as of this moment. ${APPLIES_AT_ONCE}`,
    };
}

/**
 * Every tool this owner's role could ever use, whatever the levels are now.
 * Built against EVERY_LEVEL on purpose — see "THE TOOL LIST DOES NOT DEPEND ON
 * THE LEVELS" above. callTool() applies the real levels to each call.
 *
 * Listed even while ChatGPT is switched off: a call then says it is off, and
 * the list ChatGPT keeps is still complete once the owner turns it on.
 */
export function listTools(session: McpSession) {
    if (!chatgptAllowed(session.actor, true).allowed) return [];
    const access = {
        name: ACCESS_TOOL,
        title: 'Get access levels',
        description:
            "What the owner currently lets you look up and change, per area (Roster, Leave, Sales, ...), and which change tools are allowed right now. The owner can change these at any time, so call this whenever you are unsure what you may do, instead of relying on an earlier answer.",
        inputSchema: { type: 'object', properties: {} },
        annotations: { title: 'Get access levels', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    };
    const lookups = lookupToolsFor(session.actor, EVERY_LEVEL).map((t) => ({
        name: t.name,
        title: toolTitle(t.name),
        description: t.description,
        inputSchema: { type: 'object', properties: {}, ...(t.parameters as object) },
        annotations: { title: toolTitle(t.name), readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }));
    const actions = allowedActions({ actor: session.actor, modules: EVERY_LEVEL });
    if (!actions.length) return [access, ...lookups];

    // Preparing reads only and changes nothing in the business, so it is
    // read-only; the write is confirm_change, which ChatGPT asks the owner to approve.
    const prepares = actions.map((a) => ({
        name: a.name,
        title: `${toolTitle(a.name)} (prepare)`,
        description: changeDescription(a.description),
        inputSchema: { type: 'object', properties: {}, ...(a.parameters as object) },
        annotations: { title: `${toolTitle(a.name)} (prepare)`, readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }));
    const confirm = {
        name: CONFIRM_TOOL,
        title: 'Confirm change',
        description:
            'Carry out a change prepared by a change tool. ONLY call this after showing the owner the exact confirmation sentence and the owner has clearly said yes in this chat. Prepared changes expire after 10 minutes.',
        inputSchema: ACTION_ID_SCHEMA,
        annotations: { title: 'Confirm change', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    };
    const cancel = {
        name: CANCEL_TOOL,
        title: 'Cancel change',
        description: 'Drop a prepared change the owner does not want. Nothing changes.',
        inputSchema: ACTION_ID_SCHEMA,
        annotations: { title: 'Cancel change', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    };
    return [access, ...lookups, ...prepares, confirm, cancel];
}

/**
 * ChatGPT keeps these for the life of the connector, so they must stay true
 * when the owner changes a level: they describe how access works, never what
 * the levels are.
 */
function instructions(session: McpSession): string {
    const ctx = session.toolContext();
    return [
        `You are connected to RetailOps AU for ${session.businessName}, as its owner (${session.actor.first_name || 'owner'}).`,
        `Business timezone: ${ctx.timezone}. Today is ${ctx.today}. Dates are YYYY-MM-DD in that timezone.`,
        `The owner chooses, per area, what you may look up and change, and can change it at any time; a new level applies at once. Never tell the owner you are read-only or cannot make a change because of something said earlier: call ${ACCESS_TOOL} for the levels as they are now, or call the tool. If it is not allowed, the reply says which level the area is on and what it needs.`,
        'Changes are two steps. A change tool only prepares the change and returns a confirmation sentence and action_id. Show the owner that exact sentence and ask them to confirm. Call confirm_change only after they clearly say yes; if they say no, call cancel_change. Never confirm on your own initiative, and prepare one change at a time.',
        'Use the look-up tools to find ids (find_staff, get_roster, get_pending_approvals, ...) before preparing a change; never guess an id.',
        'To copy a week (or any range) of shifts, use copy_shifts: one prepared change and one confirmation cover the whole copy. Do not add the shifts one by one.',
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

async function prepareChange(session: McpSession, action: ActionDef, args: Record<string, unknown>) {
    if (!canUseArea(session.actor, action.area, session.modules, action.need)) {
        return { error: notAllowedChangeReason(action, session.modules) };
    }
    try {
        const proposal = await action.propose(session.toolContext(), args);
        if (!proposal.ok) return { error: proposal.error };
        const stored = await session.pending.create({ action: action.name, args: proposal.args, summary: proposal.summary });
        if (!stored) return { error: 'Could not prepare that change. Please try again.' };
        return {
            status: 'awaiting_confirmation',
            action_id: stored.action_id,
            confirmation: proposal.summary,
            note: 'Nothing has changed yet. Show the owner the confirmation sentence; call confirm_change with this action_id only after they say yes.',
        };
    } catch (e) {
        console.error(`[mcp] propose ${action.name}:`, e instanceof Error ? e.message : e);
        return { error: 'Could not prepare that change. Please try again.' };
    }
}

async function confirmChange(session: McpSession, actionId: string) {
    const pending = await session.pending.load(actionId);
    if (!pending) return { error: 'No prepared change with that action_id. Prepare the change again.' };
    if (pending.status !== 'pending') return { error: `That change was already ${pending.status}. Nothing more was done.` };
    if (new Date(pending.expires_at).getTime() <= Date.now()) {
        await session.pending.settle(actionId, 'expired');
        return { error: 'That prepared change expired (10 minutes). Prepare it again.' };
    }
    const action = findAction(pending.action);
    if (!action || !canUseArea(session.actor, action.area, session.modules, action.need)) {
        await session.pending.settle(actionId, 'cancelled', { reason: 'no longer allowed' });
        return { error: "That change isn't allowed any more (the owner's settings changed), so nothing was changed." };
    }
    if (!(await session.pending.claim(actionId))) return { error: 'That change has already been handled.' };

    let outcome: { ok: boolean; message?: string; error?: string; status?: number };
    try {
        const result = await action.execute(session.toolContext(), pending.args);
        outcome = result.ok ? { ok: true, message: result.message } : { ok: false, error: result.error, status: result.status };
    } catch (e) {
        console.error(`[mcp] execute ${pending.action}:`, e instanceof Error ? e.message : e);
        outcome = { ok: false, error: 'Something went wrong', status: 500 };
    }
    await session.pending.settle(actionId, outcome.ok ? 'done' : 'failed', outcome);
    await session.pending.audit({ action_id: actionId, action: pending.action, args: pending.args, summary: pending.summary, outcome });

    if (outcome.ok) return { status: 'done', change: pending.summary, message: outcome.message ?? 'Done' };
    return { error: `Not done: ${toFriendlyError(outcome.error ?? 'Something went wrong', outcome.status ?? 400).message}` };
}

async function cancelChange(session: McpSession, actionId: string) {
    const pending = await session.pending.load(actionId);
    if (!pending) return { error: 'No prepared change with that action_id.' };
    if (pending.status !== 'pending') return { status: pending.status, note: 'Nothing to cancel.' };
    await session.pending.settle(actionId, 'cancelled');
    return { status: 'cancelled', change: pending.summary, note: 'Nothing was changed.' };
}

async function callTool(session: McpSession, params: Record<string, unknown> | undefined) {
    const name = params?.name;
    if (typeof name !== 'string') return { invalid: 'params.name is required.' } as const;
    const rawArgs = params?.arguments ?? {};
    if (typeof rawArgs !== 'object' || Array.isArray(rawArgs) || rawArgs === null) return { invalid: 'params.arguments must be an object.' } as const;
    const args = rawArgs as Record<string, unknown>;

    const gate = chatgptAllowed(session.actor, session.enabled);
    if (!gate.allowed) return toolResult({ error: gate.reason });

    if (name === ACCESS_TOOL) return toolResult(accessReport(session));

    if (name === CONFIRM_TOOL || name === CANCEL_TOOL) {
        const actionId = typeof args.action_id === 'string' ? args.action_id.trim() : '';
        if (!actionId) return toolResult({ error: 'action_id is required.' });
        return toolResult(name === CONFIRM_TOOL ? await confirmChange(session, actionId) : await cancelChange(session, actionId));
    }

    const action = findAction(name);
    if (action) return toolResult(await prepareChange(session, action, args));

    if (!isLookupTool(name)) return toolResult({ error: `Unknown tool ${name}.` });
    if (!lookupToolsFor(session.actor, session.modules).some((t) => t.name === name)) {
        return toolResult({ error: noAccessReason(lookupToolArea(name)!) });
    }
    return toolResult(await runTool(session.toolContext(), name, args));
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
