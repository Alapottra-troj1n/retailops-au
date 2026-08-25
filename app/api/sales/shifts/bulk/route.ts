import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { syncDailySalesForDates } from '@/lib/sales-rollup';

/** Bounded so one request cannot delete a whole year by accident. */
const MAX_BULK_DELETE = 200;

/**
 * POST /api/sales/shifts/bulk
 *
 * Delete several shifts at once
 * Access: Owner
 *
 * Body: { "shift_sale_ids": ["<uuid>", ...] }
 *
 * POST rather than DELETE because a DELETE body is unreliable — proxies and
 * some HTTP clients drop it, and `apiDelete` in lib/api-client.ts does not send
 * one at all. An action endpoint that always carries its payload is better than
 * one that works until it silently does not.
 *
 * The ids are read back BEFORE the delete, scoped to the caller's business.
 * That does two jobs: it proves every id belongs to this business, and it
 * captures the trading dates so the daily rollup can be recomputed afterwards —
 * which the ids alone could not tell us once the rows are gone.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('sales', 'write', 'owner');
        if (!authUser) return errorResponse('Unauthorized. Owner access required.', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['shift_sale_ids']);
        if (validationError) return errorResponse(validationError, 400);

        const ids: string[] = Array.isArray(body.shift_sale_ids)
            ? [...new Set(body.shift_sale_ids.filter((v: unknown) => typeof v === 'string' && v !== ''))] as string[]
            : [];

        if (ids.length === 0) return errorResponse('No shifts were selected.', 400);
        if (ids.length > MAX_BULK_DELETE) {
            return errorResponse(`Select ${MAX_BULK_DELETE} shifts or fewer at a time.`, 400);
        }

        const supabase = await createClient();

        // Business-scoped read first. Anything not returned either does not
        // exist or belongs to someone else; either way it is not deleted, and
        // the count difference is reported rather than passed over in silence.
        const { data: existing, error: readError } = await supabase
            .from('ShiftSale')
            .select('shift_sale_id, trading_date, operator_label, cash_sales, eftpos_sales')
            .eq('business_id', authUser.business_id)
            .in('shift_sale_id', ids);

        if (readError) return errorResponse(readError.message);

        const found = existing ?? [];
        if (found.length === 0) return errorResponse('None of those shifts were found.', 404);

        const foundIds = found.map((row: { shift_sale_id: string }) => row.shift_sale_id);

        const { error: deleteError } = await supabase
            .from('ShiftSale')
            .delete()
            .eq('business_id', authUser.business_id)
            .in('shift_sale_id', foundIds);

        if (deleteError) return errorResponse(deleteError.message);

        // After the delete, and for every date touched — a day whose last shift
        // just went must lose its SalesData row, or a stale total keeps
        // inflating every weekly and monthly figure downstream.
        const daily = await syncDailySalesForDates(
            supabase,
            authUser.business_id,
            found.map((row: { trading_date: string }) => row.trading_date),
        );

        for (const row of found) {
            await logAudit({
                businessId: authUser.business_id,
                tableName: 'ShiftSale',
                recordId: row.shift_sale_id,
                action: 'DELETE',
                changedBy: authUser.user_id,
                beforeValue: row,
                reason: 'Bulk delete from the sales list',
            });
        }

        const skipped = ids.length - foundIds.length;

        return successResponse(
            { deleted: foundIds.length, skipped, daily },
            skipped > 0
                ? `Deleted ${foundIds.length} shifts. ${skipped} could not be found.`
                : `Deleted ${foundIds.length} ${foundIds.length === 1 ? 'shift' : 'shifts'}.`,
        );
    } catch (error: any) {
        console.error('Bulk delete shifts error:', error);
        return errorResponse('Internal server error', 500);
    }
}
