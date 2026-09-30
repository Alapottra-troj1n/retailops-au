import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { createNotification } from '@/lib/notifications';
import { remindTargets, remindWaitMinutes, KIND_LABEL } from '@/lib/staff-messages';

/**
 * POST /api/messages/[id]/remind
 * Nudges the people who have not read a sent announcement — or, when it needs
 * acknowledging, who have not acknowledged it — with a fresh in-app + push
 * notification. Read and acknowledgement counts stay on the same announcement.
 * At most once every 15 minutes per announcement.
 * Access: Owner, Manager
 */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await requireRole('owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);
        const { id } = await params;
        const db = createAdminClient();

        const { data: message } = await db
            .from('StaffMessage')
            .select('message_id, kind, title, requires_ack, status, last_reminded_at')
            .eq('message_id', id)
            .eq('business_id', authUser.business_id)
            .is('hidden_at', null)
            .maybeSingle();
        if (!message) return errorResponse('Announcement not found', 404);
        if (message.status !== 'sent') return errorResponse('Only a sent announcement can be reminded about.', 409);

        const wait = remindWaitMinutes(message.last_reminded_at);
        if (wait > 0) return errorResponse(`A reminder just went out. You can remind again in ${wait} minute${wait === 1 ? '' : 's'}.`, 429);

        const { data: receipts, error } = await db
            .from('StaffMessageRecipient')
            .select('user_id, read_at, acknowledged_at')
            .eq('message_id', id)
            .eq('business_id', authUser.business_id);
        if (error) return errorResponse(error.message, 400);

        const targets = remindTargets(receipts ?? [], message.requires_ack);
        if (targets.length === 0) {
            return successResponse({ reminded: 0 }, message.requires_ack ? 'Everyone has already acknowledged it.' : 'Everyone has already read it.');
        }

        // Claim the reminder slot first so two quick clicks cannot both send.
        const now = new Date().toISOString();
        let claim = db.from('StaffMessage').update({ last_reminded_at: now }).eq('message_id', id).eq('business_id', authUser.business_id);
        claim = message.last_reminded_at ? claim.eq('last_reminded_at', message.last_reminded_at) : claim.is('last_reminded_at', null);
        const { data: claimed } = await claim.select('message_id');
        if (!claimed || claimed.length === 0) return errorResponse('A reminder just went out. Try again in a few minutes.', 429);

        await createNotification({
            business_id: authUser.business_id,
            user_ids: targets.map(t => t.user_id),
            actor_id: authUser.user_id,
            type: 'STAFF_MESSAGE',
            title: `Reminder — ${KIND_LABEL[message.kind as keyof typeof KIND_LABEL]}: ${message.title}`,
            message: message.requires_ack
                ? 'You have not acknowledged this announcement yet. Please open it and tap "I understand".'
                : 'You have not read this announcement yet. Please open it.',
            entity_id: id,
            entity_type: `staff_message:${message.kind}`,
            supabaseClient: db,
        });

        await logAudit({ businessId: authUser.business_id, tableName: 'StaffMessage', recordId: id, action: 'UPDATE', changedBy: authUser.user_id, afterValue: { reminded: targets.length }, reason: 'Announcement reminder sent' });
        return successResponse({ reminded: targets.length }, `Reminder sent to ${targets.length} ${targets.length === 1 ? 'person' : 'people'}`);
    } catch (err) {
        console.error('Remind announcement error:', err);
        return errorResponse('Internal server error', 500);
    }
}
