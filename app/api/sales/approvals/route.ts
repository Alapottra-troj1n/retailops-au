import { NextRequest } from 'next/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createAdminClient } from '@/lib/supabase/admin';
import { isMissingApprovalColumn, type SalesApprovalStatus } from '@/lib/sales-approval';

/**
 * GET /api/sales/approvals?status=pending|rejected|approved  (default pending)
 * GET /api/sales/approvals?shift_id=…   that shift's entry, whatever its status
 *                                       (a notification link opens it); a
 *                                       pending one first, then the newest
 * GET /api/sales/approvals?count=1      just { count } of entries waiting, for
 *                                       the Sales badge in the menu
 *
 * Sales Entries submitted by staff, for the owner to approve or reject
 * (migration 054). One entry per Sales Entry task, with every clerk on it
 * summed, and who entered it: name, employee ID, submitted and edited times.
 * Owner only.
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const raw = request.nextUrl.searchParams.get('status');
        const status: SalesApprovalStatus = raw === 'rejected' || raw === 'approved' ? raw : 'pending';
        const shiftFilter = request.nextUrl.searchParams.get('shift_id');
        const countOnly = request.nextUrl.searchParams.get('count') === '1' && !shiftFilter;
        const admin = createAdminClient();

        const COLUMNS = 'shift_sale_id, shift_id, checklist_item_id, trading_date, operator_label, cash_sales, eftpos_sales, variance_flagged, entered_by, entered_by_employee_id, submitted_at, updated_at, edit_count, locked_at, image_path, approval_status, approval_decided_at, rejection_reason';
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const read = (columns: string): PromiseLike<{ data: any[] | null; error: { message: string } | null }> => {
            const q = admin
                .from('ShiftSale')
                .select(columns)
                .eq('business_id', authUser.business_id)
                .not('checklist_item_id', 'is', null);
            return (shiftFilter ? q.eq('shift_id', shiftFilter) : q.eq('approval_status', countOnly ? 'pending' : status))
                // A shift lookup wants the latest entry; the waiting list, oldest first.
                .order('submitted_at', { ascending: !shiftFilter && status === 'pending' })
                .limit(200);
        };
        // image_paths needs 052; without it, one photo per entry.
        let { data: entries, error } = await read(`${COLUMNS}, image_paths`);
        if (error && /image_paths/.test(error.message || '')) ({ data: entries, error } = await read(COLUMNS));
        if (error) {
            if (isMissingApprovalColumn(error)) {
                return successResponse({ entries: [], count: 0, setup_required: true }, 'Run migration 054 to turn on sales approval.');
            }
            return errorResponse(error.message, 400);
        }

        // An entry whose task was later removed from the shift (task list
        // rebuilt, shift reassigned) cannot be opened: its details read
        // "Task not found", and the review dialog came up empty. Leave it out.
        const itemIds = Array.from(new Set((entries ?? []).map((e) => e.checklist_item_id).filter(Boolean)));
        const { data: liveItems } = itemIds.length
            ? await admin
                .from('ShiftChecklistItem')
                .select('checklist_item_id')
                .eq('business_id', authUser.business_id)
                .in('checklist_item_id', itemIds)
            : { data: [] };
        const live = new Set((liveItems ?? []).map((i: { checklist_item_id: string }) => i.checklist_item_id));
        const rank = (e: { approval_status?: string }) => (e.approval_status === 'pending' ? 0 : 1);
        const list = (entries ?? [])
            .filter((e) => live.has(e.checklist_item_id))
            // From a notification: the one waiting for a decision comes first.
            .sort((a, b) => (shiftFilter ? rank(a) - rank(b) : 0));

        if (countOnly) return successResponse({ count: list.length, setup_required: false });
        const shiftIds = Array.from(new Set(list.map((e) => e.shift_id).filter(Boolean)));

        // Extra clerk rows on the same shifts.
        const { data: siblings } = shiftIds.length
            ? await admin
                .from('ShiftSale')
                .select('shift_id, operator_label, cash_sales, eftpos_sales, variance_flagged')
                .eq('business_id', authUser.business_id)
                .in('shift_id', shiftIds)
                .is('checklist_item_id', null)
            : { data: [] };

        const { data: shifts } = shiftIds.length
            ? await admin
                .from('Shift')
                .select('shift_id, shift_date, start_time, end_time, employee_id')
                .in('shift_id', shiftIds)
            : { data: [] };

        const employeeIds = Array.from(new Set([
            ...list.map((e) => e.entered_by_employee_id),
            ...(shifts ?? []).map((s) => s.employee_id),
        ].filter(Boolean)));
        const { data: employees } = employeeIds.length
            ? await admin
                .from('Employee')
                .select('employee_id, first_name, last_name, user_id')
                .eq('business_id', authUser.business_id)
                .in('employee_id', employeeIds)
            : { data: [] };
        const empById = new Map((employees ?? []).map((e) => [e.employee_id, e]));
        const shiftById = new Map((shifts ?? []).map((s) => [s.shift_id, s]));

        const result = list.map((e) => {
            const shift = shiftById.get(e.shift_id);
            const employeeId = e.entered_by_employee_id ?? shift?.employee_id ?? null;
            const emp = employeeId ? empById.get(employeeId) : null;
            const clerks = [
                { operator_label: e.operator_label, cash_sales: Number(e.cash_sales) || 0, eftpos_sales: Number(e.eftpos_sales) || 0, mismatch: !!e.variance_flagged },
                ...(siblings ?? [])
                    .filter((s) => s.shift_id === e.shift_id)
                    .map((s) => ({ operator_label: s.operator_label, cash_sales: Number(s.cash_sales) || 0, eftpos_sales: Number(s.eftpos_sales) || 0, mismatch: !!s.variance_flagged })),
            ];
            const cash = clerks.reduce((sum, c) => sum + c.cash_sales, 0);
            const card = clerks.reduce((sum, c) => sum + c.eftpos_sales, 0);
            const photos = Array.isArray((e as { image_paths?: string[] }).image_paths) && (e as { image_paths?: string[] }).image_paths!.length
                ? (e as { image_paths?: string[] }).image_paths!.length
                : e.image_path ? 1 : 0;
            return {
                shift_id: e.shift_id,
                checklist_item_id: e.checklist_item_id,
                shift_sale_id: e.shift_sale_id,
                trading_date: e.trading_date,
                shift_start: shift?.start_time ?? null,
                shift_end: shift?.end_time ?? null,
                entered_by_name: emp ? [emp.first_name, emp.last_name].filter(Boolean).join(' ') : null,
                entered_by_employee_id: employeeId,
                submitted_at: e.submitted_at,
                updated_at: e.updated_at,
                edit_count: e.edit_count ?? 0,
                clocked_out: !!e.locked_at,
                clerks,
                cash_total: Math.round(cash * 100) / 100,
                card_total: Math.round(card * 100) / 100,
                total: Math.round((cash + card) * 100) / 100,
                mismatch: clerks.some((c) => c.mismatch),
                photo_count: photos,
                approval_status: e.approval_status,
                approval_decided_at: e.approval_decided_at,
                rejection_reason: e.rejection_reason,
            };
        });

        return successResponse({ entries: result, setup_required: false });
    } catch (err) {
        console.error('Sales approvals error:', err);
        return errorResponse('Internal server error', 500);
    }
}
