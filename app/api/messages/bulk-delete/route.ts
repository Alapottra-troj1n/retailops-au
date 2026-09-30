import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { hideMessages } from '@/lib/staff-messages';

/**
 * POST /api/messages/bulk-delete
 * Removes several announcements from the senders' list at once. Staff keep what
 * they already received; scheduled ones are cancelled so they never go out.
 *
 * Body: { ids: string[] } (max 200)
 * Access: Owner, Manager
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireRole('owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { ids } = await request.json().catch(() => ({ ids: null }));
        const clean = Array.isArray(ids) ? Array.from(new Set(ids.filter((x: unknown): x is string => typeof x === 'string' && x.length > 0))) : [];
        if (clean.length === 0) return errorResponse('Choose at least one announcement.', 400);
        if (clean.length > 200) return errorResponse('Delete at most 200 at a time.', 400);

        const removed = await hideMessages(createAdminClient(), authUser.business_id, clean);
        for (const id of removed) {
            await logAudit({ businessId: authUser.business_id, tableName: 'StaffMessage', recordId: id, action: 'DELETE', changedBy: authUser.user_id, reason: 'Announcement removed from the list (bulk)' });
        }
        return successResponse({ removed: removed.length }, `Removed ${removed.length} ${removed.length === 1 ? 'announcement' : 'announcements'} from your list`);
    } catch (err) {
        console.error('Bulk delete announcements error:', err);
        return errorResponse('Internal server error', 500);
    }
}
