import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { generateTimesheets } from '@/lib/timesheet-engine';
import { normaliseEmployeeIds } from '@/lib/employee-ids';

/** The two fields the approved-lock key is built from. */
type DatedRow = { employee_id: string; date: string | Date };

/**
 * POST /api/timesheets/generate
 * 
 * Manually trigger timesheet generation
 * Access: Owner, Manager
 * 
 * Body:
 * {
 *   "start_date": "2026-03-01",
 *   "end_date": "2026-03-07",
 *   "employee_id": "uuid" (optional — one person)
 *   "employee_ids": ["uuid", …] (optional — a bulk selection; empty means everyone)
 * }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('timesheets', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['start_date', 'end_date']);
        if (validationError) return errorResponse(validationError, 400);

        const { start_date, end_date, employee_id, employee_ids } = body;

        // One id, many ids, or nothing (everyone) — see lib/employee-ids.ts.
        const scope = normaliseEmployeeIds(employee_id, employee_ids);
        if ('error' in scope) return errorResponse(scope.error, 400);
        const targetIds = scope.ids;

        const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
        if (!DATE_RE.test(start_date) || !DATE_RE.test(end_date)) {
            return errorResponse('start_date and end_date must be YYYY-MM-DD.', 400);
        }
        if (start_date > end_date) {
            return errorResponse('start_date must not be after end_date.', 400);
        }

        // A whole year in one request loads every attendance event for every
        // employee into memory. Generation is per pay period in practice, so this
        // bounds the request without constraining real use.
        const spanDays =
            (Date.parse(`${end_date}T00:00:00Z`) - Date.parse(`${start_date}T00:00:00Z`))
            / 86_400_000;
        if (spanDays > 92) {
            return errorResponse('Please generate at most 92 days at a time.', 400);
        }

        const supabase = await createClient();

        // 1. Find timesheets that are already APPROVED in this window.
        //
        // The upsert below rewrites every column, including `status`, `approved_by`
        // and `approved_at` — which the engine emits as 'pending'/null. So any
        // re-run silently discarded manager approvals, and the record showed as
        // awaiting approval again with no trace of who had signed it off. The
        // original code raised exactly this ("if it's already approved, maybe we
        // don't overwrite?") and then did it anyway.
        //
        // Approved timesheets are a payroll input and an employment record. They
        // are excluded here and reported back, so a manager who needs one rebuilt
        // can unapprove it deliberately.
        // Paginated: PostgREST caps a response at 1000 rows, and 92 days across a
        // full roster exceeds that comfortably. A truncated list here would leave
        // the approvals it omitted unprotected — the precise failure this guard
        // exists to prevent.
        const locked = new Set<string>();
        const PAGE = 1000;

        for (let from = 0; ; from += PAGE) {
            let approvedQuery = supabase
                .from('TimeSheet')
                .select('employee_id, date')
                .eq('business_id', authUser.business_id)
                .eq('status', 'approved')
                .gte('date', start_date)
                .lte('date', end_date);

            if (targetIds) approvedQuery = approvedQuery.in('employee_id', targetIds);

            const { data: page, error: approvedError } = await approvedQuery.range(from, from + PAGE - 1);

            if (approvedError) {
                // Fail closed: proceeding without this list is what destroys approvals.
                return errorResponse(
                    `Could not check for approved timesheets, so nothing was generated: ${approvedError.message}`,
                    500
                );
            }

            const rows = page ?? [];
            for (const t of rows as DatedRow[]) {
                locked.add(`${t.employee_id}|${String(t.date).slice(0, 10)}`);
            }
            if (rows.length < PAGE) break;
        }

        // 2. Generate the records using the engine
        const generated = await generateTimesheets(
            authUser.business_id,
            start_date,
            end_date,
            targetIds
        );

        const timesheets = generated.filter(
            (t: DatedRow) => !locked.has(`${t.employee_id}|${String(t.date).slice(0, 10)}`)
        );
        const skippedApproved = generated.length - timesheets.length;

        if (timesheets.length === 0) {
            return successResponse(
                [],
                skippedApproved > 0
                    ? `No timesheets were changed. ${skippedApproved} already-approved ${skippedApproved === 1 ? 'timesheet was' : 'timesheets were'} left untouched.`
                    : 'No attendance logs or rostered shifts were found for this period to generate timesheets.'
            );
        }

        // 3. Upsert the remaining (pending or rejected) timesheets
        const { data, error } = await supabase
            .from('TimeSheet')
            .upsert(timesheets, {
                onConflict: 'employee_id,date',
                ignoreDuplicates: false // We want to update existing ones if they changed
            })
            .select();

        if (error) return errorResponse(error.message, 400);

        const message = skippedApproved > 0
            ? `Successfully generated/updated ${data.length} timesheets. ${skippedApproved} already-approved ${skippedApproved === 1 ? 'timesheet was' : 'timesheets were'} left untouched.`
            : `Successfully generated/updated ${data.length} timesheets.`;

        return successResponse(data, message);

    } catch (err) {
        console.error('Generate timesheets error:', err);
        // The engine now throws on a failed read rather than quietly returning
        // short data. Surface that instead of a bare 'Internal server error'.
        const detail = err instanceof Error && err.message.startsWith('Timesheet generation failed')
            ? err.message
            : 'Internal server error';
        return errorResponse(detail, 500);
    }
}
