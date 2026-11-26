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
import { checkClerkSafeDrop, clerkFiguresFromRow, normaliseDefaultClerks, type ClerkSafeDropCheck, type SalesVariance } from '@/lib/sales-entry';
import { approvalStatusOf, entryApprovalStatus, salesTaskProgress } from '@/lib/sales-approval';
import {
    canDecideSales,
    getSalesVarianceThreshold,
    loadSalesTaskContext,
    notifyOwnersOfSalesSubmission,
    syncSalesTaskStatus,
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

        // Every clerk on the shift, clerk 1 first; each approved on its own.
        const allSales = ctx.rows;
        const sentBack = allSales.find((r) => approvalStatusOf(r) === 'rejected') ?? null;
        // The decision the person most needs to see: a send-back, else the latest.
        const decisive = sentBack ?? [...allSales]
            .filter((r) => r.approval_decided_at)
            .sort((a, b) => String(b.approval_decided_at).localeCompare(String(a.approval_decided_at)))[0] ?? ctx.sale;

        let decidedByName: string | null = null;
        if (decisive?.approval_decided_by) {
            const { data: decider } = await admin
                .from('User')
                .select('first_name, last_name')
                .eq('user_id', decisive.approval_decided_by)
                .maybeSingle();
            decidedByName = decider ? [decider.first_name, decider.last_name].filter(Boolean).join(' ') || null : null;
            // A Sales full-access employee may decide (2026-11-20); plain
            // employees have no "User" row, so read their Employee name.
            if (!decidedByName) {
                const { data: emp } = await admin
                    .from('Employee')
                    .select('first_name, last_name')
                    .eq('business_id', authUser.business_id)
                    .eq('user_id', decisive.approval_decided_by)
                    .maybeSingle();
                decidedByName = emp ? [emp.first_name, emp.last_name].filter(Boolean).join(' ') || null : null;
            }
        }

        // How many clerk rows the form opens with (migration 057; 2 before it).
        const { data: biz } = await admin
            .from('Business')
            .select('sales_entry_default_clerks')
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        const defaultClerks = normaliseDefaultClerks((biz as { sales_entry_default_clerks?: number } | null)?.sales_entry_default_clerks);

        // A clerk the person may still change: any, until clock-out (an approved
        // one goes back to the owner if changed); after it, only one sent back.
        const clerkOpen = (r: Record<string, unknown>) =>
            ctx.canWrite && (ctx.onlyRejected ? approvalStatusOf(r) === 'rejected' : true);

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
            approval_status: approvalStatusOf(s),
            approval_decided_at: s.approval_decided_at ?? null,
            rejection_reason: s.rejection_reason ?? null,
            // The owner corrected this clerk's figures (migration 061).
            corrected_at: s.corrected_at ?? null,
            corrected_from: s.corrected_from ?? null,
            can_edit: clerkOpen(s),
            // For the owner's full edit: a save is refused if the row changed since.
            updated_at: s.updated_at ?? null,
        }));

        // 30-minute links: a drawer stays open while the owner reads. Purged by the
        // 30-day cleanup, or never uploaded: that photo is skipped
        // and the figures stand on their own.
        // Every photo on the entry, once. A photo that belongs only to clerks
        // already approved is locked: it is their evidence and stays.
        const openPhotoPaths = new Set(allSales.filter(clerkOpen).flatMap((r) => photoPaths(r)));
        const everyPath = Array.from(new Set(allSales.flatMap((r) => photoPaths(r))));
        const photos = ctx.canSeeFigures
            ? await Promise.all(everyPath.map(async (path) => ({
                path,
                url: await createSignedUrl('sales-dockets', path, 30 * 60).catch(() => null),
                locked: !openPhotoPaths.has(path),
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
                    status: entryApprovalStatus(allSales) ?? 'pending',
                    decided_at: decisive?.approval_decided_at ?? null,
                    decided_by_name: decidedByName,
                    rejection_reason: sentBack?.rejection_reason ?? null,
                    waiting: allSales.filter((r) => approvalStatusOf(r) === 'pending').length,
                    approved: allSales.filter((r) => approvalStatusOf(r) === 'approved').length,
                    rejected: allSales.filter((r) => approvalStatusOf(r) === 'rejected').length,
                }
                : null,
            // Only the owner decides, and only clerks still waiting.
            can_decide: canDecideSales(authUser) && allSales.some((r) => approvalStatusOf(r) === 'pending'),
            can_edit: ctx.canWrite,
            // The owner or Sales Full access may open the full edit (…/sales/review).
            can_review: canDecideSales(authUser) && allSales.length > 0,
            // After clock-out only the clerks sent back can change; none can be added.
            only_rejected: ctx.onlyRejected,
            default_clerks: defaultClerks,
            // Where the task stands: clerks still to enter, waiting, approved; done.
            progress: salesTaskProgress(allSales, defaultClerks),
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

        const tradingDate = ctx.shift.shift_date || (isDateKey(body.trading_date) ? body.trading_date : new Date().toISOString().slice(0, 10));
        const employeeName = [authUser.first_name, authUser.last_name].filter(Boolean).join(' ') || 'Staff';

        // Who entered it. Migration 056 points entered_by / reviewed_by at
        // auth.users; before it, writeAdapting retries with both null and the
        // person is named by entered_by_employee_id (always set).
        const userRef: string | null = authUser.user_id;
        const now = new Date().toISOString();

        /*
         * Each clerk is its own row and is approved on its own (2026-11-07), so
         * rows are matched by id, never by position:
         *   - until clock-out every clerk can be changed or removed, approved
         *     ones included (no lock): an approved clerk sent back unchanged
         *     stays approved; a changed one goes back to the owner (pending),
         *     so the owner never approved figures other than those counted;
         *   - a clerk without an id is new (the next register, closed later);
         *   - a clerk that is no longer sent was removed;
         *   - after clock-out, only the clerks the owner sent back may change.
         * The task's own row (checklist_item_id) is always clerk 1 of the entry
         * and is never deleted while the task points at it.
         */
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        type Row = Record<string, any>;
        const existing: Row[] = ctx.rows;
        const byId = new Map(existing.map((r) => [r.shift_sale_id as string, r]));
        const primary: Row | null = existing.find((r) => r.checklist_item_id === itemId) ?? null;
        const isOpen = (r: Row) => (ctx.onlyRejected ? approvalStatusOf(r) === 'rejected' : true);

        // Is what was sent for an approved clerk exactly what the owner approved?
        const same = (a: unknown, b: unknown) => {
            const n = (v: unknown) => (v === null || v === undefined || v === '' ? null : Math.round(Number(v) * 100) / 100);
            return n(a) === n(b);
        };
        const unchanged = (row: Row, index: number) => {
            const c = clerks[index];
            const f = perClerk[index].figures as unknown as Record<string, unknown>;
            const label = (c.operator_label || '').trim() || `Clerk ${index + 1}`;
            const notes = typeof c.notes === 'string' && c.notes.trim() ? c.notes.trim().slice(0, 1000) : null;
            return label === (row.operator_label ?? '')
                && same(f.cash_sales, row.cash_sales)
                && same(f.eftpos_sales, row.eftpos_sales)
                // No safe drop is saved as 0: blank and 0 are the same here.
                && same(f.safe_drop_total ?? 0, row.safe_drop_total ?? 0)
                && same(perClerk[index].safeDrop.drawer_variance, row.drawer_variance)
                && (notes ?? null) === (row.notes ?? null)
                && photoPaths(row).every((p) => imagePaths.includes(p));
        };

        const plans: Array<{ index: number; target: Row | null }> = [];
        const sentIds = new Set<string>();
        // Approved clerks sent back unchanged: left as they are (their photos too).
        const keptApproved: Row[] = [];
        for (const [index, c] of clerks.entries()) {
            const row = c.shift_sale_id ? byId.get(c.shift_sale_id) : undefined;
            if (row && !isOpen(row)) { sentIds.add(row.shift_sale_id); continue; }
            if (row && approvalStatusOf(row) === 'approved' && unchanged(row, index)) {
                sentIds.add(row.shift_sale_id);
                keptApproved.push(row);
                continue;
            }
            if (row) { sentIds.add(row.shift_sale_id); plans.push({ index, target: row }); continue; }
            if (ctx.onlyRejected) {
                return errorResponse('After clock-out you can only fix the clerks the owner sent back.', 403);
            }
            plans.push({ index, target: null });
        }
        // Removed: open rows the person no longer sends.
        let removed = existing.filter((r) => isOpen(r) && !sentIds.has(r.shift_sale_id));
        if (plans.length === 0 && !removed.some((r) => r.checklist_item_id === null)) {
            return errorResponse(
                removed.length > 0
                    ? 'The first clerk entered cannot be removed on its own. Change its figures instead.'
                    : 'Nothing has changed. Edit a clerk or add the next one, then submit.',
                400,
            );
        }
        // Clerk 1's row stays (the task points at it): reuse it for a new clerk,
        // or, failing that, for the next open clerk, whose own row then goes.
        if (primary && removed.some((r) => r.shift_sale_id === primary.shift_sale_id)) {
            const reuse = plans.find((p) => p.target === null)
                ?? plans.find((p) => p.target && p.target.shift_sale_id !== primary.shift_sale_id);
            if (reuse) {
                if (reuse.target) removed.push(reuse.target);
                reuse.target = primary;
                removed = removed.filter((r) => r.shift_sale_id !== primary.shift_sale_id);
            }
        }

        // Photos: those on approved (closed) clerks stay theirs; every other
        // photo kept on screen belongs to the clerks written now.
        const closedRows = [...existing.filter((r) => !isOpen(r)), ...keptApproved];
        const closedPaths = new Set(closedRows.flatMap((r) => photoPaths(r)));
        const openPaths = imagePaths.filter((p) => !closedPaths.has(p));
        const rowHasPhotos = openPaths.length > 0;

        const rowPayload = (planIndex: number, isPrimaryRow: boolean) => {
            const { index } = plans[planIndex];
            const c = clerks[index];
            return {
                business_id: authUser.business_id,
                trading_date: tradingDate,
                register_number: null,
                shift_number: null,
                shift_identifier: null,
                receipt_number: null,
                operator_label: (c.operator_label || '').trim() || `Clerk ${index + 1}`,
                ...perClerk[index].figures,
                ...perClerk[index].safeDrop,
                ...PENDING_APPROVAL,
                source: rowHasPhotos ? ('image' as const) : ('manual' as const),
                image_bucket: rowHasPhotos ? 'sales-dockets' : null,
                image_path: openPaths[0] ?? null,
                image_paths: openPaths,
                // The reading is kept once, on the first clerk written.
                extraction_model: planIndex === 0 && rowHasPhotos && typeof body.extraction_model === 'string' ? body.extraction_model.slice(0, 120) : null,
                extraction_payload: planIndex === 0 && rowHasPhotos ? (body.extraction_payload ?? null) : null,
                extraction_confidence: planIndex === 0 && rowHasPhotos ? (body.extraction_confidence ?? null) : null,
                notes: typeof c.notes === 'string' && c.notes.trim() ? c.notes.trim().slice(0, 1000) : null,
                reviewed_by: userRef,
                reviewed_at: now,
                shift_id: ctx.shift.shift_id,
                checklist_item_id: isPrimaryRow ? itemId : null,
                entered_by: userRef,
                entered_by_employee_id: ctx.shift.employee_id,
                ...(isPrimaryRow ? { safe_drop_slip_total: null } : {}),
            };
        };

        // Only removals (an extra clerk taken off): delete, update the totals, done.
        if (plans.length === 0) {
            const gone = removed.filter((r) => r.checklist_item_id === null);
            await admin
                .from('ShiftSale')
                .delete()
                .in('shift_sale_id', gone.map((r) => r.shift_sale_id))
                .is('checklist_item_id', null);
            await syncDailySalesForDates(admin, authUser.business_id, [tradingDate, ...gone.map((r) => r.trading_date)]);
            await syncSalesTaskStatus({ client: admin, businessId: authUser.business_id, shiftId: id, itemId, actorUserId: authUser.user_id });
            await logAudit({
                businessId: authUser.business_id,
                tableName: 'ShiftSale',
                recordId: gone[0].shift_sale_id,
                action: 'DELETE',
                changedBy: authUser.user_id,
                beforeValue: { clerks: gone.map((r) => publicSale(r, true)) },
                reason: 'Sales Entry clerk removed before clock-out',
            });
            return successResponse({ removed: gone.length }, `Removed ${gone.map((r) => r.operator_label || 'a clerk').join(', ')}.`);
        }

        // With no clerk 1 row yet, the first new clerk becomes it.
        if (!primary) {
            const first = plans.find((p) => p.target === null);
            if (first) (first as { primaryInsert?: boolean }).primaryInsert = true;
        }

        const written: Row[] = [];
        for (const [planIndex, plan] of plans.entries()) {
            const isPrimaryRow = plan.target
                ? plan.target.shift_sale_id === primary?.shift_sale_id
                : !!(plan as { primaryInsert?: boolean }).primaryInsert;
            const payload = rowPayload(planIndex, isPrimaryRow);
            const target = plan.target;
            const write = (row: Record<string, unknown>) => target
                ? admin
                    .from('ShiftSale')
                    .update({ ...row, updated_at: now, edit_count: (target.edit_count ?? 0) + 1 })
                    .eq('shift_sale_id', target.shift_sale_id)
                    .select()
                    .single()
                : admin
                    .from('ShiftSale')
                    .insert({ ...row, submitted_at: now })
                    .select()
                    .single();
            const { data: savedRow, error } = await writeAdapting(write, payload);
            if (error) {
                // Clerk 1 is the entry: without it nothing was submitted.
                if (isPrimaryRow || written.length === 0) return errorResponse(error.message, 400);
                console.error('[sales-entry] Clerk row not saved:', error.message);
                continue;
            }
            written.push({ ...savedRow, _index: plan.index, _primary: isPrimaryRow });
        }

        if (removed.length > 0) {
            await admin
                .from('ShiftSale')
                .delete()
                .in('shift_sale_id', removed.map((r) => r.shift_sale_id))
                .is('checklist_item_id', null);
        }

        const sale: Row = written.find((r) => r._primary) ?? primary ?? written[0];
        const writtenClerks = written.map((r) => perClerk[r._index as number]);
        const figures = writtenClerks[0].figures;
        const operatorLabel = (clerks[written[0]._index as number].operator_label || '').trim() || 'Clerk 1';
        const previous = primary;


        // The task's status follows its clerks (2026-11-08): 'done' only once
        // every clerk the shift needs is entered and approved by the owner.
        // Clock-out needs every clerk entered, not approved (validateClockOutSales).
        const progress = await syncSalesTaskStatus({
            client: admin,
            businessId: authUser.business_id,
            shiftId: id,
            itemId,
            actorUserId: authUser.user_id,
        });

        // A replaced photo is not evidence of anything any more.
        const keptPaths = new Set([...imagePaths, ...closedPaths]);
        const replaced = Array.from(new Set([...plans.flatMap((p) => photoPaths(p.target)), ...removed.flatMap((r) => photoPaths(r))]))
            .filter((p) => !keptPaths.has(p));
        await Promise.all(replaced.map((p) => deleteFile('sales-dockets', p).catch((e) =>
            console.warn('[sales-entry] Old docket photo not removed:', e?.message))));

        await syncDailySalesForDates(admin, authUser.business_id, [tradingDate, ...plans.map((p) => p.target?.trading_date), ...removed.map((r) => r.trading_date)]);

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

        const checks = writtenClerks.map((c) => c.check);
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
                // Only the clerks submitted now: approved ones were already heard about.
                clerks: writtenClerks.map((c) => ({
                    operator_label: c.check.operator_label,
                    cash_sales: c.figures.cash_sales,
                    eftpos_sales: c.figures.eftpos_sales,
                    flagged: c.check.flagged,
                    warning: c.check.flagged ? mismatchSentence(c.check) : null,
                })),
                resubmitted: plans.some((p) => p.target !== null),
            });
        } catch (e) {
            console.error('[sales-entry] Owner notification failed:', e);
        }

        const names = writtenClerks.map((c) => c.check.operator_label).join(', ');
        const still = progress.missing > 0
            ? ` Enter ${progress.missing === 1 ? '1 more clerk' : `${progress.missing} more clerks`} before you clock out.`
            : '';
        return successResponse(
            { sale: publicSale(sale, true), variance, reconciliation, submitted_clerks: writtenClerks.length, progress },
            variance.flagged
                ? `Sales submitted for ${names}. ${variance.reasons.join(' ')} The owner has been told.${still}`
                : `Sales submitted for ${names}.${still}`,
            plans.some((p) => p.target === null) ? 201 : 200,
        );
    } catch (err) {
        console.error('Submit sales task error:', err);
        return errorResponse('Internal server error', 500);
    }
}
