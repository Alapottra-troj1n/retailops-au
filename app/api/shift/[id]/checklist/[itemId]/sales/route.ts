import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAnyPermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { createSignedUrl, deleteFile } from '@/lib/storage';
import { syncDailySalesForDates } from '@/lib/sales-rollup';
import { readFigures, reconcileShift } from '@/lib/sales-engine';
import { isDateKey } from '@/lib/utils/docket';
import { computeSalesVariance } from '@/lib/sales-entry';
import {
    getSalesVarianceThreshold,
    loadSalesTaskContext,
    notifyOwnersOfSalesVariance,
} from '@/lib/sales-entry-server';

/*
 * The Sales Entry task on one shift (migration 051, lib/sales-entry.ts).
 *
 * The person on the shift uploads the docket photo (…/sales/extract), checks
 * the figures the AI read, and submits here. Submitting is the ONLY way the
 * task becomes 'done' — the generic task PATCH refuses to tick it — and they
 * may resubmit until they clock out.
 *
 * Access is decided in loadSalesTaskContext: the person on the shift writes;
 * the owner, or anyone granted Sales, sees the figures; Task Management alone
 * sees only who submitted and when.
 */

/** Fields the person may send. Everything else on ShiftSale is server-set. */
const IDENTITY_KEYS = ['register_number', 'shift_identifier', 'receipt_number', 'operator_label'] as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function publicSale(sale: Record<string, any> | null, withFigures: boolean) {
    if (!sale) return null;
    const meta = {
        shift_sale_id: sale.shift_sale_id,
        trading_date: sale.trading_date,
        entered_by: sale.entered_by,
        entered_by_employee_id: sale.entered_by_employee_id,
        submitted_at: sale.submitted_at,
        updated_at: sale.updated_at,
        edit_count: sale.edit_count ?? 0,
        locked_at: sale.locked_at,
        variance_flagged: !!sale.variance_flagged,
    };
    if (!withFigures) return meta;
    const rest = { ...sale };
    delete rest.extraction_payload;
    return { ...rest, ...meta };
}

/**
 * GET /api/shift/[id]/checklist/[itemId]/sales
 *
 * The task's sales entry, a short-lived link to the docket photo, who entered
 * it and when, and whether the caller may still change it.
 */
export async function GET(
    _request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await requireAnyPermission(['checklists', 'shifts', 'sales'], 'read', 'owner', 'manager', 'supervisor', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id, itemId } = await params;
        const ctx = await loadSalesTaskContext(authUser, id, itemId);
        if (!ctx) return errorResponse('Task not found', 404);

        const admin = createAdminClient();
        let enteredByName: string | null = null;
        if (ctx.sale?.entered_by) {
            const { data: emp } = await admin
                .from('Employee')
                .select('first_name, last_name')
                .eq('business_id', authUser.business_id)
                .eq('user_id', ctx.sale.entered_by)
                .maybeSingle();
            const { data: user } = emp ? { data: null } : await admin
                .from('User')
                .select('first_name, last_name')
                .eq('user_id', ctx.sale.entered_by)
                .maybeSingle();
            const person = emp || user;
            enteredByName = person ? [person.first_name, person.last_name].filter(Boolean).join(' ') : null;
        }

        let imageUrl: string | null = null;
        if (ctx.canSeeFigures && ctx.sale?.image_path) {
            try {
                imageUrl = await createSignedUrl('sales-dockets', ctx.sale.image_path, 300);
            } catch {
                // Purged by the 30-day cleanup, or never uploaded. The figures stand on their own.
                imageUrl = null;
            }
        }

        const threshold = await getSalesVarianceThreshold(admin, authUser.business_id);

        return successResponse({
            item: ctx.item,
            sale: publicSale(ctx.sale, ctx.canSeeFigures),
            image_url: imageUrl,
            entered_by_name: enteredByName,
            can_edit: ctx.canWrite,
            can_see_figures: ctx.canSeeFigures,
            read_only_reason: ctx.readOnlyReason,
            threshold,
            variance: ctx.canSeeFigures && ctx.sale
                ? computeSalesVariance({
                    cash_sales: Number(ctx.sale.cash_sales ?? 0),
                    safe_drop_total: Number(ctx.sale.safe_drop_total ?? 0),
                    safe_drop_slip_total: ctx.sale.safe_drop_slip_total === null ? null : Number(ctx.sale.safe_drop_slip_total),
                }, threshold)
                : null,
        });
    } catch (err) {
        console.error('Fetch sales task error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PUT /api/shift/[id]/checklist/[itemId]/sales
 *
 * Submit (or resubmit) the figures. Body: the docket figures, the identity
 * fields, image_path from …/sales/extract, safe_drop_slip_total, and the
 * extraction metadata. Completes the task.
 */
export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string; itemId: string }> }
) {
    try {
        const authUser = await requireAnyPermission(['checklists', 'shifts'], 'write', 'owner', 'manager', 'supervisor', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id, itemId } = await params;
        const ctx = await loadSalesTaskContext(authUser, id, itemId);
        if (!ctx) return errorResponse('Task not found', 404);
        if (!ctx.canWrite) return errorResponse(ctx.readOnlyReason || 'This sales entry cannot be changed.', 403);

        const body = await request.json();
        const admin = createAdminClient();
        const previous = ctx.sale;

        // The photo is the evidence the task asks for. It must be one this
        // business uploaded — a path is only a string, so prove the prefix.
        const imagePath = typeof body.image_path === 'string' ? body.image_path.trim() : '';
        if (!imagePath) return errorResponse('Upload a photo of the end-of-shift docket first.', 400);
        if (!imagePath.startsWith(`${authUser.business_id}/`) || imagePath.includes('..')) {
            return errorResponse('That photo does not belong to this business.', 400);
        }

        for (const key of ['cash_sales', 'eftpos_sales', 'safe_drop_total'] as const) {
            const raw = body[key];
            if (raw === undefined || raw === null || raw === '' || !Number.isFinite(Number(raw))) {
                const label = key === 'cash_sales' ? 'Cash sales' : key === 'eftpos_sales' ? 'EFTPOS sales' : 'Safe drop';
                return errorResponse(`${label} is required — type 0 if there was none.`, 400);
            }
        }

        const figures = readFigures(body);
        const slipRaw = body.safe_drop_slip_total;
        const safeDropSlipTotal = slipRaw === undefined || slipRaw === null || slipRaw === '' || !Number.isFinite(Number(slipRaw))
            ? null
            : Number(slipRaw);

        const tradingDate = isDateKey(body.trading_date) ? body.trading_date : ctx.shift.shift_date;
        const threshold = await getSalesVarianceThreshold(admin, authUser.business_id);
        const variance = computeSalesVariance(
            { cash_sales: figures.cash_sales, safe_drop_total: figures.safe_drop_total, safe_drop_slip_total: safeDropSlipTotal },
            threshold,
        );
        const reconciliation = reconcileShift(figures);

        const identity: Record<string, string | null> = {};
        for (const key of IDENTITY_KEYS) {
            const v = body[key];
            identity[key] = typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : null;
        }
        const employeeName = [authUser.first_name, authUser.last_name].filter(Boolean).join(' ') || 'Staff';

        const now = new Date().toISOString();
        const payload = {
            business_id: authUser.business_id,
            trading_date: tradingDate,
            register_number: identity.register_number,
            shift_number: body.shift_number === undefined || body.shift_number === null || body.shift_number === '' || !Number.isFinite(Number(body.shift_number))
                ? null
                : Math.trunc(Number(body.shift_number)),
            shift_identifier: identity.shift_identifier,
            receipt_number: identity.receipt_number,
            // NOT NULL: the docket's own label, else the person who ran the drawer.
            operator_label: identity.operator_label || employeeName,
            ...figures,
            source: 'image' as const,
            image_bucket: 'sales-dockets',
            image_path: imagePath,
            extraction_model: typeof body.extraction_model === 'string' ? body.extraction_model.slice(0, 120) : null,
            extraction_payload: body.extraction_payload ?? null,
            extraction_confidence: body.extraction_confidence ?? null,
            notes: typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim().slice(0, 1000) : null,
            reviewed_by: authUser.user_id,
            reviewed_at: now,
            shift_id: ctx.shift.shift_id,
            checklist_item_id: itemId,
            entered_by: authUser.user_id,
            entered_by_employee_id: ctx.shift.employee_id,
            safe_drop_slip_total: safeDropSlipTotal,
            drawer_variance: variance.drawer_variance,
            variance_flagged: variance.flagged,
        };

        const write = previous
            ? admin
                .from('ShiftSale')
                .update({ ...payload, updated_at: now, edit_count: (previous.edit_count ?? 0) + 1 })
                .eq('shift_sale_id', previous.shift_sale_id)
                .select()
                .single()
            : admin
                .from('ShiftSale')
                .insert({ ...payload, submitted_at: now })
                .select()
                .single();

        const { data: sale, error } = await write;
        if (error) {
            if (error.code === '23505') {
                return errorResponse(
                    `This docket (shift ${payload.shift_number ?? ''} on ${payload.register_number ?? 'this register'}) has already been recorded. Check the photo is today's docket.`,
                    409,
                );
            }
            return errorResponse(error.message, 400);
        }

        // Complete the task — only ever here, never by a tick.
        const { error: itemError } = await admin
            .from('ShiftChecklistItem')
            .update({
                status: 'done',
                reason: null,
                completed_by: authUser.user_id,
                completed_at: now,
                shift_sale_id: sale.shift_sale_id,
                updated_at: now,
            })
            .eq('checklist_item_id', itemId)
            .eq('shift_id', id);
        if (itemError) console.error('[sales-entry] Task completion failed:', itemError.message);

        // A replaced photo is not evidence of anything any more.
        if (previous?.image_path && previous.image_path !== imagePath) {
            deleteFile('sales-dockets', previous.image_path).catch((e) =>
                console.warn('[sales-entry] Old docket photo not removed:', e?.message));
        }

        await syncDailySalesForDates(admin, authUser.business_id, [tradingDate, previous?.trading_date]);

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'ShiftSale',
            recordId: sale.shift_sale_id,
            action: previous ? 'UPDATE' : 'INSERT',
            changedBy: authUser.user_id,
            beforeValue: previous ? publicSale(previous, true) : undefined,
            afterValue: publicSale(sale, true),
            reason: previous ? 'Sales Entry task resubmitted' : 'Sales Entry task submitted',
        });

        // Tell the owner once per distinct finding: a resubmission with the same
        // variance is not news, a new or changed one is.
        const varianceChanged = !previous
            || !previous.variance_flagged
            || Number(previous.drawer_variance) !== variance.drawer_variance
            || Number(previous.safe_drop_slip_total ?? NaN) !== Number(safeDropSlipTotal ?? NaN);
        if (variance.flagged && varianceChanged) {
            notifyOwnersOfSalesVariance({
                businessId: authUser.business_id,
                actorUserId: authUser.user_id,
                employeeName,
                shiftId: ctx.shift.shift_id,
                tradingDate,
                operatorLabel: identity.operator_label,
                variance,
            }).catch((e) => console.error('[sales-entry] Variance notification failed:', e));
        }

        return successResponse(
            { sale: publicSale(sale, true), variance, reconciliation },
            variance.flagged
                ? 'Sales submitted. The safe drop does not match cash sales — the owner has been told.'
                : previous ? 'Sales updated.' : 'Sales submitted.',
            previous ? 200 : 201,
        );
    } catch (err) {
        console.error('Submit sales task error:', err);
        return errorResponse('Internal server error', 500);
    }
}
