import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { loadCandidates, AUDIENCE_ROLES } from '@/lib/staff-messages';

/**
 * GET /api/messages/audience
 * What the "who should receive this" picker offers: built-in roles and custom
 * roles with how many people each would reach, and every person who can
 * receive a message (active, with a login), excluding the caller.
 * Access: Owner, Manager
 */
export async function GET() {
    try {
        const authUser = await requireRole('owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);
        const db = createAdminClient();

        const candidates = (await loadCandidates(db, authUser.business_id)).filter(c => c.user_id !== authUser.user_id);

        const [emps, customRoles] = await Promise.all([
            db.from('Employee').select('employee_id, first_name, last_name, role_title')
                .eq('business_id', authUser.business_id)
                .in('employee_id', candidates.map(c => c.employee_id).length ? candidates.map(c => c.employee_id) : ['-']),
            db.from('CustomRole').select('role_id, name').eq('business_id', authUser.business_id).eq('is_active', true).order('name'),
        ]);
        if (emps.error) return errorResponse(emps.error.message, 400);
        if (customRoles.error) return errorResponse(customRoles.error.message, 400);

        const nameOf = new Map((emps.data ?? []).map(e => [e.employee_id, { name: [e.first_name, e.last_name].filter(Boolean).join(' ').trim(), role_title: e.role_title as string | null }]));
        const roleLabel: Record<string, string> = { manager: 'Manager', supervisor: 'Supervisor', employee: 'Employee', custom: 'Custom role' };

        return successResponse({
            total: candidates.length,
            roles: AUDIENCE_ROLES.map(role => ({ role, count: candidates.filter(c => c.role === role).length })),
            custom_roles: (customRoles.data ?? []).map(r => ({
                role_id: r.role_id,
                name: r.name,
                count: candidates.filter(c => c.custom_role_ids.includes(r.role_id)).length,
            })),
            people: candidates
                .map(c => ({
                    employee_id: c.employee_id,
                    name: nameOf.get(c.employee_id)?.name || 'Unnamed',
                    role: c.role,
                    role_label: nameOf.get(c.employee_id)?.role_title || roleLabel[c.role] || 'Staff',
                    custom_role_ids: c.custom_role_ids,
                }))
                .sort((a, b) => a.name.localeCompare(b.name)),
        });
    } catch (err) {
        console.error('Staff message audience error:', err);
        return errorResponse('Internal server error', 500);
    }
}
