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
    publicQuiz,
    syncAutoAssignments,
    type TrainingItem,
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
        const timezone = await getBusinessTimezone(bid);
        const today = businessToday(timezone);

        // Anyone newly in an auto-assign pack's roles gets it before the page
        // shows who has what. A no-op when there are no auto-assign packs.
        await syncAutoAssignments(db, bid, today);

        const [categories, items, packs, staff, customRoles, assignments] = await Promise.all([
            ensureCategories(db, bid),
            loadItems(db, bid),
            loadPacks(db, bid),
            loadStaff(db, bid),
            loadCustomRoles(db, bid),
            loadAssignments(db, bid),
        ]);

        // Each flag asks the same question the matching write route asks, so a
        // button is shown exactly when pressing it would be allowed.
        const [canManage, canDelete, canAssign, canUnassign] = await Promise.all([
            requirePermission('training', 'write', 'owner', 'manager'),            // items / packs / categories
            requirePermission('training', 'delete', 'owner', 'manager'),           // delete items / packs / categories
            requirePermission('training', 'write', 'owner', 'manager', 'supervisor'),  // assign, sign off, due dates
            requirePermission('training', 'delete', 'owner', 'manager', 'supervisor'), // un-assign
        ]);

        // Someone who can read the hub but not edit the library (a supervisor,
        // a view-only custom role) sees what a sensitive item IS, not its link
        // or content (PDF §10), and never a quiz's answers.
        const shown = canManage ? items : items.map((i: TrainingItem) => ({
            ...i,
            quiz: publicQuiz(i.quiz).map(q => ({ ...q, answer: -1 })),
            ...(i.is_sensitive ? { url: null, steps: null, description: i.description } : {}),
        }));

        return successResponse({
            today,
            timezone,
            can_manage: !!canManage,
            can_delete: !!canDelete,
            can_assign: !!canAssign,
            can_unassign: !!canUnassign,
            my_employee_id: authUser.employee_id ?? null,
            categories,
            items: shown,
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
