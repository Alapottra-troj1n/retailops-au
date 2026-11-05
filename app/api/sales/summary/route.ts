import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import {
    rollUpDaily,
    rollUpPeriod,
    periodDateKeys,
    type SalesPeriod,
    type ShiftSaleRow,
} from '@/lib/sales-engine';
import { isDateKey } from '@/lib/utils/docket';
import { fetchApprovedRows } from '@/lib/sales-approval';

const PERIODS: SalesPeriod[] = ['week', 'fortnight', 'month'];

/**
 * GET /api/sales/summary
 *
 * Sales totals for a week, fortnight or month: per-day rows, per-clerk cash columns
 * Access: Owner
 *
 * Query params:
 *   period — 'week' | 'fortnight' | 'month' (default 'week')
 *   anchor — any YYYY-MM-DD inside the wanted period (default today)
 *
 * Replaces the store's hand-kept weekly spreadsheet, and extends it to the two
 * windows the spreadsheet never had. Every figure is derived from ShiftSale
 * rows by lib/sales-engine.ts — nothing in the response is a number anybody
 * typed twice.
 *
 * `salary` and `labour_percentage` are present in the payload but always null.
 * Wiring them to payroll is deliberately out of scope.
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('sales', 'read', 'owner');
        if (!authUser) return errorResponse('Unauthorized. Owner access required.', 401);

        const { searchParams } = new URL(request.url);
        const periodParam = (searchParams.get('period') ?? 'week') as SalesPeriod;
        const anchorParam = searchParams.get('anchor');

        if (!PERIODS.includes(periodParam)) {
            return errorResponse("period must be one of 'week', 'fortnight' or 'month'.", 400);
        }
        if (anchorParam && !isDateKey(anchorParam)) {
            return errorResponse('anchor must be YYYY-MM-DD.', 400);
        }

        // Today in local parts rather than toISOString(), which names the
        // previous day for anyone ahead of UTC — i.e. every Australian business.
        const now = new Date();
        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

        const anchor = anchorParam ?? today;

        // The engine snaps the anchor to the period's real boundaries, so a
        // caller cannot request a Tuesday-to-Monday week or a 3rd-to-2nd month.
        const keys = periodDateKeys(anchor, periodParam);
        const start = keys[0];
        const end = keys[keys.length - 1];

        const supabase = await createClient();

        const shifts = await fetchApprovedRows(() =>
            supabase
                .from('ShiftSale')
                .select(`
                    shift_sale_id, trading_date, operator_label,
                    cash_sales, eftpos_sales, gst_collected,
                    cash_in_drawer, opening_float, safe_drop_total,
                    cash_count, eftpos_count
                `)
                .eq('business_id', authUser.business_id)
                .gte('trading_date', start)
                .lte('trading_date', end)
                .order('trading_date', { ascending: true }),
            'ShiftSale',
        );

        const rows: ShiftSaleRow[] = (shifts ?? []).map((shift: any) => ({
            shift_sale_id: shift.shift_sale_id,
            trading_date: shift.trading_date,
            operator_label: shift.operator_label,
            cash_sales: Number(shift.cash_sales) || 0,
            eftpos_sales: Number(shift.eftpos_sales) || 0,
            gst_collected: Number(shift.gst_collected) || 0,
            cash_variance:
                shift.cash_in_drawer === null || shift.cash_in_drawer === undefined
                    ? null
                    : Number(shift.cash_in_drawer)
                        - (Number(shift.opening_float) || 0)
                        - (Number(shift.cash_sales) || 0)
                        + (Number(shift.safe_drop_total) || 0),
            transaction_count: (Number(shift.cash_count) || 0) + (Number(shift.eftpos_count) || 0),
        }));

        return successResponse(rollUpPeriod(rollUpDaily(rows), periodParam, anchor));
    } catch (error: any) {
        console.error('Sales summary error:', error);
        return errorResponse('Internal server error', 500);
    }
}
