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
import { checkClerkSafeDrop, clerkFiguresFromRow, type ClerkSafeDropCheck, type SalesVariance } from '@/lib/sales-entry';
import { approvalStatusOf } from '@/lib/sales-approval';
import {
    isOwnerUser,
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

/** Every submit (and every fix after a rejection) waits for the owner again (054). */
const PENDING_APPROVAL = {
    approval_status: 'pending',
    approval_decided_by: null,
    approval_decided_at: null,
    rejection_reason: null,
} as const;

/** Drops the columns an older database does not have (052 image_paths, 054 approval). */
function withoutMissingColumns(row: Record<string, unknown>, message: string | undefined): Record<string, unknown> {
    const out = { ...row };
    // Before migration 056: an employee's login is not a "User" row.
    if (/(reviewed_by|entered_by)_fkey/.test(message || '')) {
        out.reviewed_by = null;
        out.entered_by = null;
    }
    if (/image_paths/.test(message || '')) delete out.image_paths;
    if (/approval_|rejection_reason/.test(message || '')) {
        for (const k of Object.keys(PENDING_APPROVAL)) delete out[k];
    }
    return out;
}

/**
 * Writes a ShiftSale row; on a database missing 052 or 054 columns, drops
 * them and tries again, and before 056 clears an employee's login out of the
 * "User"-only columns (at most once per problem).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function writeAdapting(write: (row: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }>, row: Record<string, unknown>) {
    let current = row;
    let result = await write(current);
    for (let i = 0; i < 3 && result.error && /image_paths|approval_|rejection_reason|(reviewed_by|entered_by)_fkey/.test(result.error.message || ''); i++) {
        current = withoutMissingColumns(current, result.error.message);
        result = await write(current);
    }
    return result;
}

/** A sent money field: a number, or null when left blank. */
function moneyOrNull(raw: unknown): number | null {
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

type ClerkCheck = ClerkSafeDropCheck & { pos: number | null; drop: number | null };

/** "Mismatch warning for Clerk 2: safe drop was short by $3.00 (…)." */
function mismatchSentence(c: ClerkCheck): string {
    const d = Math.abs(c.difference ?? 0).toFixed(2);
    return `Mismatch warning for ${c.operator_label}: safe drop was ${(c.difference ?? 0) > 0 ? 'short' : 'over'} by $${d} (POS cash $${(c.pos ?? 0).toFixed(2)}, safe drop $${(c.drop ?? 0).toFixed(2)}).`;
}

/** The per-clerk checks folded into the one variance the summary card shows. */
function overallVariance(checks: ClerkCheck[]): SalesVariance {
    const worst = [...checks].sort((a, b) => Math.abs(b.difference ?? 0) - Math.abs(a.difference ?? 0))[0];
    const flagged = checks.filter((c) => c.flagged);
    return {
        drawer_variance: worst?.difference ?? 0,
        slip_difference: null,
        flagged: flagged.length > 0,
        reasons: flagged.map(mismatchSentence),
    };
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
        approval_status: approvalStatusOf(sale),
        approval_decided_at: sale.approval_decided_at ?? null,
        rejection_reason: sale.rejection_reason ?? null,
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

        let decidedByName: string | null = null;
        if (ctx.sale?.approval_decided_by) {
            const { data: decider } = await admin
                .from('User')
                .select('first_name, last_name')
                .eq('user_id', ctx.sale.approval_decided_by)
                .maybeSingle();
            decidedByName = decider ? [decider.first_name, decider.last_name].filter(Boolean).join(' ') || null : null;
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

        const threshold = await getSalesVarianceThreshold(admin, authUser.business_id);
        const checks: ClerkCheck[] = allSales.map((s) => {
            const { pos_cash_sales, safe_drop_total } = clerkFiguresFromRow(s);
            return {
                ...checkClerkSafeDrop({ operator_label: s.operator_label || 'Clerk', pos_cash_sales, safe_drop_total }, threshold),
                pos: pos_cash_sales,
                drop: safe_drop_total,
            };
        });

        const clerks = allSales.map((s, i) => ({
            shift_sale_id: s.shift_sale_id,
            operator_label: s.operator_label || '',
            // Counted cash: the safe drop when there was one.
            cash_sales: s.cash_sales !== null && s.cash_sales !== undefined ? String(s.cash_sales) : '',
            pos_cash_sales: checks[i].pos === null ? '' : String(checks[i].pos),
            safe_drop_total: checks[i].drop === null ? '' : String(checks[i].drop),
            difference: checks[i].difference,
            mismatch: checks[i].flagged,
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

        return successResponse({
            item: ctx.item,
            sale: publicSale(ctx.sale, ctx.canSeeFigures),
            clerks,
            image_url: imageUrls[0] ?? null,
            image_urls: imageUrls,
            // Each saved photo with its path, so the editor can remove one and keep the rest.
            image_photos: photos,
            entered_by_name: enteredByName,
            // The person behind the entry, for the owner's approval view.
            entered_by_employee_id: ctx.sale?.entered_by_employee_id ?? ctx.shift.employee_id ?? null,
            shift: {
                shift_id: ctx.shift.shift_id,
                shift_date: ctx.shift.shift_date,
                start_time: ctx.shift.start_time,
                end_time: ctx.shift.end_time,
            },
            approval: ctx.sale
                ? {
                    status: approvalStatusOf(ctx.sale),
                    decided_at: ctx.sale.approval_decided_at ?? null,
                    decided_by_name: decidedByName,
                    rejection_reason: ctx.sale.rejection_reason ?? null,
                }
                : null,
            // Only the owner approves or rejects, and only an entry still waiting.
            can_decide: isOwnerUser(authUser) && !!ctx.sale && approvalStatusOf(ctx.sale) === 'pending',
            can_edit: ctx.canWrite,
            can_see_figures: ctx.canSeeFigures,
            read_only_reason: ctx.readOnlyReason,
            threshold,
            variance: ctx.canSeeFigures && ctx.sale ? overallVariance(checks) : null,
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
            /** Counted cash, from older clients: read as the POS cash when pos_cash_sales is absent. */
            cash_sales?: unknown;
            /** POS CASH Sales as printed. */
            pos_cash_sales?: unknown;
            /** Less SAFE DROP: the cash picked up from this clerk. */
            safe_drop_total?: unknown;
            eftpos_sales?: unknown;
            notes?: string | null;
        }
        const posOf = (c: RawClerk) => (c.pos_cash_sales !== undefined ? c.pos_cash_sales : c.cash_sales);
        const filled = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== '';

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
            const cash = filled(posOf(c)) || filled(c.safe_drop_total);
            const eftpos = filled(c.eftpos_sales);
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
            const hasTender = filled(posOf(c)) || filled(c.safe_drop_total) || filled(c.eftpos_sales);
            if (!hasTender) {
                return errorResponse(`Enter cash sales, card sales, or both for ${label}.`, 400);
            }
        }

        // Per clerk: the SAFE DROP is the cash actually picked up, so it is what
        // counts as cash sales; the POS CASH Sales line is kept only to check it.
        const threshold = await getSalesVarianceThreshold(admin, authUser.business_id);
        const perClerk = clerks.map((c) => {
            const pos = moneyOrNull(posOf(c));
            const drop = moneyOrNull(c.safe_drop_total);
            const check: ClerkCheck = {
                ...checkClerkSafeDrop({ operator_label: (c.operator_label || '').trim(), pos_cash_sales: pos, safe_drop_total: drop }, threshold),
                pos,
                drop,
            };
            const figures = readFigures({
                cash_sales: pos === null && drop === null ? null : check.counted_cash,
                eftpos_sales: c.eftpos_sales,
                safe_drop_total: drop,
            });
            return {
                check,
                figures,
                safeDrop: {
                    drawer_variance: check.difference,
                    variance_flagged: check.flagged,
                },
            };
        });

        const firstClerk = clerks[0];
        const figures = perClerk[0].figures;

        const tradingDate = ctx.shift.shift_date || (isDateKey(body.trading_date) ? body.trading_date : new Date().toISOString().slice(0, 10));
        const employeeName = [authUser.first_name, authUser.last_name].filter(Boolean).join(' ') || 'Staff';

        // Who entered it. reviewed_by / entered_by pointed at "User" rows, which
        // plain employees do not have, and every staff submit failed with
        // ShiftSale_reviewed_by_fkey. Migration 056 points them at auth.users;
        // until it is run, writeAdapting retries with both null and the person
        // is named by entered_by_employee_id (always set).
        const userRef: string | null = authUser.user_id;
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
            reviewed_by: userRef,
            reviewed_at: now,
            shift_id: ctx.shift.shift_id,
            checklist_item_id: itemId,
            entered_by: userRef,
            entered_by_employee_id: ctx.shift.employee_id,
            safe_drop_slip_total: null,
            ...perClerk[0].safeDrop,
            ...PENDING_APPROVAL,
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

        const { data: sale, error } = await writeAdapting(writeSale, primaryPayload);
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
            const extraFigures = perClerk[idx + 1].figures;
            const extraPayload = {
                business_id: authUser.business_id,
                trading_date: tradingDate,
                register_number: null,
                shift_number: null,
                shift_identifier: null,
                receipt_number: null,
                operator_label: (extra.operator_label || '').trim() || `Clerk ${idx + 2}`,
                ...extraFigures,
                ...perClerk[idx + 1].safeDrop,
                ...PENDING_APPROVAL,
                source: hasPhotos ? ('image' as const) : ('manual' as const),
                image_bucket: hasPhotos ? 'sales-dockets' : null,
                image_path: imagePath,
                image_paths: hasPhotos ? imagePaths : [],
                notes: typeof extra.notes === 'string' && extra.notes.trim() ? extra.notes.trim().slice(0, 1000) : null,
                reviewed_by: userRef,
                reviewed_at: now,
                shift_id: ctx.shift.shift_id,
                checklist_item_id: null,
                entered_by: userRef,
                entered_by_employee_id: ctx.shift.employee_id,
            };

            const existingId = extra.shift_sale_id && siblingIds.includes(extra.shift_sale_id)
                ? extra.shift_sale_id
                : (idx < siblingIds.length ? siblingIds[idx] : null);

            const writeSibling = (row: Record<string, unknown>) => existingId
                ? admin
                    .from('ShiftSale')
                    .update({ ...row, updated_at: now })
                    .eq('shift_sale_id', existingId)
                    .select('shift_sale_id')
                    .single()
                : admin
                    .from('ShiftSale')
                    .insert({ ...row, submitted_at: now })
                    .select('shift_sale_id')
                    .single();
            const { data: written, error: siblingError } = await writeAdapting(writeSibling, extraPayload);
            if (siblingError) console.error('[sales-entry] Clerk row not saved:', siblingError.message);
            const savedId = existingId ?? written?.shift_sale_id;
            if (savedId) keptSiblingIds.push(savedId);
        }

        const toDelete = siblingIds.filter((sid) => !keptSiblingIds.includes(sid));
        if (toDelete.length > 0) {
            await admin
                .from('ShiftSale')
                .delete()
                .in('shift_sale_id', toDelete);
        }

        // Complete the task — only ever here, never by a tick. Tried twice: a
        // failure here once left the person told "you can clock out" while the
        // task still read pending. The clock-out gate also trusts the saved
        // sale and repairs the status (validateClockOutSales), so a failure
        // that survives both tries can no longer block a clock-out.
        const completeTask = () => admin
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
        let { error: itemError } = await completeTask();
        if (itemError) ({ error: itemError } = await completeTask());
        if (itemError) console.error('[sales-entry] Task completion failed twice:', itemError.message);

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

        const checks = perClerk.map((c) => c.check);
        const variance = overallVariance(checks);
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
                clerks: perClerk.map((c) => ({
                    operator_label: c.check.operator_label,
                    cash_sales: c.figures.cash_sales,
                    eftpos_sales: c.figures.eftpos_sales,
                    flagged: c.check.flagged,
                    warning: c.check.flagged ? mismatchSentence(c.check) : null,
                })),
                resubmitted: !!previous,
            });
        } catch (e) {
            console.error('[sales-entry] Owner notification failed:', e);
        }

        return successResponse(
            { sale: publicSale(sale, true), variance, reconciliation },
            variance.flagged
                ? `Sales submitted. ${variance.reasons.join(' ')} The owner has been told.`
                : previous ? 'Sales updated.' : 'Sales submitted.',
            previous ? 200 : 201,
        );
    } catch (err) {
        console.error('Submit sales task error:', err);
        return errorResponse('Internal server error', 500);
    }
}
