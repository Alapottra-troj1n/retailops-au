import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser, getBusinessTimezone } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createBusinessTimestamp } from '@/lib/timezone-utils';
import { logAudit } from '@/lib/audit';
import { createNotification } from '@/lib/notifications';
import { validateMessageInput, validateSentEdit, scheduleProblem, hideMessages, KIND_LABEL } from '@/lib/staff-messages';
import { samePhotos, validatePhotoPaths } from '@/lib/staff-messages-rules';
import { deleteRemovedPhotos, isMissingPhotoColumn, PHOTO_MIGRATION_MESSAGE, readPhotoPaths, signPhotos } from '@/lib/announcement-photos';

type Params = { params: Promise<{ id: string }> };

const isSender = (role: string) => role === 'owner' || role === 'manager';

const MESSAGE_COLUMNS =
    'message_id, sender_user_id, kind, title, body, audience, requires_ack, send_at, status, sent_at, recipient_count, created_at, edited_at, last_reminded_at, hidden_at';

/**
 * GET /api/messages/[id]
 *   Owner/manager: the announcement with every recipient's read / acknowledged state.
 *   Anyone it was sent to: the announcement and their own receipt (even after the
 *   sender removed it from their list — staff keep what they received).
 */
export async function GET(_request: NextRequest, { params }: Params) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        const { id } = await params;
        const db = createAdminClient();

        const { data: message } = await db
            .from('StaffMessage')
            .select(MESSAGE_COLUMNS)
            .eq('message_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        if (!message) return errorResponse('Announcement not found', 404);

        // Photos (066): read on their own so the rest works before it is run.
        const photos = await signPhotos(await readPhotoPaths(db, authUser.business_id, id));

        const { data: mine } = await db
            .from('StaffMessageRecipient')
            .select('read_at, acknowledged_at')
            .eq('message_id', id)
            .eq('user_id', authUser.user_id)
            .maybeSingle();

        if (!isSender(authUser.role)) {
            if (!mine) return errorResponse('Announcement not found', 404);
            // Staff never see sender-side bookkeeping.
            const forStaff: Record<string, unknown> = { ...message };
            delete forStaff.hidden_at;
            delete forStaff.last_reminded_at;
            return successResponse({ ...forStaff, photos, receipt: mine });
        }

        const { data: receipts, error } = await db
            .from('StaffMessageRecipient')
            .select('user_id, employee_id, read_at, acknowledged_at')
            .eq('message_id', id)
            .eq('business_id', authUser.business_id);
        if (error) return errorResponse(error.message, 400);

        const employeeIds = (receipts ?? []).map(r => r.employee_id).filter(Boolean) as string[];
        const names = new Map<string, { name: string; role_title: string | null }>();
        if (employeeIds.length > 0) {
            const { data: emps } = await db
                .from('Employee')
                .select('employee_id, first_name, last_name, role_title')
                .eq('business_id', authUser.business_id)
                .in('employee_id', employeeIds);
            for (const e of emps ?? []) {
                names.set(e.employee_id, { name: [e.first_name, e.last_name].filter(Boolean).join(' ').trim(), role_title: e.role_title ?? null });
            }
        }

        const recipients = (receipts ?? [])
            .map(r => ({
                employee_id: r.employee_id,
                name: (r.employee_id && names.get(r.employee_id)?.name) || 'Unknown',
                role_title: (r.employee_id && names.get(r.employee_id)?.role_title) || null,
                read_at: r.read_at,
                acknowledged_at: r.acknowledged_at,
            }))
            .sort((a, b) => a.name.localeCompare(b.name));

        return successResponse({ ...message, photos, receipt: mine ?? null, recipients });
    } catch (err) {
        console.error('Get announcement error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PATCH /api/messages/[id]
 * Edit an announcement.
 *   Scheduled: everything can change (type, wording, who, acknowledgement, time).
 *   Sent: type, wording and photos. It is marked "Edited", recipients get a short
 *   "updated" notification, and a required acknowledgement is reset so everyone
 *   confirms the new wording.
 *   photo_paths (066), either way: the full list after the edit. Left out, the
 *   photos stay as they are. Files taken off are deleted from storage.
 * Access: Owner, Manager
 */
export async function PATCH(request: NextRequest, { params }: Params) {
    try {
        const authUser = await getAuthUser();
        if (!authUser || !isSender(authUser.role)) return errorResponse('Unauthorized', 401);
        const { id } = await params;
        const body = await request.json().catch(() => null);
        const db = createAdminClient();

        const { data: current } = await db
            .from('StaffMessage')
            .select(MESSAGE_COLUMNS)
            .eq('message_id', id)
            .eq('business_id', authUser.business_id)
            .is('hidden_at', null)
            .maybeSingle();
        if (!current) return errorResponse('Announcement not found', 404);
        const now = new Date().toISOString();

        const photoInput = validatePhotoPaths((body as Record<string, unknown> | null)?.photo_paths, authUser.business_id);
        if (!photoInput.ok) return errorResponse(photoInput.error, 400);
        const photosBefore = await readPhotoPaths(db, authUser.business_id, id);
        const photosAfter = photoInput.value ?? photosBefore;
        const photosChanged = !samePhotos(photosBefore, photosAfter);
        // Only written when they changed, so edits work before 066 is run.
        const photoUpdate = photosChanged ? { photo_paths: photosAfter } : {};

        if (current.status === 'scheduled') {
            const parsed = validateMessageInput(body);
            if (!parsed.ok) return errorResponse(parsed.error, 400);
            const input = parsed.value;
            if (!input.schedule) return errorResponse('Pick when to send it, or delete it and send a new one now.', 400);

            if (input.audience.type === 'roles' && input.audience.custom_role_ids.length > 0) {
                const { data } = await db.from('CustomRole').select('role_id').eq('business_id', authUser.business_id).in('role_id', input.audience.custom_role_ids);
                if ((data ?? []).length !== input.audience.custom_role_ids.length) return errorResponse('One of the chosen roles was not found.', 400);
            }
            if (input.audience.type === 'people') {
                const { data } = await db.from('Employee').select('employee_id').eq('business_id', authUser.business_id).in('employee_id', input.audience.employee_ids);
                if ((data ?? []).length !== input.audience.employee_ids.length) return errorResponse('One of the chosen people was not found.', 400);
            }
            const tz = await getBusinessTimezone(authUser.business_id);
            const sendAt = createBusinessTimestamp(input.schedule.date, input.schedule.time, tz);
            const problem = scheduleProblem(sendAt);
            if (problem) return errorResponse(problem, 400);

            // Guarded on status: if the cron claimed it meanwhile, it is no longer editable.
            const { data: updated, error } = await db
                .from('StaffMessage')
                .update({
                    kind: input.kind, title: input.title, body: input.body, audience: input.audience,
                    requires_ack: input.requires_ack, send_at: sendAt, updated_at: now,
                    ...photoUpdate,
                })
                .eq('message_id', id)
                .eq('business_id', authUser.business_id)
                .eq('status', 'scheduled')
                .select(MESSAGE_COLUMNS);
            if (error && isMissingPhotoColumn(error)) return errorResponse(PHOTO_MIGRATION_MESSAGE, 409);
            if (error) return errorResponse(error.message, 400);
            if (!updated || updated.length === 0) return errorResponse('It has just been sent, so it can no longer be fully edited. Refresh and try again.', 409);

            if (photosChanged) await deleteRemovedPhotos(photosBefore, photosAfter);
            await logAudit({ businessId: authUser.business_id, tableName: 'StaffMessage', recordId: id, action: 'UPDATE', changedBy: authUser.user_id, beforeValue: { ...current, photo_paths: photosBefore }, afterValue: { ...updated[0], photo_paths: photosAfter }, reason: 'Scheduled announcement edited' });
            return successResponse(updated[0], 'Scheduled announcement updated');
        }

        if (current.status !== 'sent') return errorResponse('Only scheduled or sent announcements can be edited.', 409);

        const parsed = validateSentEdit(body);
        if (!parsed.ok) return errorResponse(parsed.error, 400);
        const edit = parsed.value;
        if (edit.kind === current.kind && edit.title === current.title && edit.body === current.body && !photosChanged) {
            return successResponse(current, 'Nothing changed');
        }

        const { data: updated, error } = await db
            .from('StaffMessage')
            .update({ kind: edit.kind, title: edit.title, body: edit.body, edited_at: now, updated_at: now, ...photoUpdate })
            .eq('message_id', id)
            .eq('business_id', authUser.business_id)
            .select(MESSAGE_COLUMNS)
            .single();
        if (error && isMissingPhotoColumn(error)) return errorResponse(PHOTO_MIGRATION_MESSAGE, 409);
        if (error || !updated) return errorResponse(error?.message || 'Could not save the change.', 400);

        // New wording needs a fresh confirmation.
        if (current.requires_ack) {
            await db.from('StaffMessageRecipient').update({ acknowledged_at: null }).eq('message_id', id).eq('business_id', authUser.business_id);
        }

        const { data: receipts } = await db.from('StaffMessageRecipient').select('user_id').eq('message_id', id).eq('business_id', authUser.business_id);
        const userIds = (receipts ?? []).map(r => r.user_id);
        if (userIds.length > 0) {
            await createNotification({
                business_id: authUser.business_id,
                user_ids: userIds,
                actor_id: authUser.user_id,
                type: 'STAFF_MESSAGE',
                title: `Updated — ${KIND_LABEL[edit.kind]}: ${edit.title}`,
                message: current.requires_ack
                    ? 'This announcement was changed. Please open it and acknowledge the new version.'
                    : 'This announcement was changed. Open it to see what is new.',
                entity_id: id,
                entity_type: `staff_message:${edit.kind}`,
                supabaseClient: db,
            });
        }

        if (photosChanged) await deleteRemovedPhotos(photosBefore, photosAfter);
        await logAudit({ businessId: authUser.business_id, tableName: 'StaffMessage', recordId: id, action: 'UPDATE', changedBy: authUser.user_id, beforeValue: { ...current, photo_paths: photosBefore }, afterValue: { ...updated, photo_paths: photosAfter }, reason: 'Sent announcement edited' });
        return successResponse(updated, current.requires_ack ? 'Updated — everyone has been asked to acknowledge again' : 'Updated — recipients were told it changed');
    } catch (err) {
        console.error('Edit announcement error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/messages/[id]
 *   ?action=cancel — stop a scheduled announcement from going out (it stays in the list).
 *   default        — remove it from the senders' list. Staff keep what they already
 *                    received; a scheduled one is also cancelled so it never sends.
 * Access: Owner, Manager
 */
export async function DELETE(request: NextRequest, { params }: Params) {
    try {
        const authUser = await getAuthUser();
        if (!authUser || !isSender(authUser.role)) return errorResponse('Unauthorized', 401);
        const { id } = await params;
        const cancelOnly = new URL(request.url).searchParams.get('action') === 'cancel';
        const db = createAdminClient();
        const now = new Date().toISOString();

        if (cancelOnly) {
            const { data: cancelled, error } = await db
                .from('StaffMessage')
                .update({ status: 'cancelled', updated_at: now })
                .eq('message_id', id)
                .eq('business_id', authUser.business_id)
                .eq('status', 'scheduled')
                .select('message_id');
            if (error) return errorResponse(error.message, 400);
            if (!cancelled || cancelled.length === 0) return errorResponse('Only a scheduled announcement that has not been sent yet can be cancelled.', 409);
            await logAudit({ businessId: authUser.business_id, tableName: 'StaffMessage', recordId: id, action: 'UPDATE', changedBy: authUser.user_id, afterValue: { status: 'cancelled' }, reason: 'Scheduled announcement cancelled' });
            return successResponse({ message_id: id, status: 'cancelled' }, 'Scheduled announcement cancelled');
        }

        const removed = await hideMessages(db, authUser.business_id, [id]);
        if (removed.length === 0) return errorResponse('Announcement not found', 404);
        await logAudit({ businessId: authUser.business_id, tableName: 'StaffMessage', recordId: id, action: 'DELETE', changedBy: authUser.user_id, reason: 'Announcement removed from the list' });
        return successResponse({ message_id: id }, 'Removed from your list');
    } catch (err) {
        console.error('Delete announcement error:', err);
        return errorResponse('Internal server error', 500);
    }
}
