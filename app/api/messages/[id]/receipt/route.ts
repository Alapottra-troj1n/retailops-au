import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * PATCH /api/messages/[id]/receipt
 * The person a message was sent to marks it read, or acknowledges it.
 *
 * Body: { action: 'read' | 'acknowledge' }
 *   Acknowledging also marks it read. Both keep the FIRST time they happened.
 * Access: the recipient only.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);
        const { id } = await params;
        const { action } = await request.json().catch(() => ({ action: null }));
        if (action !== 'read' && action !== 'acknowledge') return errorResponse('action must be read or acknowledge', 400);

        const db = createAdminClient();
        const { data: receipt } = await db
            .from('StaffMessageRecipient')
            .select('read_at, acknowledged_at, StaffMessage!inner(requires_ack, business_id)')
            .eq('message_id', id)
            .eq('user_id', authUser.user_id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        if (!receipt) return errorResponse('Message not found', 404);

        const now = new Date().toISOString();
        const updates: Record<string, string> = {};
        if (!receipt.read_at) updates.read_at = now;
        if (action === 'acknowledge') {
            const requiresAck = (receipt as unknown as { StaffMessage: { requires_ack: boolean } }).StaffMessage?.requires_ack;
            if (!requiresAck) return errorResponse('This message does not need acknowledging.', 400);
            if (!receipt.acknowledged_at) updates.acknowledged_at = now;
        }

        if (Object.keys(updates).length > 0) {
            const { error } = await db
                .from('StaffMessageRecipient')
                .update(updates)
                .eq('message_id', id)
                .eq('user_id', authUser.user_id)
                .eq('business_id', authUser.business_id);
            if (error) return errorResponse(error.message, 400);
        }

        return successResponse({
            read_at: updates.read_at ?? receipt.read_at,
            acknowledged_at: updates.acknowledged_at ?? receipt.acknowledged_at,
        }, action === 'acknowledge' ? 'Acknowledged' : 'Marked read');
    } catch (err) {
        console.error('Staff message receipt error:', err);
        return errorResponse('Internal server error', 500);
    }
}
