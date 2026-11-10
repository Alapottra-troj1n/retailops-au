import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * The one change waiting for the owner's YES, per WhatsApp number
 * (WhatsAppPendingAction, migration 060).
 *
 * Lifecycle: pending → confirmed (claimed by the YES, so two quick YESes run
 * it once) → done | failed. Any other reply cancels it; it dies on its own
 * after PENDING_TTL_MINUTES. Rows are kept as the record of what was asked
 * and what happened.
 */

export const PENDING_TTL_MINUTES = 10;

export interface PendingAction {
    action_id: string;
    business_id: string;
    user_id: string;
    phone: string;
    action: string;
    args: Record<string, any>;
    summary: string;
    status: string;
    expires_at: string;
}

/** "yes", "Yes!", "YES please", "y", "confirm", "ok". */
export function isYes(text: string | null | undefined): boolean {
    return /^\s*(y|yes|yep|yeah|confirm|confirmed|ok|okay|do it|go ahead)\b[\s!.👍]*(please)?[\s!.]*$/iu.test(String(text ?? ''));
}

/** "no", "No.", "cancel", "don't", "nope". */
export function isNo(text: string | null | undefined): boolean {
    return /^\s*(n|no|nope|nah|cancel|don'?t|do not|never ?mind)\b[\s!.]*$/i.test(String(text ?? ''));
}

/** The live pending change for this number, expiring it if its time is up. */
export async function loadPending(admin: SupabaseClient, phone: string): Promise<{ pending: PendingAction | null; expired: PendingAction | null }> {
    const { data } = await admin
        .from('WhatsAppPendingAction')
        .select('action_id, business_id, user_id, phone, action, args, summary, status, expires_at')
        .eq('phone', phone)
        .eq('status', 'pending')
        .maybeSingle();
    if (!data) return { pending: null, expired: null };
    if (new Date(data.expires_at).getTime() <= Date.now()) {
        await settle(admin, data.action_id, 'expired');
        return { pending: null, expired: data as PendingAction };
    }
    return { pending: data as PendingAction, expired: null };
}

/** Replace any waiting change for this number with a new one. */
export async function createPending(
    admin: SupabaseClient,
    row: { business_id: string; user_id: string; phone: string; action: string; args: Record<string, unknown>; summary: string }
): Promise<{ action_id: string } | null> {
    await admin
        .from('WhatsAppPendingAction')
        .update({ status: 'cancelled', decided_at: new Date().toISOString() })
        .eq('phone', row.phone)
        .eq('status', 'pending');

    const { data, error } = await admin
        .from('WhatsAppPendingAction')
        .insert({ ...row, expires_at: new Date(Date.now() + PENDING_TTL_MINUTES * 60_000).toISOString() })
        .select('action_id')
        .single();
    if (error) {
        console.error('[whatsapp] could not store pending action:', error.message);
        return null;
    }
    return data;
}

/** pending → confirmed, once. False when another YES (or a cancel) got there first. */
export async function claimPending(admin: SupabaseClient, actionId: string): Promise<boolean> {
    const { data } = await admin
        .from('WhatsAppPendingAction')
        .update({ status: 'confirmed', decided_at: new Date().toISOString() })
        .eq('action_id', actionId)
        .eq('status', 'pending')
        .select('action_id');
    return Array.isArray(data) && data.length === 1;
}

export async function settle(
    admin: SupabaseClient,
    actionId: string,
    status: 'done' | 'failed' | 'cancelled' | 'expired',
    result?: unknown
): Promise<void> {
    await admin
        .from('WhatsAppPendingAction')
        .update({ status, result: result ?? null, decided_at: new Date().toISOString() })
        .eq('action_id', actionId);
}
