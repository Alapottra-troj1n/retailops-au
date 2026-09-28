import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAuthUser, getBusinessTimezone } from '@/lib/auth';
import { addDaysToDate, businessToday } from '@/lib/business-time';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * GET /api/shifts/me
 * 
 * Get assigned shifts for the authenticated employee
 * Access: Employee, Manager, Owner
 * 
 * VISIBILITY: a shift is visible to its employee once THE SHIFT is published
 * (shift_status = 'published'). The roster's own status is not consulted:
 * every publish path publishes shifts, and a roster's status now simply
 * follows its shifts (ROSTER_AUDIT.md 4.2 / 9.12). This comment used to also
 * demand a roster published_at, which the code never checked.
 *
 * Managers can therefore keep shifts as drafts, unseen, until they publish.
 *
 * PAGINATION (optional query params):
 *   tab=ongoing|upcoming|history   – which time-category to fetch
 *   today=YYYY-MM-DD               – the current business-local date (required when tab is set)
 *   limit=N                        – page size (default 10, only for upcoming/history)
 *   offset=N                       – number of rows to skip (default 0)
 *
 * When `tab` is omitted the endpoint returns published shifts in [from, to].
 * With no `from`, it starts SIXTY DAYS before today (business date), so a
 * long-serving employee's whole history is no longer read on every load —
 * the dashboard and My Shifts only ever show recent and upcoming shifts.
 */
/** How far back the un-ranged (legacy) listing reaches. */
const DEFAULT_HISTORY_DAYS = 60;

export async function GET(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser || !authUser.employee_id) {
            console.error('Auth check failed - no employee_id:', { authUser });
            return errorResponse('Valid employee profile required to view shifts.', 401);
        }

        const supabase = await createClient();
        const { searchParams } = new URL(request.url);
        const tab = searchParams.get('tab');           // ongoing | upcoming | history
        const today = searchParams.get('today');       // YYYY-MM-DD in business timezone
        const limit = parseInt(searchParams.get('limit') || '10', 10);
        const offset = parseInt(searchParams.get('offset') || '0', 10);
        const from = searchParams.get('from');
        const to = searchParams.get('to');

        // Build base query selecting shifts for this employee
        let query = supabase
            .from('Shift')
            .select(`
                *,
                Roster (
                    roster_id,
                    status,
                    start_date,
                    end_date,
                    published_at
                ),
                ShiftChecklistItem (
                    status
                )
            `)
            .eq('employee_id', authUser.employee_id)
            .eq('business_id', authUser.business_id)
            .eq('shift_status', 'published');

        const shiftId = searchParams.get('shiftId') || searchParams.get('shift_id');
        if (shiftId) {
            query = query.eq('shift_id', shiftId);
        }

        // ── Tab-based filtering (paginated) ──────────────────────
        if (tab && today) {
            const nowLocal = searchParams.get('nowLocal') || `${today}T00:00:00`;

            if (tab === 'ongoing') {
                // Fetch ongoing shifts active right now. No pagination.
                query = query
                    .lte('start_time', nowLocal)
                    .gte('end_time', nowLocal)
                    .order('start_time', { ascending: true });
            } else if (tab === 'upcoming') {
                // Future shifts, ascending order, paginated
                query = query
                    .gt('start_time', nowLocal)
                    .order('shift_date', { ascending: true })
                    .order('start_time', { ascending: true });
                // Fetch one extra row to determine hasMore
                query = query.range(offset, offset + limit);
            } else if (tab === 'history') {
                // Past shifts, descending order (most recent first), paginated
                query = query
                    .lt('end_time', nowLocal)
                    .order('shift_date', { ascending: false })
                    .order('end_time', { ascending: false });
                // Fetch one extra row to determine hasMore
                query = query.range(offset, offset + limit);
            }
        } else {
            // ── Legacy behaviour (no tab) ────────────────────────
            // A single shift by id needs no range.
            let fromDate = from;
            if (!fromDate && !shiftId) {
                const timezone = await getBusinessTimezone(authUser.business_id);
                fromDate = addDaysToDate(businessToday(timezone), -DEFAULT_HISTORY_DAYS);
            }
            if (fromDate) query = query.gte('shift_date', fromDate);
            if (to) query = query.lte('shift_date', to);
            query = query.order('shift_date', { ascending: true });
        }

        const { data: shifts, error } = await query;

        if (error) {
            console.error('Shift query error:', error, { employee_id: authUser.employee_id, business_id: authUser.business_id });
            return errorResponse(error.message, 400);
        }



        // Client-side filtering
        const visibleShifts = (shifts || []).filter((s: any) => {
            // Only show shifts that have been explicitly published
            const isPublished = s.shift_status === 'published';

            return isPublished;
        });

        // ── Paginated response (upcoming / history) ──────────────
        if (tab === 'upcoming' || tab === 'history') {
            // We fetched limit+1 rows; if we got more than limit, there are more pages
            const hasMore = visibleShifts.length > limit;
            const pageShifts = hasMore ? visibleShifts.slice(0, limit) : visibleShifts;
            return successResponse({ shifts: pageShifts, hasMore }, `Found ${pageShifts.length} ${tab} shift(s)`);
        }

        // ── Non-paginated response (ongoing / legacy) ────────────
        return successResponse(visibleShifts, `Found ${visibleShifts.length} published shift(s)`);
    } catch (err) {
        console.error('My shifts error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/** Given a date string YYYY-MM-DD, return the previous day's date string. */
function getYesterday(dateStr: string): string {
    const d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() - 1);
    return d.toISOString().split('T')[0];
}
