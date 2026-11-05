import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { businessToday } from '@/lib/business-time';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import {
    assignmentStatus,
    awaitingSignoff,
    loadAssignments,
    loadItems,
    loadStaff,
    type AssignmentStatus,
} from '@/lib/training-engine';

const STATUSES: AssignmentStatus[] = ['not_started', 'overdue', 'completed'];

/**
 * GET /api/training/assignments
 *
 * The training dashboard (PDF §7.4, AC8): every assignment with its person,
 * item and worked-out status, plus a per-person summary of required,
 * completed and overdue counts.
 *
 * Filters (all optional): role (manager|supervisor|employee),
 * custom_role_id, employee_id, category_id, item_id,
 * status (not_started|overdue|completed), awaiting_signoff=true.
 *
 * Access: Owner, Manager, Supervisor, or "Training" on a custom role.
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('training', 'read', 'owner', 'manager', 'supervisor');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const sp = new URL(request.url).searchParams;
        const status = sp.get('status') as AssignmentStatus | null;
        if (status && !STATUSES.includes(status)) return errorResponse('Invalid status filter.', 400);

        const db = createAdminClient();
        const bid = authUser.business_id;
        const [items, staff, assignments, timezone] = await Promise.all([
            loadItems(db, bid),
            loadStaff(db, bid),
            loadAssignments(db, bid),
            getBusinessTimezone(bid),
        ]);
        const today = businessToday(timezone);

        const role = sp.get('role');
        const customRoleId = sp.get('custom_role_id');
        const employeeId = sp.get('employee_id');
        const categoryId = sp.get('category_id');
        const itemId = sp.get('item_id');
        const onlyAwaiting = sp.get('awaiting_signoff') === 'true';

        const people = staff.filter(s =>
            (!role || s.role === role) &&
            (!customRoleId || s.custom_role_ids.includes(customRoleId)) &&
            (!employeeId || s.employee_id === employeeId));
        const personById = new Map(people.map(p => [p.employee_id, p]));
        const itemById = new Map(items.map(i => [i.item_id, i]));

        const rows = assignments
            .filter(a => personById.has(a.employee_id))
            .map(a => {
                const item = itemById.get(a.item_id);
                const person = personById.get(a.employee_id)!;
                return {
                    ...a,
                    display_status: assignmentStatus(a, today, item, timezone),
                    awaiting_signoff: awaitingSignoff(a, item),
                    item_title: item?.title ?? 'Deleted item',
                    item_active: item?.is_active ?? false,
                    category_id: item?.category_id ?? null,
                    employee_name: person.name,
                    role_label: person.role_label,
                };
            })
            .filter(r =>
                (!categoryId || r.category_id === categoryId) &&
                (!itemId || r.item_id === itemId) &&
                (!status || r.display_status === status) &&
                (!onlyAwaiting || r.awaiting_signoff));

        // Summary per person, over the rows that survived the filters.
        const summary = people.map(p => {
            const mine = rows.filter(r => r.employee_id === p.employee_id);
            return {
                employee_id: p.employee_id,
                name: p.name,
                role: p.role,
                role_label: p.role_label,
                required: mine.length,
                completed: mine.filter(r => r.display_status === 'completed').length,
                overdue: mine.filter(r => r.display_status === 'overdue').length,
                awaiting_signoff: mine.filter(r => r.awaiting_signoff).length,
            };
        }).filter(s => s.required > 0 || (!status && !categoryId && !itemId && !onlyAwaiting));

        return successResponse({
            today,
            assignments: rows,
            summary,
            totals: {
                required: rows.length,
                completed: rows.filter(r => r.display_status === 'completed').length,
                not_started: rows.filter(r => r.display_status === 'not_started').length,
                overdue: rows.filter(r => r.display_status === 'overdue').length,
                awaiting_signoff: rows.filter(r => r.awaiting_signoff).length,
            },
        });
    } catch (err) {
        console.error('[training/assignments GET]', err);
        return errorResponse('Could not load the training dashboard.', 500);
    }
}
