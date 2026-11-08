/* ============================================
   Sales Entry approval (migration 054)

   A Sales Entry submitted by the person on the shift is 'pending' until the
   owner approves it. Only 'approved' ShiftSale rows count in any sales total.
   A 'rejected' entry goes back to the person, who fixes and resubmits.

   Client-safe: no DB client, no clock.
   ============================================ */

import { fetchAllRows } from './supabase-paginate';

export type SalesApprovalStatus = 'pending' | 'approved' | 'rejected';

export const SALES_REJECTION_REASON_MAX = 500;

/** A row with no status (database before 054, or the owner's own entry) counts as approved. */
export function approvalStatusOf(row: { approval_status?: string | null } | null | undefined): SalesApprovalStatus {
    const s = row?.approval_status;
    return s === 'pending' || s === 'rejected' ? s : 'approved';
}

export function isCountedSale(row: { approval_status?: string | null } | null | undefined): boolean {
    return approvalStatusOf(row) === 'approved';
}

export function validateSalesDecision(body: unknown):
    | { decision: 'approve'; reason: null }
    | { decision: 'reject'; reason: string }
    | { error: string } {
    const b = (body ?? {}) as Record<string, unknown>;
    if (b.decision === 'approve') return { decision: 'approve', reason: null };
    if (b.decision !== 'reject') return { error: 'decision must be "approve" or "reject".' };
    const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
    if (!reason) return { error: 'Say why the sales entry is rejected, so the employee knows what to fix.' };
    if (reason.length > SALES_REJECTION_REASON_MAX) {
        return { error: `Keep the reason under ${SALES_REJECTION_REASON_MAX} characters.` };
    }
    return { decision: 'reject', reason };
}

/* ── Totals read approved rows only ─────────────────────────────────────── */

// Loose on purpose: any PostgREST builder.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Builder = any;

/** True when an error is "this database has no approval_status column" (054 not run). */
export function isMissingApprovalColumn(error: { message?: string } | null | undefined): boolean {
    return !!error && /approval_status/.test(error.message || '');
}

/**
 * Runs a ShiftSale read with `approval_status = 'approved'`. On a database
 * without the column (054 not run) it runs again unfiltered, so the totals
 * still load, with every row counted as before.
 *
 *   const { data, error } = await approvedSalesQuery(() => db.from('ShiftSale').select(...));
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SalesRowsResult = { data: any[] | null; error: { message: string } | null };

export async function approvedSalesQuery<T = SalesRowsResult>(
    build: () => Builder,
): Promise<T> {
    const filtered = await build().eq('approval_status', 'approved');
    if (isMissingApprovalColumn(filtered?.error)) return build();
    return filtered;
}

/** fetchAllRows with the approved filter, falling back to unfiltered before 054. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchApprovedRows<T = any>(
    build: () => Builder,
    label: string,
): Promise<T[]> {
    try {
        return await fetchAllRows<T>(() => build().eq('approval_status', 'approved'), label);
    } catch (error) {
        if (isMissingApprovalColumn(error as Error)) return fetchAllRows<T>(build, label);
        throw error;
    }
}

/* ── One entry, several clerks (2026-11-07) ────────────────────────────────
 * Each clerk's ShiftSale row is approved on its own: the owner approves the
 * clerks waiting, and a clerk added later (the second register, closed an
 * hour after the first) waits on its own. The entry as a whole reads:
 *   rejected — a clerk was sent back (the person has something to fix);
 *   pending  — otherwise, a clerk is waiting for the owner;
 *   approved — every clerk is approved.
 */
export function entryApprovalStatus(rows: Array<{ approval_status?: string | null }>): SalesApprovalStatus | null {
    if (rows.length === 0) return null;
    const statuses = rows.map(approvalStatusOf);
    if (statuses.includes('rejected')) return 'rejected';
    if (statuses.includes('pending')) return 'pending';
    return 'approved';
}

/* ── Where a Sales Entry task stands (2026-11-08) ──────────────────────────
 * The owner sets how many clerks a shift has (Business.sales_entry_default_clerks,
 * default 2). The person on the shift enters every one of them.
 *
 *   canClockOut — every clerk entered and none sent back. Waiting for the
 *                 owner is fine: nobody waits at the kiosk for an approval.
 *   done        — every clerk entered AND approved. Only then does the task
 *                 show as done (the tick, the progress count).
 */
export interface SalesTaskProgress {
    entered: number;
    needed: number;
    /** Clerks still to enter (needed − entered, never below 0). */
    missing: number;
    approved: number;
    waiting: number;
    rejected: number;
    canClockOut: boolean;
    done: boolean;
}

export function salesTaskProgress(
    rows: Array<{ approval_status?: string | null }>,
    defaultClerks: number,
): SalesTaskProgress {
    const statuses = rows.map(approvalStatusOf);
    const needed = Math.max(1, Math.trunc(defaultClerks) || 1);
    const entered = rows.length;
    const approved = statuses.filter((s) => s === 'approved').length;
    const waiting = statuses.filter((s) => s === 'pending').length;
    const rejected = statuses.filter((s) => s === 'rejected').length;
    const missing = Math.max(0, needed - entered);
    const canClockOut = missing === 0 && rejected === 0;
    return { entered, needed, missing, approved, waiting, rejected, canClockOut, done: canClockOut && waiting === 0 };
}
