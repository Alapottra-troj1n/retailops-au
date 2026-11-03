import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAnyPermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { createSignedUrl, deleteFile } from '@/lib/storage';
import { syncDailySalesForDates } from '@/lib/sales-rollup';
import { readFigures, reconcileShift } from '@/lib/sales-engine';
import { isDateKey } from '@/lib/utils/docket';
import { MAX_DOCKET_PHOTOS } from '@/lib/receipt-extract';
import { computeSalesVariance } from '@/lib/sales-entry';
import {
    getSalesVarianceThreshold,
    loadSalesTaskContext,
    notifyOwnersOfSalesSubmission,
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

/** Every photo of an entry: image_paths (migration 052), else the single image_path. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function photoPaths(sale: Record<string, any> | null | undefined): string[] {
    if (!sale) return [];
    if (Array.isArray(sale.image_paths) && sale.image_paths.length > 0) return sale.image_paths.filter(Boolean);
    return sale.image_path ? [sale.image_path] : [];
}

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

        if (!enteredByName && ctx.shift.employee_id) {
            const { data: emp } = await admin
                .from('Employee')
                .select('first_name, last_name')
                .eq('business_id', authUser.business_id)
                .eq('employee_id', ctx.shift.employee_id)
                .maybeSingle();
            if (emp) {
                enteredByName = [emp.first_name, emp.last_name].filter(Boolean).join(' ') || null;
            }
        }

        const { data: siblingSales } = await admin
            .from('ShiftSale')
            .select('*')
            .eq('shift_id', id)
            .is('checklist_item_id', null)
            .order('created_at', { ascending: true });

        const allSales = [
            ...(ctx.sale ? [ctx.sale] : []),
            ...(siblingSales ?? []),
        ];

        const clerks = allSales.map((s) => ({
            shift_sale_id: s.shift_sale_id,
            operator_label: s.operator_label || '',
            cash_sales: s.cash_sales !== null && s.cash_sales !== undefined ? String(s.cash_sales) : '',
            eftpos_sales: s.eftpos_sales !== null && s.eftpos_sales !== undefined ? String(s.eftpos_sales) : '',
            notes: s.notes || '',
            entered_by_name: enteredByName,
            entered_at: s.submitted_at || s.created_at,
        }));

        // 30-minute links: a drawer stays open while the owner reads. Purged by the
        // 30-day cleanup, or never uploaded: that photo is skipped
        // and the figures stand on their own.
        const photos = ctx.canSeeFigures
            ? await Promise.all(photoPaths(ctx.sale).map(async (path) => ({
                path,
                url: await createSignedUrl('sales-dockets', path, 30 * 60).catch(() => null),
            })))
            : [];
        const imageUrls = photos.map((p) => p.url).filter((u): u is string => !!u);

        const threshold = await getSalesVarianceThreshold(admin, authUser.business_id);

        return successResponse({
            item: ctx.item,
            sale: publicSale(ctx.sale, ctx.canSeeFigures),
            clerks,
            image_url: imageUrls[0] ?? null,
            image_urls: imageUrls,
            // Each saved photo with its path, so the editor can remove one and keep the rest.
            image_photos: photos,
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

        // Photos are OPTIONAL. If provided, validate them:
        const sentPaths: unknown[] = Array.isArray(body.image_paths) && body.image_paths.length > 0
            ? body.image_paths
            : body.image_path ? [body.image_path] : [];
        const imagePaths = sentPaths
            .map((p) => (typeof p === 'string' ? p.trim() : ''))
            .filter(Boolean);
        if (imagePaths.length > MAX_DOCKET_PHOTOS) return errorResponse(`Up to ${MAX_DOCKET_PHOTOS} photos per entry.`, 400);
        if (imagePaths.some((p) => !p.startsWith(`${authUser.business_id}/`) || p.includes('..'))) {
            return errorResponse('That photo does not belong to this business.', 400);
        }
        const hasPhotos = imagePaths.length > 0;
        const imagePath = hasPhotos ? imagePaths[0] : null;

        // Parse clerks: support body.clerks (array) or top-level single clerk fields
        interface RawClerk {
            shift_sale_id?: string;
            operator_label?: string;
            cash_sales?: unknown;
            eftpos_sales?: unknown;
            notes?: string | null;
        }

        const rawClerks: RawClerk[] = Array.isArray(body.clerks) && body.clerks.length > 0
            ? body.clerks
            : [{
                operator_label: body.operator_label,
                cash_sales: body.cash_sales,
                eftpos_sales: body.eftpos_sales,
                notes: body.notes,
            }];

        // Filter blank rows
        const clerks = rawClerks.filter((c) => {
            const label = (c.operator_label ?? '').trim();
            const cash = c.cash_sales !== undefined && c.cash_sales !== null && String(c.cash_sales).trim() !== '';
            const eftpos = c.eftpos_sales !== undefined && c.eftpos_sales !== null && String(c.eftpos_sales).trim() !== '';
            const notes = (c.notes ?? '').trim();
            return label !== '' || cash || eftpos || notes !== '';
        });

        if (clerks.length === 0) {
            return errorResponse('Enter clerk sales figures before submitting.', 400);
        }

        // Default empty clerk names to Clerk 1, Clerk 2, etc.
        for (const [idx, c] of clerks.entries()) {
            if (!c.operator_label || !c.operator_label.trim()) {
                c.operator_label = `Clerk ${idx + 1}`;
            }
        }

        for (const c of clerks) {
            const label = (c.operator_label ?? '').trim();
            const hasTender =
                (c.cash_sales !== undefined && c.cash_sales !== null && String(c.cash_sales).trim() !== '') ||
                (c.eftpos_sales !== undefined && c.eftpos_sales !== null && String(c.eftpos_sales).trim() !== '');
            if (!hasTender) {
                return errorResponse(`Enter cash sales, card sales, or both for ${label}.`, 400);
            }
        }

        const firstClerk = clerks[0];
        const figures = readFigures({
            cash_sales: firstClerk.cash_sales,
            eftpos_sales: firstClerk.eftpos_sales,
        });

        const tradingDate = ctx.shift.shift_date || (isDateKey(body.trading_date) ? body.trading_date : new Date().toISOString().slice(0, 10));
        const employeeName = [authUser.first_name, authUser.last_name].filter(Boolean).join(' ') || 'Staff';
        const operatorLabel = (firstClerk.operator_label || '').trim() || 'Clerk 1';

        const now = new Date().toISOString();
        const primaryPayload = {
            business_id: authUser.business_id,
            trading_date: tradingDate,
            register_number: null,
            shift_number: null,
            shift_identifier: null,
            receipt_number: null,
            operator_label: operatorLabel,
            ...figures,
            source: hasPhotos ? ('image' as const) : ('manual' as const),
            image_bucket: hasPhotos ? 'sales-dockets' : null,
            image_path: imagePath,
            image_paths: hasPhotos ? imagePaths : [],
            extraction_model: hasPhotos && typeof body.extraction_model === 'string' ? body.extraction_model.slice(0, 120) : null,
            extraction_payload: hasPhotos ? (body.extraction_payload ?? null) : null,
            extraction_confidence: hasPhotos ? (body.extraction_confidence ?? null) : null,
            notes: typeof firstClerk.notes === 'string' && firstClerk.notes.trim() ? firstClerk.notes.trim().slice(0, 1000) : null,
            reviewed_by: authUser.user_id,
            reviewed_at: now,
            shift_id: ctx.shift.shift_id,
            checklist_item_id: itemId,
            entered_by: authUser.user_id,
            entered_by_employee_id: ctx.shift.employee_id,
            safe_drop_slip_total: null,
            drawer_variance: null,
            variance_flagged: false,
        };

        const writeSale = (row: Record<string, unknown>) => previous
            ? admin
                .from('ShiftSale')
                .update({ ...row, updated_at: now, edit_count: (previous.edit_count ?? 0) + 1 })
                .eq('shift_sale_id', previous.shift_sale_id)
                .select()
                .single()
            : admin
                .from('ShiftSale')
                .insert({ ...row, submitted_at: now })
                .select()
                .single();

        let { data: sale, error } = await writeSale(primaryPayload);
        if (error && /image_paths/.test(error.message || '')) {
            const single: Record<string, unknown> = { ...primaryPayload };
            delete single.image_paths;
            ({ data: sale, error } = await writeSale(single));
        }
        if (error) {
            return errorResponse(error.message, 400);
        }

        // Secondary clerks (if more than 1 clerk)
        const { data: existingSiblings } = await admin
            .from('ShiftSale')
            .select('shift_sale_id')
            .eq('shift_id', ctx.shift.shift_id)
            .is('checklist_item_id', null);

        const siblingIds = (existingSiblings ?? []).map((s) => s.shift_sale_id);
        const keptSiblingIds: string[] = [];

        for (const [idx, extra] of clerks.slice(1).entries()) {
            const extraFigures = readFigures({
                cash_sales: extra.cash_sales,
                eftpos_sales: extra.eftpos_sales,
            });
            const extraPayload = {
                business_id: authUser.business_id,
                trading_date: tradingDate,
                register_number: null,
                shift_number: null,
                shift_identifier: null,
                receipt_number: null,
                operator_label: (extra.operator_label || '').trim() || `Clerk ${idx + 2}`,
                ...extraFigures,
                source: hasPhotos ? ('image' as const) : ('manual' as const),
                image_bucket: hasPhotos ? 'sales-dockets' : null,
                image_path: imagePath,
                image_paths: hasPhotos ? imagePaths : [],
                notes: typeof extra.notes === 'string' && extra.notes.trim() ? extra.notes.trim().slice(0, 1000) : null,
                reviewed_by: authUser.user_id,
                reviewed_at: now,
                shift_id: ctx.shift.shift_id,
                checklist_item_id: null,
                entered_by: authUser.user_id,
                entered_by_employee_id: ctx.shift.employee_id,
            };

            const existingId = extra.shift_sale_id && siblingIds.includes(extra.shift_sale_id)
                ? extra.shift_sale_id
                : (idx < siblingIds.length ? siblingIds[idx] : null);

            if (existingId) {
                await admin
                    .from('ShiftSale')
                    .update({ ...extraPayload, updated_at: now })
                    .eq('shift_sale_id', existingId);
                keptSiblingIds.push(existingId);
            } else {
                const { data: newSibling } = await admin
                    .from('ShiftSale')
                    .insert({ ...extraPayload, submitted_at: now })
                    .select('shift_sale_id')
                    .single();
                if (newSibling) keptSiblingIds.push(newSibling.shift_sale_id);
            }
        }

        const toDelete = siblingIds.filter((sid) => !keptSiblingIds.includes(sid));
        if (toDelete.length > 0) {
            await admin
                .from('ShiftSale')
                .delete()
                .in('shift_sale_id', toDelete);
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
        const replaced = photoPaths(previous).filter((p) => !imagePaths.includes(p));
        await Promise.all(replaced.map((p) => deleteFile('sales-dockets', p).catch((e) =>
            console.warn('[sales-entry] Old docket photo not removed:', e?.message))));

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

        const threshold = await getSalesVarianceThreshold(admin, authUser.business_id);
        const variance = computeSalesVariance(
            { cash_sales: figures.cash_sales, safe_drop_total: 0, safe_drop_slip_total: null },
            threshold,
        );
        const reconciliation = reconcileShift(figures);

        // The owner hears about every submit and every edit. Awaited: an
        // unawaited send can be frozen on Vercel once the response goes out,
        // and a failed send must never fail the submission itself.
        try {
            await notifyOwnersOfSalesSubmission({
                businessId: authUser.business_id,
                actorUserId: authUser.user_id,
                employeeName,
                shiftId: ctx.shift.shift_id,
                tradingDate,
                operatorLabel,
                cashSales: figures.cash_sales,
                eftposSales: figures.eftpos_sales,
                variance,
                resubmitted: !!previous,
            });
        } catch (e) {
            console.error('[sales-entry] Owner notification failed:', e);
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
