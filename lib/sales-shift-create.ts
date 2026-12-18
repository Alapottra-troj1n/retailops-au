import type { SupabaseClient } from '@supabase/supabase-js';
import { getBusinessTimezone } from '@/lib/auth';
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

/* ============================================
   Record one clerk's takings as the owner: one ShiftSale row.

   Shared by the Sales page (POST /api/sales/shifts) and the AI assistants
   (ChatGPT / WhatsApp add_sales_entry), so both apply the same rules, roll
   the day up the same way and write the same audit row. The caller checks
   who may do it; this only validates and writes.

   An owner's entry is approved on creation (ShiftSale.approval_status
   defaults to 'approved', migration 054): it counts in the totals at once.
   ============================================ */

export type CreateShiftSaleResult =
    | { ok: true; shift: Record<string, unknown>; daily: unknown; reconciliation: ReturnType<typeof reconcileShift> }
    | { ok: false; status: number; error: string; extra?: Record<string, unknown> };

const present = (v: unknown) => v !== undefined && v !== null && v !== '';

// The body is the Sales page's JSON, loose like the route that reads it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ShiftSaleBody = Record<string, any>;

export async function createShiftSale(
    db: SupabaseClient,
    { businessId, userId, body }: { businessId: string; userId: string; body: ShiftSaleBody },
): Promise<CreateShiftSaleResult> {
    // A shift needs a clerk and at least one tender. Everything else is
    // optional: the store's spreadsheet records only date, clerk, cash and
    // card, and requiring a gross or a register number would either block
    // the commonest entry or invite a made-up figure in a column that is
    // meant to be evidence. See migration 026.
    if (!present(body.operator_label)) return { ok: false, status: 400, error: 'Missing required field: operator_label' };

    if (!present(body.cash_sales) && !present(body.eftpos_sales)) {
        return { ok: false, status: 400, error: 'Enter the cash sales, the card sales, or both.' };
    }

    if (present(body.register_number) && !isRegisterNumber(body.register_number)) {
        return { ok: false, status: 400, error: 'register_number must be between 1 and 40 characters.' };
    }

    const operator_label = normaliseOperatorLabel(body.operator_label);
    if (!isOperatorLabel(operator_label)) {
        return { ok: false, status: 400, error: 'operator_label must be between 1 and 80 characters.' };
    }

    const figureError = validateShiftFigures(body);
    if (figureError) return { ok: false, status: 400, error: figureError };

    // trading_date is derived from shift_start in the BUSINESS timezone,
    // not the server's. A shift ending 8pm in Melbourne is still the same
    // trading day; deriving it from a UTC instant would file late shifts
    // under tomorrow.
    let trading_date = body.trading_date;
    if (!trading_date && body.shift_start) {
        const timezone = await getBusinessTimezone(businessId);
        trading_date = getDateInTimezone(body.shift_start, timezone);
    }
    if (!isDateKey(trading_date)) {
        return { ok: false, status: 400, error: 'trading_date must be a valid YYYY-MM-DD date.' };
    }

    const figures = readFigures(body);
    const reconciliation = reconcileShift(figures);
    const now = new Date().toISOString();

    const payload = {
        business_id: businessId,
        trading_date,
        register_number: body.register_number ? String(body.register_number).trim() : null,
        shift_number: present(body.shift_number) ? Math.trunc(Number(body.shift_number)) : null,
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
        reviewed_by: userId,
        reviewed_at: now,
        entered_by: userId,
        submitted_at: now,
        notes: body.notes || null,
    };

    const { data, error } = await db.from('ShiftSale').insert(payload).select().single();

    if (error) {
        // Partial unique indexes on (register, shift_number) and on
        // shift_identifier. Name the existing record so the user can go
        // look at it, rather than surfacing raw Postgres constraint text.
        if (error.code === '23505') {
            const { data: clash } = await db
                .from('ShiftSale')
                .select('shift_sale_id, trading_date, register_number, shift_number')
                .eq('business_id', businessId)
                .eq('register_number', payload.register_number)
                .eq('shift_number', payload.shift_number)
                .maybeSingle();
            return {
                ok: false,
                status: 409,
                error: `Shift ${payload.shift_number ?? ''} on register ${payload.register_number} has already been recorded.`,
                extra: clash ? { existing: clash } : undefined,
            };
        }
        return { ok: false, status: 400, error: error.message };
    }

    // After the write, never before — the rollup reads current state.
    const daily = await syncDailySales(db, businessId, trading_date);

    await logAudit({
        businessId,
        tableName: 'ShiftSale',
        recordId: data.shift_sale_id,
        action: 'INSERT',
        changedBy: userId,
        afterValue: data,
    });

    return { ok: true, shift: data, daily, reconciliation };
}
