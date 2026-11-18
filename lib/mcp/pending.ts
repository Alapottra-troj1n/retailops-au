import type { SupabaseClient } from '@supabase/supabase-js';
import { logAudit } from '@/lib/audit';

/**
 * Changes ChatGPT has prepared and is waiting for the owner to confirm
 * (McpPendingAction, migration 064).
 *
 * Lifecycle: pending → confirmed (claimed once, so a double confirm runs it
 * once) → done | failed; or cancelled / expired after PENDING_TTL_MINUTES.
 * Every row is scoped to one ChatGPT connection: a change prepared in one
 * connection can never be confirmed from another.
 *
 * The store is an interface so lib/mcp/server.ts can be tested without a
 * database; createPendingStore() is the real one.
 */

export const PENDING_TTL_MINUTES = 10;

export interface McpPending {
    action_id: string;
    action: string;
    args: Record<string, unknown>;
    summary: string;
    status: string;
    expires_at: string;
}

export interface PendingStore {
    create(row: { action: string; args: Record<string, unknown>; summary: string }): Promise<{ action_id: string } | null>;
    /** The connection's row with this id, whatever its status. */
    load(actionId: string): Promise<McpPending | null>;
    /** pending → confirmed, once. False if already handled or expired. */
    claim(actionId: string): Promise<boolean>;
    settle(actionId: string, status: 'done' | 'failed' | 'cancelled' | 'expired', result?: unknown): Promise<void>;
    audit(entry: { action_id: string; action: string; args: Record<string, unknown>; summary: string; outcome: unknown }): Promise<void>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createPendingStore(
    admin: SupabaseClient,
    who: { business_id: string; user_id: string; connection_id: string }
): PendingStore {
    const table = () => admin.from('McpPendingAction');
    return {
        async create(row) {
            const { data, error } = await table()
                .insert({
                    ...row,
                    business_id: who.business_id,
                    user_id: who.user_id,
                    connection_id: who.connection_id,
                    expires_at: new Date(Date.now() + PENDING_TTL_MINUTES * 60_000).toISOString(),
                })
                .select('action_id')
                .single();
            if (error) {
                console.error('[mcp] could not store pending action:', error.message);
                return null;
            }
            return data;
        },
        async load(actionId) {
            if (!UUID_RE.test(actionId)) return null;
            const { data } = await table()
                .select('action_id, action, args, summary, status, expires_at')
                .eq('action_id', actionId)
                .eq('connection_id', who.connection_id)
                .eq('business_id', who.business_id)
                .maybeSingle();
            return (data as McpPending | null) ?? null;
        },
        async claim(actionId) {
            const { data } = await table()
                .update({ status: 'confirmed', decided_at: new Date().toISOString() })
                .eq('action_id', actionId)
                .eq('connection_id', who.connection_id)
                .eq('status', 'pending')
                .gt('expires_at', new Date().toISOString())
                .select('action_id');
            return Array.isArray(data) && data.length === 1;
        },
        async settle(actionId, status, result) {
            await table()
                .update({ status, result: result ?? null, decided_at: new Date().toISOString() })
                .eq('action_id', actionId)
                .eq('connection_id', who.connection_id);
        },
        async audit(entry) {
            await logAudit({
                businessId: who.business_id,
                tableName: 'McpPendingAction',
                recordId: entry.action_id,
                action: 'UPDATE',
                changedBy: who.user_id,
                afterValue: { action: entry.action, args: entry.args, outcome: entry.outcome },
                reason: `ChatGPT: ${entry.summary}`,
            });
        },
    };
}
