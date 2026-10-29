import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole, getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { normaliseEmployeeIds } from '@/lib/employee-ids';
import { refreshTimesheets } from '@/lib/timesheet-refresh';
import { businessToday } from '@/lib/business-time';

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

        // ROSTER_AUDIT 5.4 — only days that are over, by the BUSINESS's clock.
        // Today's and future shifts have not happened yet, so generating them
        // wrote $0 "Absent" rows for people who were simply not due in yet.
        const today = businessToday(await getBusinessTimezone(authUser.business_id));
        if (end_date >= today) {
            return errorResponse(
                `Timesheets can only be generated for days that have finished. Choose an end date before ${today}.`,
                400
            );
        }

        const supabase = await createClient();

        // Approved, rejected and paid timesheets are a payroll input and an
        // employment record, so they are never rewritten — the run leaves them
        // alone and reports them back, so a manager who needs one rebuilt can
        // unapprove it deliberately. Stale system "Absent" rows whose shift was
        // deleted or moved are removed (ROSTER_AUDIT 5.3). The steps live in
        // lib/timesheet-refresh.ts, shared with past shift corrections, and
        // every read there fails closed.
        const result = await refreshTimesheets(supabase, {
            businessId: authUser.business_id,
            startDate: start_date,
            endDate: end_date,
            employeeIds: targetIds,
            actorUserId: authUser.user_id,
        });
        if ('error' in result) return errorResponse(result.error, result.status);

        const { written: data, skippedLocked: skippedApproved, removedStale } = result;
        const staleNote = removedStale > 0
            ? ` ${removedStale} "Absent" ${removedStale === 1 ? 'row was' : 'rows were'} removed because the shift no longer exists.`
            : '';

        if (data.length === 0) {
            return successResponse(
                [],
                skippedApproved > 0
                    ? `No timesheets were changed. ${skippedApproved} already-approved, rejected or paid ${skippedApproved === 1 ? 'timesheet was' : 'timesheets were'} left untouched.${staleNote}`
                    : `No attendance logs or rostered shifts were found for this period to generate timesheets.${staleNote}`
            );
        }

        const message = skippedApproved > 0
            ? `Successfully generated/updated ${data.length} timesheets. ${skippedApproved} already-approved, rejected or paid ${skippedApproved === 1 ? 'timesheet was' : 'timesheets were'} left untouched.${staleNote}`
            : `Successfully generated/updated ${data.length} timesheets.${staleNote}`;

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
