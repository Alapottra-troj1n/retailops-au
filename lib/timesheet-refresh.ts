import type { SupabaseClient } from '@supabase/supabase-js';
import { generateTimesheets } from '@/lib/timesheet-engine';
import { loadApprovedLock, lockKey, withoutLocked, writeGeneratedTimesheets } from '@/lib/timesheet-approved-lock';
import { isLockedRow, loadRefreshCandidates, planStaleRefresh, removeStaleAbsentRows } from '@/lib/timesheet-autorun';

/* ============================================
   Regenerate timesheets for a date range, leaving every locked row alone

   The steps the manual Generate route has always run, shared so a past shift
   correction can bring that day's pay back in line by exactly the same rules:

     1. Find approved / rejected rows in the window — they are never rewritten.
     2. Generate from attendance and the published roster.
     3. Treat paid rows as locked too, and remove stale system "Absent" rows
        whose shift no longer exists.
     4. Write the rest through the guarded update / conflict-ignore insert.

   Every read fails closed: an error stops the run before anything is written.
   ============================================ */

export interface TimesheetRefreshResult {
    written: unknown[];
    /** Approved, rejected or paid rows left untouched. */
    skippedLocked: number;
    /** Stale "Absent" rows removed because their shift is gone. */
    removedStale: number;
}

export async function refreshTimesheets(
    supabase: SupabaseClient,
    opts: {
        businessId: string;
        startDate: string;
        endDate: string;
        /** Empty or left out means everyone. */
        employeeIds?: string[];
        /** Who the removal of stale rows is attributed to in the audit log. */
        actorUserId: string;
    }
): Promise<TimesheetRefreshResult | { error: string; status: number }> {
    const { businessId, startDate, endDate, employeeIds, actorUserId } = opts;

    const lock = await loadApprovedLock(supabase, businessId, startDate, endDate, employeeIds);
    if ('error' in lock) {
        return { error: `Could not check for approved timesheets, so nothing was generated: ${lock.error}`, status: 500 };
    }

    const generated = await generateTimesheets(businessId, startDate, endDate, employeeIds, supabase);

    const existing = await loadRefreshCandidates(supabase, businessId, startDate, endDate, employeeIds);
    if ('error' in existing) {
        return { error: `Could not read existing timesheets, so nothing was generated: ${existing.error}`, status: 500 };
    }
    for (const key of existing.paid) lock.locked.add(key);
    for (const row of existing.rows) if (isLockedRow(row)) lock.locked.add(lockKey(row));

    const { rows: timesheets, skippedApproved: skippedUpfront } = withoutLocked(generated, lock.locked);

    const staleIds = planStaleRefresh(existing.rows, generated).deletes;
    const removed = await removeStaleAbsentRows(
        supabase,
        businessId,
        staleIds,
        new Map(existing.rows.map(r => [r.timesheet_id, r])),
        actorUserId
    );
    if (removed.error) return { error: `Could not remove stale timesheets: ${removed.error}`, status: 500 };

    if (timesheets.length === 0) {
        return { written: [], skippedLocked: skippedUpfront, removedStale: removed.removed };
    }

    const write = await writeGeneratedTimesheets(
        supabase,
        businessId,
        timesheets,
        new Map(existing.rows.map(r => [lockKey(r), r.timesheet_id]))
    );
    if (write.error) return { error: write.error, status: 400 };

    return {
        written: write.written,
        skippedLocked: skippedUpfront + write.skippedLocked,
        removedStale: removed.removed,
    };
}
