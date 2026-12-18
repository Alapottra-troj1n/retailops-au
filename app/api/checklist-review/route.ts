import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createAdminClient } from '@/lib/supabase/admin';


/**
 * Shared checks (migration 069) are done once for the shop but have a copy on
 * every shift that carried them: the audit shows each ONCE, with when it was
 * due, who did it, whether it was late and the late reason.
 */
async function withSharedChecks<T extends { shop_task_id?: string | null; completed_by?: string | null }>(records: T[], businessId: string) {
    const shopIds = Array.from(new Set(records.map((r) => r.shop_task_id).filter((id): id is string => !!id)));
    if (shopIds.length === 0) return records;
    const admin = createAdminClient();
    const { data: shops } = await admin
        .from('ShopTask')
        .select('shop_task_id, kind, occurrence_key, opens_local, due_local, overdue_local, late_reason')
        .eq('business_id', businessId)
        .in('shop_task_id', shopIds);
    const shopById = new Map((shops || []).map((t: { shop_task_id: string }) => [t.shop_task_id, t]));

    const doers = Array.from(new Set(records.filter((r) => r.shop_task_id && r.completed_by).map((r) => r.completed_by as string)));
    const nameById = new Map<string, string>();
    if (doers.length > 0) {
        const { data: emps } = await admin.from('Employee').select('user_id, first_name, last_name').eq('business_id', businessId).in('user_id', doers);
        for (const e of emps || []) if (e.user_id) nameById.set(e.user_id, [e.first_name, e.last_name].filter(Boolean).join(' '));
        const missing = doers.filter((id) => !nameById.has(id));
        if (missing.length > 0) {
            const { data: users } = await admin.from('User').select('user_id, first_name, last_name').eq('business_id', businessId).in('user_id', missing);
            for (const u of users || []) nameById.set(u.user_id, [u.first_name, u.last_name].filter(Boolean).join(' '));
        }
    }

    const seen = new Set<string>();
    const out: Array<T & { shop?: unknown; completed_by_name?: string | null }> = [];
    for (const r of records) {
        if (!r.shop_task_id) { out.push(r); continue; }
        if (seen.has(r.shop_task_id)) continue;
        seen.add(r.shop_task_id);
        out.push({ ...r, shop: shopById.get(r.shop_task_id) ?? null, completed_by_name: r.completed_by ? nameById.get(r.completed_by) ?? null : null });
    }
    return out;
}


/**
 * GET /api/checklist-review
 * 
 * Aggregate task completion records for review
 * Access: Owner, Manager
 * 
 * Query Params:
 *  ?from=YYYY-MM-DD
 *  ?to=YYYY-MM-DD
 *  ?employee_id=...
 *  ?status=pending|done|not_done|not_applicable
 *  ?shift_type=morning|afternoon|evening|...
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('approvals', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const from = searchParams.get('from');
        const to = searchParams.get('to');
        const employeeId = searchParams.get('employee_id');
        const status = searchParams.get('status');
        const shiftType = searchParams.get('shift_type');

        const supabase = await createClient();

        let query = supabase
            .from('ShiftChecklistItem')
            .select(`
                *,
                Shift!inner(
                    shift_date,
                    shift_type,
                    Employee:employee_id(
                        first_name,
                        last_name,
                        employee_id
                    )
                )
            `)
            .eq('business_id', authUser.business_id);

        if (from) query = query.gte('Shift.shift_date', from);
        if (to) query = query.lte('Shift.shift_date', to);
        if (employeeId) query = query.eq('Shift.employee_id', employeeId);
        if (status) query = query.eq('status', status);
        if (shiftType) query = query.eq('Shift.shift_type', shiftType);

        query = query.order('created_at', { ascending: false });

        const { data: records, error } = await query;

        if (error) return errorResponse(error.message, 400);

        return successResponse(await withSharedChecks(records || [], authUser.business_id), `Found ${(records || []).length} record(s)`);
    } catch (err) {
        console.error('Checklist review error:', err);
        return errorResponse('Internal server error', 500);
    }
}
