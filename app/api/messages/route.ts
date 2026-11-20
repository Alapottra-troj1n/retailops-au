import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole, getBusinessTimezone } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createBusinessTimestamp } from '@/lib/timezone-utils';
import { logAudit } from '@/lib/audit';
import { validateMessageInput, scheduleProblem, deliverMessage, type StaffMessageRow } from '@/lib/staff-messages';
import { validatePhotoPaths } from '@/lib/staff-messages-rules';
import { isMissingPhotoColumn, PHOTO_MIGRATION_MESSAGE } from '@/lib/announcement-photos';

/**
 * GET /api/messages
 * The messages this business has sent or scheduled, newest first, each with
 * how many people received, read and acknowledged it.
 * Access: Owner, Manager
 */
export async function GET() {
    try {
        const authUser = await requireRole('owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const db = createAdminClient();
        const { data: messages, error } = await db
            .from('StaffMessage')
            .select('message_id, sender_user_id, kind, title, body, audience, requires_ack, send_at, status, sent_at, recipient_count, created_at, edited_at, last_reminded_at')
            .eq('business_id', authUser.business_id)
            .is('hidden_at', null)
            .order('created_at', { ascending: false })
            .limit(200);
        if (error) return errorResponse(error.message, 400);

        const ids = (messages ?? []).map(m => m.message_id);
        const counts = new Map<string, { read: number; acknowledged: number }>();
        for (let i = 0; i < ids.length; i += 100) {
            const { data: receipts, error: rError } = await db
                .from('StaffMessageRecipient')
                .select('message_id, read_at, acknowledged_at')
                .eq('business_id', authUser.business_id)
                .in('message_id', ids.slice(i, i + 100));
            if (rError) return errorResponse(rError.message, 400);
            for (const r of receipts ?? []) {
                const c = counts.get(r.message_id) ?? { read: 0, acknowledged: 0 };
                if (r.read_at) c.read++;
                if (r.acknowledged_at) c.acknowledged++;
                counts.set(r.message_id, c);
            }
        }

        // Sender names, for "sent by".
        const senderIds = Array.from(new Set((messages ?? []).map(m => m.sender_user_id).filter(Boolean))) as string[];
        const senderName = new Map<string, string>();
        if (senderIds.length > 0) {
            const [emps, users] = await Promise.all([
                db.from('Employee').select('user_id, first_name, last_name').eq('business_id', authUser.business_id).in('user_id', senderIds),
                db.from('User').select('user_id, first_name, last_name').eq('business_id', authUser.business_id).in('user_id', senderIds),
            ]);
            for (const p of [...(users.data ?? []), ...(emps.data ?? [])]) {
                senderName.set(p.user_id, [p.first_name, p.last_name].filter(Boolean).join(' ').trim());
            }
        }

        return successResponse((messages ?? []).map(m => ({
            ...m,
            read_count: counts.get(m.message_id)?.read ?? 0,
            acknowledged_count: counts.get(m.message_id)?.acknowledged ?? 0,
            sender_name: (m.sender_user_id && senderName.get(m.sender_user_id)) || null,
        })));
    } catch (err) {
        console.error('List staff messages error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/messages
 * Send a reminder, instruction or warning now, or schedule it.
 *
 * Body: { kind, title, body, audience, requires_ack?, schedule?: { date, time }, photo_paths?: string[] }
 *   photo_paths: up to 4 photos already uploaded via POST /api/messages/photos (066).
 *   audience: { type: 'all' } | { type: 'roles', roles: [...], custom_role_ids: [...] }
 *           | { type: 'people', employee_ids: [...] }
 *   schedule is on the business's own clock.
 * Access: Owner, Manager
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireRole('owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const raw = await request.json().catch(() => null);
        const parsed = validateMessageInput(raw);
        if (!parsed.ok) return errorResponse(parsed.error, 400);
        const input = parsed.value;
        const photos = validatePhotoPaths((raw as Record<string, unknown> | null)?.photo_paths, authUser.business_id);
        if (!photos.ok) return errorResponse(photos.error, 400);
        const photoPaths = photos.value ?? [];

        const db = createAdminClient();

        // Everything the audience names must belong to this business.
        if (input.audience.type === 'roles' && input.audience.custom_role_ids.length > 0) {
            const { data } = await db.from('CustomRole').select('role_id')
                .eq('business_id', authUser.business_id).in('role_id', input.audience.custom_role_ids);
            if ((data ?? []).length !== input.audience.custom_role_ids.length) return errorResponse('One of the chosen roles was not found.', 400);
        }
        if (input.audience.type === 'people') {
            const { data } = await db.from('Employee').select('employee_id')
                .eq('business_id', authUser.business_id).in('employee_id', input.audience.employee_ids);
            if ((data ?? []).length !== input.audience.employee_ids.length) return errorResponse('One of the chosen people was not found.', 400);
        }

        let sendAt: string | null = null;
        if (input.schedule) {
            const tz = await getBusinessTimezone(authUser.business_id);
            sendAt = createBusinessTimestamp(input.schedule.date, input.schedule.time, tz);
            const problem = scheduleProblem(sendAt);
            if (problem) return errorResponse(problem, 400);
        }

        const { data: created, error } = await db
            .from('StaffMessage')
            .insert({
                business_id: authUser.business_id,
                sender_user_id: authUser.user_id,
                kind: input.kind,
                title: input.title,
                body: input.body,
                audience: input.audience,
                requires_ack: input.requires_ack,
                send_at: sendAt,
                status: sendAt ? 'scheduled' : 'sending',
                // Only written when there are photos, so a message without any
                // still sends before migration 066 is run.
                ...(photoPaths.length > 0 ? { photo_paths: photoPaths } : {}),
            })
            .select('message_id, business_id, sender_user_id, kind, title, body, audience, requires_ack')
            .single();
        if (error && isMissingPhotoColumn(error)) return errorResponse(PHOTO_MIGRATION_MESSAGE, 409);
        if (error || !created) return errorResponse(error?.message || 'Could not save the message.', 400);

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'StaffMessage',
            recordId: created.message_id,
            action: 'INSERT',
            changedBy: authUser.user_id,
            afterValue: created,
            reason: sendAt ? 'Staff message scheduled' : 'Staff message sent',
        });

        if (sendAt) {
            return successResponse({ ...created, status: 'scheduled', send_at: sendAt }, 'Announcement scheduled', 201);
        }

        try {
            const count = await deliverMessage(db, created as StaffMessageRow);
            return successResponse(
                { ...created, status: 'sent', recipient_count: count },
                count === 0 ? 'Saved, but nobody matched who you chose.' : `Announcement sent to ${count} ${count === 1 ? 'person' : 'people'}`,
                201
            );
        } catch (sendErr) {
            console.error('Deliver staff message error:', sendErr);
            await db.from('StaffMessage').update({ status: 'failed' }).eq('message_id', created.message_id);
            return errorResponse('The announcement was saved but could not be sent. Please try again.', 500);
        }
    } catch (err) {
        console.error('Create staff message error:', err);
        return errorResponse('Internal server error', 500);
    }
}
