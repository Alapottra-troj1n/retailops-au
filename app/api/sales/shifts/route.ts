import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole, getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { getDateInTimezone } from '@/lib/timezone-utils';
import { syncDailySales } from '@/lib/sales-rollup';
import { reconcileShift, readFigures } from '@/lib/sales-engine';
import {
    isDateKey,
    isRegisterNumber,
    normaliseOperatorLabel,
    isOperatorLabel,
    validateShiftFigures,
} from '@/lib/utils/docket';
import { fetchApprovedRows } from '@/lib/sales-approval';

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

        // A shift needs a clerk and at least one tender. Everything else is
        // optional: the store's spreadsheet records only date, clerk, cash and
        // card, and requiring a gross or a register number would either block
        // the commonest entry or invite a made-up figure in a column that is
        // meant to be evidence. See migration 026.
        const missing = validateRequiredFields(body, ['operator_label']);
        if (missing) return errorResponse(missing, 400);

        const hasTender =
            (body.cash_sales !== undefined && body.cash_sales !== null && body.cash_sales !== '') ||
            (body.eftpos_sales !== undefined && body.eftpos_sales !== null && body.eftpos_sales !== '');
        if (!hasTender) {
            return errorResponse('Enter the cash sales, the card sales, or both.', 400);
        }

        if (body.register_number !== undefined && body.register_number !== null
            && body.register_number !== '' && !isRegisterNumber(body.register_number)) {
            return errorResponse('register_number must be between 1 and 40 characters.', 400);
        }

        const operator_label = normaliseOperatorLabel(body.operator_label);
        if (!isOperatorLabel(operator_label)) {
            return errorResponse('operator_label must be between 1 and 80 characters.', 400);
        }

        const figureError = validateShiftFigures(body);
        if (figureError) return errorResponse(figureError, 400);

        const supabase = await createClient();

        // trading_date is derived from shift_start in the BUSINESS timezone,
        // not the server's. A shift ending 8pm in Melbourne is still the same
        // trading day; deriving it from a UTC instant would file late shifts
        // under tomorrow.
        let trading_date = body.trading_date;
        if (!trading_date && body.shift_start) {
            const timezone = await getBusinessTimezone(authUser.business_id);
            trading_date = getDateInTimezone(body.shift_start, timezone);
        }
        if (!isDateKey(trading_date)) {
            return errorResponse('trading_date must be a valid YYYY-MM-DD date.', 400);
        }

        const figures = readFigures(body);
        const reconciliation = reconcileShift(figures);

        const payload = {
            business_id: authUser.business_id,
            trading_date,
            register_number: body.register_number ? String(body.register_number).trim() : null,
            shift_number: body.shift_number === undefined || body.shift_number === null || body.shift_number === ''
                ? null
                : Math.trunc(Number(body.shift_number)),
            shift_identifier: body.shift_identifier || null,
            receipt_number: body.receipt_number || null,
            z_report_label: body.z_report_label || null,
            shift_start: body.shift_start || null,
            shift_end: body.shift_end || null,
            operator_label,
            operator_code: body.operator_code || null,
            ...figures,
            payouts: body.payouts ?? [],
            source: body.source === 'image' ? 'image' : 'manual',
            image_bucket: body.image_bucket || null,
            image_path: body.image_path || null,
            extraction_model: body.extraction_model || null,
            extraction_payload: body.extraction_payload ?? null,
            extraction_confidence: body.extraction_confidence ?? null,
            reviewed_by: authUser.user_id,
            reviewed_at: new Date().toISOString(),
            entered_by: authUser.user_id,
            submitted_at: new Date().toISOString(),
            notes: body.notes || null,
        };

        const { data, error } = await supabase
            .from('ShiftSale')
            .insert(payload)
            .select()
            .single();

        if (error) {
            // Partial unique indexes on (register, shift_number) and on
            // shift_identifier. Name the existing record so the user can go
            // look at it, rather than surfacing raw Postgres constraint text.
            if (error.code === '23505') {
                const { data: clash } = await supabase
                    .from('ShiftSale')
                    .select('shift_sale_id, trading_date, register_number, shift_number')
                    .eq('business_id', authUser.business_id)
                    .eq('register_number', payload.register_number)
                    .eq('shift_number', payload.shift_number)
                    .maybeSingle();

                return errorResponse(
                    `Shift ${payload.shift_number ?? ''} on register ${payload.register_number} has already been recorded.`,
                    409,
                    clash ? { existing: clash } : undefined,
                );
            }
            return errorResponse(error.message);
        }

        // After the write, never before — the rollup reads current state.
        const daily = await syncDailySales(supabase, authUser.business_id, trading_date);

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'ShiftSale',
            recordId: data.shift_sale_id,
            action: 'INSERT',
            changedBy: authUser.user_id,
            afterValue: data,
        });

        return successResponse(
            { shift: data, daily, reconciliation },
            reconciliation.ok
                ? 'Shift recorded successfully'
                : 'Shift recorded, but the docket does not reconcile',
            201,
        );
    } catch (error: any) {
        console.error('Create shift sale error:', error);
        return errorResponse('Internal server error', 500);
    }
}
