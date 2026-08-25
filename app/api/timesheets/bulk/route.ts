import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import type { TimesheetStatus } from '@/types/database';

/**
 * PATCH /api/timesheets/bulk
 *
 * Approve, reject or reopen many timesheets at once.
 * Access: Owner, Manager
 *
 * Body:
 * {
 *   "timesheet_ids": ["uuid", …],
 *   "status": "approved" | "rejected" | "pending"
 * }
 *
 * WHY A ROUTE RATHER THAN A LOOP IN THE CLIENT
 *   Approving a fortnight is 50+ records. Fired as individual PUTs from a phone
 *   that is half of a bad connection, some land and some do not, and the operator
 *   is left with no idea which. One request, one answer.
 *
 *   It also keeps the rules in ONE place. Every guard below already exists on
 *   PUT /api/timesheets/[id]; duplicating them in the client would let the two
 *   drift, and the client's copy is the one that cannot be trusted.
 *
 * PARTIAL SUCCESS IS REPORTED, NOT HIDDEN
 *   Anything ineligible is skipped with a reason and named in the response, so
 *   "42 approved, 3 skipped" is what the operator sees — never a silent 45.
 */

/** Bounds the request. A pay period is far smaller than this. */
const MAX_BATCH = 200;

/** "pending" is the stored state; "reopened" is what an operator did. */
const verbFor = (status: TimesheetStatus) => (status === 'pending' ? 'reopened' : status);

export async function PATCH(request: NextRequest) {
    try {
        const authUser = await requirePermission('timesheets', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));
        const { timesheet_ids, status } = body as {
            timesheet_ids?: unknown;
            status?: TimesheetStatus;
        };

        if (!Array.isArray(timesheet_ids) || timesheet_ids.length === 0) {
            return errorResponse('Select at least one timesheet.', 400);
        }
        if (timesheet_ids.length > MAX_BATCH) {
            return errorResponse(`Please select at most ${MAX_BATCH} timesheets at a time.`, 400);
        }
        // Typed so the narrowing survives past this guard — `status` is
        // `TimesheetStatus | undefined` off the request body, and everything
        // below needs it to be neither undefined nor an arbitrary string.
        const ALLOWED: TimesheetStatus[] = ['approved', 'rejected', 'pending'];
        if (!status || !ALLOWED.includes(status)) {
            return errorResponse('Invalid status. Use "approved", "rejected" or "pending".', 400);
        }

        const ids = [...new Set(timesheet_ids.map(String))];
        const supabase = await createClient();

        // Business-scoped read decides eligibility. Anything not returned here
        // either does not exist or belongs to another tenant — both are "not
        // found" from the caller's side.
        const { data: existing, error: readError } = await supabase
            .from('TimeSheet')
            .select('timesheet_id, employee_id, status')
            .eq('business_id', authUser.business_id)
            .in('timesheet_id', ids);

        if (readError) {
            return errorResponse(`Could not read the selected timesheets: ${readError.message}`, 500);
        }

        type Row = { timesheet_id: string; employee_id: string; status: TimesheetStatus | null };
        const found = new Map<string, Row>(
            (existing ?? []).map((t: Row) => [t.timesheet_id, t])
        );
        const eligible: string[] = [];
        const skipped: Array<{ timesheet_id: string; reason: string }> = [];

        for (const id of ids) {
            const ts = found.get(id);

            if (!ts) {
                skipped.push({ timesheet_id: id, reason: 'Not found' });
                continue;
            }

            // Approval locks the record. Only an owner may reopen it, and only by
            // moving it back to pending — mirrors PUT /api/timesheets/[id].
            if (ts.status === 'approved' && status !== 'pending') {
                skipped.push({ timesheet_id: id, reason: 'Already approved and locked' });
                continue;
            }
            if (ts.status === 'approved' && status === 'pending' && authUser.role !== 'owner') {
                skipped.push({ timesheet_id: id, reason: 'Only an owner can reopen an approved timesheet' });
                continue;
            }

            // A manager may correct their own hours but not decide on them.
            if (
                authUser.role === 'manager' &&
                ts.employee_id === authUser.employee_id &&
                status !== 'pending'
            ) {
                skipped.push({ timesheet_id: id, reason: 'You cannot approve or reject your own timesheet' });
                continue;
            }

            if (ts.status === status) {
                skipped.push({ timesheet_id: id, reason: `Already ${status}` });
                continue;
            }

            eligible.push(id);
        }

        if (eligible.length === 0) {
            return successResponse(
                { updated: 0, skipped },
                'Nothing was changed — every selected timesheet was already in that state or is locked.'
            );
        }

        const updates: Record<string, unknown> = {
            status,
            updated_at: new Date().toISOString(),
        };

        if (status === 'approved') {
            updates.approved_by = authUser.user_id;
            updates.approved_at = new Date().toISOString();
        }

        // Reopening clears the approval rather than leaving a stale approver
        // stamped on an editable record.
        if (status === 'pending') {
            updates.approved_by = null;
            updates.approved_at = null;
        }

        const { data: updated, error: updateError } = await supabase
            .from('TimeSheet')
            .update(updates)
            .in('timesheet_id', eligible)
            // Scoped on the write itself, not only on the read above.
            .eq('business_id', authUser.business_id)
            .select('timesheet_id');

        if (updateError) return errorResponse(updateError.message, 400);

        /**
         * One audit row PER TIMESHEET, not one for the batch.
         *
         * A batch-level entry would be unauditable in the way that matters: asked
         * "who approved this person's hours on the 14th", you would have to find
         * a batch that happens to contain the id. Each record carries its own
         * before → after, exactly as a single approval does, so the two routes
         * leave the same trail and a bulk approval is not a cheaper way to change
         * 200 records without one.
         *
         * Written from the eligible set, which is the set actually updated —
         * skipped records changed nothing and get no entry.
         */
        const updatedIds = new Set((updated ?? []).map((r: { timesheet_id: string }) => r.timesheet_id));
        await Promise.all(
            eligible
                .filter(id => updatedIds.has(id))
                .map(id => logAudit({
                    businessId: authUser.business_id,
                    tableName: 'TimeSheet',
                    recordId: id,
                    action: 'UPDATE',
                    changedBy: authUser.user_id,
                    beforeValue: { status: found.get(id)?.status ?? null },
                    afterValue: { status },
                    reason: `Bulk ${verbFor(status)} (${eligible.length} selected)`,
                }))
        );

        const count = updated?.length ?? 0;
        const verb = verbFor(status);
        const message = skipped.length > 0
            ? `${count} timesheet${count === 1 ? '' : 's'} ${verb}. ${skipped.length} skipped.`
            : `${count} timesheet${count === 1 ? '' : 's'} ${verb}.`;

        return successResponse({ updated: count, skipped }, message);
    } catch (err) {
        console.error('[timesheets bulk PATCH]', err);
        return errorResponse('Could not update the selected timesheets. Nothing has been changed.', 500);
    }
}
