import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getScopedAuthUser } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { fetchAllRows } from '@/lib/supabase-paginate';

/**
 * Loose by design: `select('*')` plus an embedded Employee, so the row carries
 * whatever columns the table has. Named rather than `any` so the redaction below
 * is at least known to be operating on rows with these two fields.
 */
type TimesheetRow = Record<string, unknown> & {
    employee_id?: string | null;
};

/**
 * GET /api/timesheets
 * 
 * List timesheets for the business
 * Access: Owner, Manager (all timesheets), Employee (own only)
 * 
 * Query Params:
 *   ?status=pending|approved|rejected
 *   ?employee_id=uuid (Owner/Manager only)
 *   ?from=YYYY-MM-DD
 *   ?to=YYYY-MM-DD
 */

export async function GET(request: NextRequest) {
    try {
        // Scoped: Staff with a Timesheets add-on see the team on the team page,
        // and still only their own hours on /employee/timesheets.
        const authUser = await getScopedAuthUser('timesheets', 'read');
        if (!authUser) return errorResponse('Unauthorized', 401);

        // Employees must have an employee_id linked to their account
        if (authUser.role === 'employee' && !authUser.employee_id) {
            return errorResponse('Valid employee profile required to view timesheets.', 401);
        }

        const { searchParams } = new URL(request.url);
        const employee_id = searchParams.get('employee_id');
        const status = searchParams.get('status');
        const from = searchParams.get('from');
        const to = searchParams.get('to');

        const supabase = await createClient();

        // Built fresh per page — Supabase query builders are single-use, so
        // reusing one across pages returns the first page repeatedly.
        const buildQuery = () => {
            let query = supabase
                .from('TimeSheet')
                .select(`
                    *,
                    Employee:employee_id(first_name, last_name, role_title)
                `)
                .eq('business_id', authUser.business_id)
                .order('date', { ascending: false });

            // Employees can only see their own timesheets
            if (authUser.role === 'employee') {
                query = query.eq('employee_id', authUser.employee_id!);
            } else if (employee_id) {
                // Owner/Manager can filter by any employee
                query = query.eq('employee_id', employee_id);
            }

            if (status) query = query.eq('status', status);

            // Apply date filters — default to last 90 days if no range provided to prevent large payloads
            if (from) {
                query = query.gte('date', from);
            } else if (!to) {
                // No explicit range: default to last 90 days so we don't fetch all-time records
                const defaultFrom = new Date();
                defaultFrom.setDate(defaultFrom.getDate() - 90);
                query = query.gte('date', defaultFrom.toISOString().split('T')[0]);
            }
            if (to) query = query.lte('date', to);

            return query;
        };

        // Paginated: the 90-day default across a full roster exceeds PostgREST's
        // 1000-row cap (14 staff x 90 days is ~1,260), and the overflow was
        // dropped with no indication — the oldest timesheets simply vanished from
        // the screen while looking like a complete list.
        let timesheets: TimesheetRow[];
        try {
            timesheets = await fetchAllRows(buildQuery, 'timesheets', 'Could not load');
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Could not load timesheets';
            return errorResponse(message, 400);
        }

        // Security: Remove sensitive data if requester is a manager (and not viewing their own profile)
        const redactedTimesheets = timesheets?.map((ts: TimesheetRow) => {
            if (authUser.role === 'manager' && ts.employee_id !== authUser.employee_id) {
                return { ...ts, hourly_rate: null, gross_pay: null, rate_type: null };
            }
            return ts;
        });

        return successResponse(redactedTimesheets);
    } catch (err) {
        console.error('List timesheets error:', err);
        return errorResponse('Internal server error', 500);
    }
}
