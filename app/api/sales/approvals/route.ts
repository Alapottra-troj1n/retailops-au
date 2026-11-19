import { NextRequest } from 'next/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createAdminClient } from '@/lib/supabase/admin';
import { approvalStatusOf, entryApprovalStatus, isMissingApprovalColumn, type SalesApprovalStatus } from '@/lib/sales-approval';

/**
 * GET /api/sales/approvals?status=pending|rejected|approved  (default pending)
 * GET /api/sales/approvals?shift_id=…   that shift's entry with every clerk,
 *                                       whatever their status (a notification
 *                                       link opens it)
 * GET /api/sales/approvals?count=1      just { count } of entries with a clerk
 *                                       waiting, for the Sales badge in the menu
 *
 * Sales Entries submitted by staff, for the owner to approve or reject
 * (migration 054). One entry per shift. Each clerk is approved on its own
 * (2026-11-07), so a tab lists the shifts with a clerk in that state and
 * shows those clerks: a second register's clerk submitted after the first
 * was approved appears under Waiting by itself.
 *
 * Who may read it (2026-11-19): the owner, and anyone the owner gave Sales
 * access ("View only" and up), so a viewer sees the waiting and sent-back
 * entries as well as the approved totals. READING only: approving, rejecting,
 * fixing and deleting stay owner-only on their own routes (decision/,
 * sent-back/), whatever the Sales level.
 */
const COLUMNS = 'shift_sale_id, shift_id, checklist_item_id, trading_date, operator_label, cash_sales, eftpos_sales, variance_flagged, entered_by, entered_by_employee_id, submitted_at, updated_at, edit_count, locked_at, image_path, approval_status, approval_decided_at, rejection_reason, created_at';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

function photoPathsOf(r: Row): string[] {
    if (Array.isArray(r.image_paths) && r.image_paths.length > 0) return r.image_paths.filter(Boolean);
    return r.image_path ? [r.image_path] : [];
}

export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('sales', 'read', 'owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const raw = request.nextUrl.searchParams.get('status');
        const status: SalesApprovalStatus = raw === 'rejected' || raw === 'approved' ? raw : 'pending';
        const shiftFilter = request.nextUrl.searchParams.get('shift_id');
        const countOnly = request.nextUrl.searchParams.get('count') === '1' && !shiftFilter;
        const wanted: SalesApprovalStatus = countOnly ? 'pending' : status;
        const admin = createAdminClient();

        // Every clerk row from a staff Sales Entry (rows on a shift), in this state
        // or on this shift. The owner's own entries carry no shift and are not here.
        const read = (columns: string): PromiseLike<{ data: Row[] | null; error: { message: string } | null }> => {
            const q = admin
                .from('ShiftSale')
                .select(columns)
                .eq('business_id', authUser.business_id)
                .not('shift_id', 'is', null);
            return (shiftFilter ? q.eq('shift_id', shiftFilter) : q.eq('approval_status', wanted))
                .order('submitted_at', { ascending: !shiftFilter && wanted === 'pending' })
                .limit(500);
        };
        // image_paths needs 052; without it, one photo per row.
        let { data: rows, error } = await read(`${COLUMNS}, image_paths`);
        if (error && /image_paths/.test(error.message || '')) ({ data: rows, error } = await read(COLUMNS));
        if (error) {
            if (isMissingApprovalColumn(error)) {
                return successResponse({ entries: [], count: 0, setup_required: true }, 'Run migration 054 to turn on sales approval.');
            }
            return errorResponse(error.message, 400);
        }
        const list = rows ?? [];
        const shiftIds = Array.from(new Set(list.map((r) => r.shift_id).filter(Boolean)));

        // Each shift's Sales Entry task: its clerk 1 row carries the task id.
        // A row whose task was later removed from the shift (task list rebuilt,
        // shift reassigned) cannot be opened, so it is left out.
        const { data: primaries } = shiftIds.length
            ? await admin
                .from('ShiftSale')
                .select('shift_id, checklist_item_id')
                .eq('business_id', authUser.business_id)
                .in('shift_id', shiftIds)
                .not('checklist_item_id', 'is', null)
            : { data: [] };
        const itemIds = Array.from(new Set((primaries ?? []).map((p: Row) => p.checklist_item_id)));
        const { data: liveItems } = itemIds.length
            ? await admin
                .from('ShiftChecklistItem')
                .select('checklist_item_id, shift_id')
                .eq('business_id', authUser.business_id)
                .in('checklist_item_id', itemIds)
            : { data: [] };
        const live = new Set((liveItems ?? []).map((i: Row) => i.checklist_item_id as string));
        const itemByShift = new Map<string, string>();
        for (const i of (liveItems ?? []) as Row[]) itemByShift.set(i.shift_id, i.checklist_item_id);

        // Group by shift: the clerks of a live entry (an orphaned clerk-1 row is dropped).
        const groups = new Map<string, Row[]>();
        for (const r of list) {
            if (!itemByShift.has(r.shift_id)) continue;
            if (r.checklist_item_id && !live.has(r.checklist_item_id)) continue;
            const g = groups.get(r.shift_id) ?? [];
            g.push(r);
            groups.set(r.shift_id, g);
        }

        if (countOnly) return successResponse({ count: groups.size, setup_required: false });

        const groupIds = Array.from(groups.keys());
        const { data: shifts } = groupIds.length
            ? await admin
                .from('Shift')
                .select('shift_id, shift_date, start_time, end_time, employee_id')
                .in('shift_id', groupIds)
            : { data: [] };
        const shiftById = new Map((shifts ?? []).map((s: Row) => [s.shift_id, s]));

        const employeeIds = Array.from(new Set([
            ...list.map((e) => e.entered_by_employee_id),
            ...(shifts ?? []).map((s: Row) => s.employee_id),
        ].filter(Boolean)));
        const { data: employees } = employeeIds.length
            ? await admin
                .from('Employee')
                .select('employee_id, first_name, last_name, user_id')
                .eq('business_id', authUser.business_id)
                .in('employee_id', employeeIds)
            : { data: [] };
        const empById = new Map((employees ?? []).map((e: Row) => [e.employee_id, e]));

        const result = groupIds.map((shiftId) => {
            // Clerk 1 first, then the others in the order they were entered.
            const g = (groups.get(shiftId) ?? []).sort((a, b) =>
                (a.checklist_item_id ? 0 : 1) - (b.checklist_item_id ? 0 : 1)
                || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
            const shift = shiftById.get(shiftId);
            const first = g[0];
            const employeeId = first.entered_by_employee_id ?? shift?.employee_id ?? null;
            const emp = employeeId ? empById.get(employeeId) : null;
            const clerks = g.map((r) => ({
                shift_sale_id: r.shift_sale_id,
                operator_label: r.operator_label,
                cash_sales: Number(r.cash_sales) || 0,
                eftpos_sales: Number(r.eftpos_sales) || 0,
                mismatch: !!r.variance_flagged,
                approval_status: approvalStatusOf(r),
            }));
            const cash = clerks.reduce((sum, c) => sum + c.cash_sales, 0);
            const card = clerks.reduce((sum, c) => sum + c.eftpos_sales, 0);
            const latest = [...g].sort((a, b) => String(b.submitted_at ?? '').localeCompare(String(a.submitted_at ?? '')))[0];
            const sentBack = g.find((r) => approvalStatusOf(r) === 'rejected');
            return {
                shift_id: shiftId,
                checklist_item_id: itemByShift.get(shiftId)!,
                shift_sale_id: first.shift_sale_id,
                trading_date: first.trading_date,
                shift_start: shift?.start_time ?? null,
                shift_end: shift?.end_time ?? null,
                entered_by_name: emp ? [emp.first_name, emp.last_name].filter(Boolean).join(' ') : null,
                entered_by_employee_id: employeeId,
                submitted_at: latest?.submitted_at ?? null,
                updated_at: latest?.updated_at ?? null,
                edit_count: Math.max(...g.map((r) => r.edit_count ?? 0)),
                clocked_out: g.some((r) => !!r.locked_at),
                clerks,
                cash_total: Math.round(cash * 100) / 100,
                card_total: Math.round(card * 100) / 100,
                total: Math.round((cash + card) * 100) / 100,
                mismatch: clerks.some((c) => c.mismatch),
                photo_count: new Set(g.flatMap(photoPathsOf)).size,
                // A tab's entries are in that tab's state; a shift lookup reads the whole entry.
                approval_status: shiftFilter ? (entryApprovalStatus(g) ?? 'pending') : wanted,
                approval_decided_at: latest?.approval_decided_at ?? null,
                rejection_reason: sentBack?.rejection_reason ?? null,
            };
        });

        return successResponse({ entries: result, setup_required: false });
    } catch (err) {
        console.error('Sales approvals error:', err);
        return errorResponse('Internal server error', 500);
    }
}
