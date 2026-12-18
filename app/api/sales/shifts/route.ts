import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { isDateKey } from '@/lib/utils/docket';
import { fetchApprovedRows } from '@/lib/sales-approval';
import { createShiftSale } from '@/lib/sales-shift-create';

/**
 * GET /api/sales/shifts
 *
 * List shift sales records
 * Access: Owner
 *
 * Query params: from, to (YYYY-MM-DD), register_number
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('sales', 'read', 'owner');
        if (!authUser) return errorResponse('Unauthorized. Owner access required.', 401);

        const { searchParams } = new URL(request.url);
        const from = searchParams.get('from');
        const to = searchParams.get('to');
        const register = searchParams.get('register_number');

        if (from && !isDateKey(from)) return errorResponse('from must be YYYY-MM-DD.', 400);
        if (to && !isDateKey(to)) return errorResponse('to must be YYYY-MM-DD.', 400);

        const supabase = await createClient();

        // fetchAllRows, not a bare select: PostgREST caps responses at 1000 rows
        // and truncates silently, which for a period query would quietly drop
        // the oldest shifts out of a weekly or monthly total.
        //
        // ORDER: newest trading day first, and within a day the clerks in the
        // order they were entered — Clerk 1, then Clerk 2, then Clerk 3, which
        // is how the venue numbers its drawers and how the owner's spreadsheet
        // reads across.
        //
        // created_at, not shift_number: shift_number is docket metadata and is
        // null for every hand-typed sale, so it left the clerks on a day in
        // whatever order Postgres happened to return — and that order changes
        // when a row is updated, so correcting one clerk's cash could silently
        // reshuffle the day in the edit dialog and the calendar cell.
        // shift_sale_id breaks the remaining tie, making the order total: two
        // rows written in the same millisecond cannot swap between requests.
        // Approved only: entries waiting for the owner are in the Approvals list.
        const shifts = await fetchApprovedRows(() => {
            let query = supabase
                .from('ShiftSale')
                .select('*')
                .eq('business_id', authUser.business_id)
                .order('trading_date', { ascending: false })
                .order('created_at', { ascending: true })
                .order('shift_sale_id', { ascending: true });

            if (from) query = query.gte('trading_date', from);
            if (to) query = query.lte('trading_date', to);
            if (register) query = query.eq('register_number', register);

            return query;
        }, 'ShiftSale');

        // Resolve entered_by and entered_by_employee_id to human names
        const userIds = Array.from(new Set(shifts.map((s: any) => s.entered_by).filter(Boolean)));
        const empIds = Array.from(new Set(shifts.map((s: any) => s.entered_by_employee_id).filter(Boolean)));

        const userNameMap: Record<string, string> = {};
        if (userIds.length > 0) {
            const { data: users } = await supabase
                .from('User')
                .select('user_id, first_name, last_name')
                .in('user_id', userIds);
            if (users) {
                for (const u of users) {
                    const name = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
                    if (name) userNameMap[u.user_id] = name;
                }
            }
        }

        const empNameMap: Record<string, string> = {};
        if (empIds.length > 0) {
            const { data: employees } = await supabase
                .from('Employee')
                .select('employee_id, first_name, last_name')
                .in('employee_id', empIds);
            if (employees) {
                for (const e of employees) {
                    const name = [e.first_name, e.last_name].filter(Boolean).join(' ').trim();
                    if (name) empNameMap[e.employee_id] = name;
                }
            }
        }

        const enrichedShifts = shifts.map((s: any) => {
            const enteredByName =
                (s.entered_by_employee_id && empNameMap[s.entered_by_employee_id]) ||
                (s.entered_by && userNameMap[s.entered_by]) ||
                null;
            const enteredAt = s.submitted_at || s.created_at || null;
            return {
                ...s,
                entered_by_name: enteredByName,
                entered_at: enteredAt,
            };
        });

        return successResponse(enrichedShifts);
    } catch (error: any) {
        console.error('List shift sales error:', error);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/sales/shifts
 *
 * Record one POS end-of-shift docket, from the review form or manual entry
 * Access: Owner
 *
 * Body:
 * {
 *   "trading_date": "2026-08-23",
 *   "register_number": "Lane #02",
 *   "shift_number": 1871,
 *   "operator_label": "Clerk 2",
 *   "gross_sales": 405.94, "rounding": 0.01, "nett_sales": 405.95,
 *   "cash_count": 3, "cash_sales": 33.65,
 *   "eftpos_count": 20, "eftpos_sales": 372.30,
 *   "opening_float": 350.00, "safe_drop_total": 32.65, "cash_in_drawer": 351.00,
 *   "eftpos_in_drawer": 372.30,
 *   "gst_ex_sales": 118.35, "gst_inc_sales": 287.60, "gst_collected": 26.16
 * }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('sales', 'write', 'owner');
        if (!authUser) return errorResponse('Unauthorized. Owner access required.', 401);

        const body = await request.json();
        const supabase = await createClient();

        // Validation, the insert, the day's rollup and the audit row are shared
        // with the AI assistants' add_sales_entry (lib/sales-shift-create.ts).
        const r = await createShiftSale(supabase, { businessId: authUser.business_id, userId: authUser.user_id, body });
        if (!r.ok) return errorResponse(r.error, r.status, r.extra);

        return successResponse(
            { shift: r.shift, daily: r.daily, reconciliation: r.reconciliation },
            r.reconciliation.ok
                ? 'Shift recorded successfully'
                : 'Shift recorded, but the docket does not reconcile',
            201,
        );
    } catch (error: any) {
        console.error('Create shift sale error:', error);
        return errorResponse('Internal server error', 500);
    }
}
