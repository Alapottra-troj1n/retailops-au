import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { syncDailySalesForDates } from '@/lib/sales-rollup';
import { reconcileShift, readFigures, FIGURE_FIELDS } from '@/lib/sales-engine';
import { isDateKey, normaliseOperatorLabel, isOperatorLabel, validateShiftFigures } from '@/lib/utils/docket';

interface RouteParams {
    params: Promise<{ id: string }>;
}

/** Docket columns a reviewer may correct after the fact. */
const EDITABLE_FIGURES = FIGURE_FIELDS;

/**
 * GET /api/sales/shifts/[id]
 *
 * Get one shift sale record with its reconciliation
 * Access: Owner
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('sales', 'read', 'owner');
        if (!authUser) return errorResponse('Unauthorized. Owner access required.', 401);

        const { id } = await params;
        const supabase = await createClient();

        const { data, error } = await supabase
            .from('ShiftSale')
            .select('*')
            .eq('shift_sale_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (error) return errorResponse(error.message);
        if (!data) return errorResponse('Shift not found', 404);

        let enteredByName: string | null = null;
        if (data.entered_by_employee_id) {
            const { data: emp } = await supabase
                .from('Employee')
                .select('first_name, last_name')
                .eq('employee_id', data.entered_by_employee_id)
                .maybeSingle();
            if (emp) enteredByName = [emp.first_name, emp.last_name].filter(Boolean).join(' ').trim();
        } else if (data.entered_by) {
            const { data: user } = await supabase
                .from('User')
                .select('first_name, last_name')
                .eq('user_id', data.entered_by)
                .maybeSingle();
            if (user) enteredByName = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
        }

        const enrichedShift = {
            ...data,
            entered_by_name: enteredByName,
            entered_at: data.submitted_at || data.created_at || null,
        };

        return successResponse({ shift: enrichedShift, reconciliation: reconcileShift(readFigures(data)) });
    } catch (error: any) {
        console.error('Get shift sale error:', error);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PUT /api/sales/shifts/[id]
 *
 * Correct a recorded shift
 * Access: Owner
 */
export async function PUT(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('sales', 'write', 'owner');
        if (!authUser) return errorResponse('Unauthorized. Owner access required.', 401);

        const { id } = await params;
        const body = await request.json();
        const supabase = await createClient();

        const { data: existing, error: readError } = await supabase
            .from('ShiftSale')
            .select('*')
            .eq('shift_sale_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (readError) return errorResponse(readError.message);
        if (!existing) return errorResponse('Shift not found', 404);

        const figureError = validateShiftFigures({ ...existing, ...body });
        if (figureError) return errorResponse(figureError, 400);

        const updateData: Record<string, unknown> = {
            updated_at: new Date().toISOString(),
        };

        for (const column of EDITABLE_FIGURES) {
            if (body[column] !== undefined) updateData[column] = body[column];
        }

        if (body.trading_date !== undefined) {
            if (!isDateKey(body.trading_date)) {
                return errorResponse('trading_date must be a valid YYYY-MM-DD date.', 400);
            }
            updateData.trading_date = body.trading_date;
        }

        if (body.operator_label !== undefined) {
            const label = normaliseOperatorLabel(body.operator_label);
            if (!isOperatorLabel(label)) {
                return errorResponse('operator_label must be between 1 and 80 characters.', 400);
            }
            updateData.operator_label = label;
        }

        for (const field of ['register_number', 'shift_identifier', 'receipt_number', 'notes'] as const) {
            if (body[field] !== undefined) updateData[field] = body[field] || null;
        }

        const { data, error } = await supabase
            .from('ShiftSale')
            .update(updateData)
            .eq('shift_sale_id', id)
            .eq('business_id', authUser.business_id)
            .select()
            .single();

        if (error) {
            if (error.code === '23505') {
                return errorResponse('Another shift with that number is already recorded on this register.', 409);
            }
            return errorResponse(error.message);
        }


        // BOTH dates. If the trading date moved and only the new day were
        // resynced, the old day would keep a total that includes a shift no
        // longer on it. syncDailySalesForDates dedupes, so passing the same
        // date twice is free.
        const daily = await syncDailySalesForDates(supabase, authUser.business_id, [
            existing.trading_date,
            data.trading_date,
        ]);

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'ShiftSale',
            recordId: id,
            action: 'UPDATE',
            changedBy: authUser.user_id,
            beforeValue: existing,
            afterValue: data,
        });

        const reconciliation = reconcileShift(readFigures(data));

        return successResponse(
            { shift: data, daily, reconciliation },
            reconciliation.ok ? 'Shift updated successfully' : 'Shift updated, but the docket does not reconcile',
        );
    } catch (error: any) {
        console.error('Update shift sale error:', error);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/sales/shifts/[id]
 *
 * Remove a mis-keyed shift
 * Access: Owner
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
    try {
        const authUser = await requirePermission('sales', 'delete', 'owner');
        if (!authUser) return errorResponse('Unauthorized. Owner access required.', 401);

        const { id } = await params;
        const supabase = await createClient();

        const { data: existing, error: readError } = await supabase
            .from('ShiftSale')
            .select('*')
            .eq('shift_sale_id', id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();

        if (readError) return errorResponse(readError.message);
        if (!existing) return errorResponse('Shift not found', 404);

        const { error } = await supabase
            .from('ShiftSale')
            .delete()
            .eq('shift_sale_id', id)
            .eq('business_id', authUser.business_id);

        if (error) return errorResponse(error.message);

        // After the delete. If the removed shift was the last one on that date,
        // syncDailySales drops the SalesData row rather than leaving a total
        // for shifts that no longer exist.
        const daily = await syncDailySalesForDates(
            supabase, authUser.business_id, [existing.trading_date],
        );

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'ShiftSale',
            recordId: id,
            action: 'DELETE',
            changedBy: authUser.user_id,
            beforeValue: existing,
        });

        return successResponse({ daily }, 'Shift deleted successfully');
    } catch (error: any) {
        console.error('Delete shift sale error:', error);
        return errorResponse('Internal server error', 500);
    }
}
