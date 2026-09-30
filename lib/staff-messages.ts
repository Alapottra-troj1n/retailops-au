import type { SupabaseClient } from '@supabase/supabase-js';
import { createNotification } from '@/lib/notifications';
import { selectRecipients, KIND_LABEL, type Audience, type Candidate, type MessageKind } from '@/lib/staff-messages-rules';

export * from '@/lib/staff-messages-rules';

/*
 * Staff messages — reminders, instructions and warnings an owner or manager
 * sends to all staff, to chosen roles, or to chosen people (migration 045).
 *
 * The rules here are pure where they can be (validation, who receives a
 * message) so they are unit-tested without a database. Delivery reuses the
 * notifications table + web push; scheduled messages are sent by the 5-minute
 * shift-reminders cron through dispatchDueMessages().
 */

// ── Database side ───────────────────────────────────────────────────────────

/** Everyone in the business who could receive a message (active, with a login). */
export async function loadCandidates(db: SupabaseClient, businessId: string): Promise<Candidate[]> {
    const { data: emps, error } = await db
        .from('Employee')
        .select('employee_id, user_id, role, status')
        .eq('business_id', businessId)
        .eq('status', 'active')
        .not('user_id', 'is', null);
    if (error) throw error;
    const rows = (emps ?? []) as Array<{ employee_id: string; user_id: string; role: string | null }>;
    if (rows.length === 0) return [];

    const userIds = rows.map(r => r.user_id);
    const [usersRes, customRes] = await Promise.all([
        db.from('User').select('user_id, role').eq('business_id', businessId).in('user_id', userIds),
        db.from('UserCustomRole').select('user_id, role_id').eq('business_id', businessId).in('user_id', userIds),
    ]);
    if (usersRes.error) throw usersRes.error;
    if (customRes.error) throw customRes.error;

    const roleByUser = new Map((usersRes.data ?? []).map((u: { user_id: string; role: string }) => [u.user_id, u.role]));
    const customByUser = new Map<string, string[]>();
    for (const c of (customRes.data ?? []) as Array<{ user_id: string; role_id: string }>) {
        customByUser.set(c.user_id, [...(customByUser.get(c.user_id) ?? []), c.role_id]);
    }

    return rows
        .filter(r => roleByUser.get(r.user_id) !== 'owner')
        .map(r => ({
            employee_id: r.employee_id,
            user_id: r.user_id,
            role: roleByUser.get(r.user_id) || r.role || 'employee',
            custom_role_ids: customByUser.get(r.user_id) ?? [],
        }));
}

export interface StaffMessageRow {
    message_id: string;
    business_id: string;
    sender_user_id: string | null;
    kind: MessageKind;
    title: string;
    body: string;
    audience: Audience;
    requires_ack: boolean;
}

/**
 * Sends a message now: records who it went to, notifies them (in-app + push),
 * and marks it sent. Throws if the recipient rows cannot be written, so the
 * caller can mark the message failed.
 */
export async function deliverMessage(db: SupabaseClient, message: StaffMessageRow): Promise<number> {
    const recipients = selectRecipients(await loadCandidates(db, message.business_id), message.audience, message.sender_user_id);

    for (let i = 0; i < recipients.length; i += 200) {
        const { error } = await db.from('StaffMessageRecipient').upsert(
            recipients.slice(i, i + 200).map(r => ({
                message_id: message.message_id,
                business_id: message.business_id,
                user_id: r.user_id,
                employee_id: r.employee_id,
            })),
            { onConflict: 'message_id,user_id', ignoreDuplicates: true }
        );
        if (error) throw error;
    }

    if (recipients.length > 0) {
        const preview = message.body.length > 300 ? `${message.body.slice(0, 297)}…` : message.body;
        await createNotification({
            business_id: message.business_id,
            user_ids: recipients.map(r => r.user_id),
            actor_id: message.sender_user_id,
            type: 'STAFF_MESSAGE',
            title: `${KIND_LABEL[message.kind]}: ${message.title}`,
            message: message.requires_ack ? `${preview}\n\nPlease open and acknowledge.` : preview,
            entity_id: message.message_id,
            entity_type: `staff_message:${message.kind}`,
            supabaseClient: db,
        });
    }

    const { error: doneError } = await db
        .from('StaffMessage')
        .update({ status: 'sent', sent_at: new Date().toISOString(), recipient_count: recipients.length, updated_at: new Date().toISOString() })
        .eq('message_id', message.message_id)
        .eq('business_id', message.business_id);
    if (doneError) throw doneError;

    return recipients.length;
}

/**
 * Sends every scheduled message whose time has come. Each one is claimed with
 * a guarded update first, so two overlapping cron runs never send it twice.
 */
export async function dispatchDueMessages(db: SupabaseClient, now: Date = new Date()): Promise<{ sent: number; failed: number }> {
    const { data: due, error } = await db
        .from('StaffMessage')
        .select('message_id, business_id, sender_user_id, kind, title, body, audience, requires_ack')
        .eq('status', 'scheduled')
        .lte('send_at', now.toISOString())
        .order('send_at', { ascending: true })
        .limit(50);
    if (error) throw error;

    let sent = 0;
    let failed = 0;
    for (const m of (due ?? []) as StaffMessageRow[]) {
        const { data: claimed } = await db
            .from('StaffMessage')
            .update({ status: 'sending', updated_at: new Date().toISOString() })
            .eq('message_id', m.message_id)
            .eq('status', 'scheduled')
            .select('message_id');
        if (!claimed || claimed.length === 0) continue; // another run took it

        try {
            await deliverMessage(db, m);
            sent++;
        } catch (err) {
            console.error(`[staff-messages] Scheduled message ${m.message_id} failed:`, err);
            await db.from('StaffMessage').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('message_id', m.message_id);
            failed++;
        }
    }
    return { sent, failed };
}

/**
 * Removes announcements from the senders' list. Scheduled ones are cancelled at
 * the same time so a hidden one can never still go out. Returns the ids removed.
 */
export async function hideMessages(db: SupabaseClient, businessId: string, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const now = new Date().toISOString();
    await db.from('StaffMessage').update({ status: 'cancelled', updated_at: now })
        .eq('business_id', businessId).in('message_id', ids).eq('status', 'scheduled').is('hidden_at', null);
    const { data } = await db.from('StaffMessage').update({ hidden_at: now, updated_at: now })
        .eq('business_id', businessId).in('message_id', ids).is('hidden_at', null)
        .select('message_id');
    return (data ?? []).map(r => r.message_id);
}
