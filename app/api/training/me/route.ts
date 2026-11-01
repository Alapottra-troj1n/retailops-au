import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser, getBusinessTimezone } from '@/lib/auth';
import { businessToday } from '@/lib/business-time';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import {
    assignmentStatus,
    awaitingSignoff,
    ensureCategories,
    isForRole,
    loadAssignments,
    loadItems,
    loadPerson,
} from '@/lib/training-engine';

/**
 * GET /api/training/me
 *
 * "My Training" (PDF §7.3, §8): the caller's assigned training split into
 * overdue / required / completed, plus `for_your_role` — active items meant
 * for their role that nobody has assigned them yet.
 *
 * Staff see only assigned or role-relevant items (AC2), and never an inactive
 * one (AC9). Overdue first, then by due date.
 *
 * Access: anyone signed in with a staff profile.
 */
export async function GET() {
    try {
        const authUser = await getAuthUser();
        if (!authUser?.employee_id) return errorResponse('A staff profile is required to view training.', 401);

        const db = createAdminClient();
        const bid = authUser.business_id;
        const [items, assignments, person, categories, timezone] = await Promise.all([
            loadItems(db, bid),
            loadAssignments(db, bid, { employee_id: authUser.employee_id }),
            loadPerson(db, bid, authUser.employee_id),
            ensureCategories(db, bid),
            getBusinessTimezone(bid),
        ]);
        const today = businessToday(timezone);
        const itemById = new Map(items.filter(i => i.is_active).map(i => [i.item_id, i]));
        const categoryName = new Map(categories.map(c => [c.category_id, c.name]));

        const shape = (item: (typeof items)[number]) => ({
            item_id: item.item_id,
            title: item.title,
            description: item.description,
            category: item.category_id ? categoryName.get(item.category_id) ?? null : null,
            content_type: item.content_type,
            estimated_minutes: item.estimated_minutes,
        });

        const assigned = assignments
            .filter(a => itemById.has(a.item_id))
            .map(a => {
                const item = itemById.get(a.item_id)!;
                return {
                    ...shape(item),
                    assignment_id: a.assignment_id,
                    assigned_date: a.assigned_date,
                    due_date: a.due_date,
                    completed_at: a.completed_at,
                    status: assignmentStatus(a, today),
                    awaiting_signoff: awaitingSignoff(a, item),
                    signed_off_at: a.signed_off_at,
                };
            });

        const byDue = (x: { due_date: string | null }, y: { due_date: string | null }) =>
            (x.due_date ?? '9999-12-31').localeCompare(y.due_date ?? '9999-12-31');

        const assignedIds = new Set(assignments.map(a => a.item_id));
        const forYourRole = person
            ? [...itemById.values()].filter(i => !assignedIds.has(i.item_id) && isForRole(i, person)).map(shape)
            : [];

        return successResponse({
            today,
            overdue: assigned.filter(a => a.status === 'overdue').sort(byDue),
            required: assigned.filter(a => a.status === 'not_started').sort(byDue),
            completed: assigned
                .filter(a => a.status === 'completed')
                .sort((x, y) => (y.completed_at ?? '').localeCompare(x.completed_at ?? '')),
            for_your_role: forYourRole,
        });
    } catch (err) {
        console.error('[training/me GET]', err);
        return errorResponse('Could not load your training.', 500);
    }
}
