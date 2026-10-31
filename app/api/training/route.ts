import { createAdminClient } from '@/lib/supabase/admin';
import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { businessToday } from '@/lib/business-time';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import {
    ensureCategories,
    loadAssignments,
    loadCustomRoles,
    loadItems,
    loadPacks,
    loadStaff,
} from '@/lib/training-engine';

/**
 * GET /api/training
 *
 * Everything the Training hub's management screens need in one read: the
 * library, categories, packs, staff, custom roles and every assignment. A
 * venue has tens of staff and items, so the matrix is built in the browser.
 * Access: Owner, Manager, Supervisor (view and assign), or "Training" on a
 * custom role.
 *
 * `can_manage` tells the page whether to show the library editing controls —
 * a supervisor assigns and signs off but does not build the library (PDF §4).
 */
export async function GET() {
    try {
        const authUser = await requirePermission('training', 'read', 'owner', 'manager', 'supervisor');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const db = createAdminClient();
        const bid = authUser.business_id;

        const [categories, items, packs, staff, customRoles, assignments, timezone] = await Promise.all([
            ensureCategories(db, bid),
            loadItems(db, bid),
            loadPacks(db, bid),
            loadStaff(db, bid),
            loadCustomRoles(db, bid),
            loadAssignments(db, bid),
            getBusinessTimezone(bid),
        ]);

        const canManage = await requirePermission('training', 'write', 'owner', 'manager');

        return successResponse({
            today: businessToday(timezone),
            can_manage: !!canManage,
            can_delete: authUser.role === 'owner' || authUser.role === 'manager' || authUser.permissions?.training === 'write',
            categories,
            items,
            packs,
            staff: staff.map(({ employee_id, name, role, role_label, custom_role_ids }) => ({ employee_id, name, role, role_label, custom_role_ids })),
            custom_roles: customRoles,
            assignments,
        });
    } catch (err) {
        console.error('[training GET]', err);
        return errorResponse('Could not load training.', 500);
    }
}
