import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getBusinessTimezone } from '@/lib/auth';
import { getDateInTimezone } from '@/lib/timezone-utils';
import { datesBetween, shiftDateKey } from '@/lib/calendar-period';
import { normaliseCustomRange } from '@/lib/dashboard-period';
import { fetchAllRows } from '@/lib/supabase-paginate';

/**
 * GET /api/analytics/labour-time-trend
 * 
 * Generates trend report data for average labour time (hours).
 * Supports filtering by period ('weekly' | 'fortnightly' | 'monthly'), or an
 * explicit from/to (YYYY-MM-DD) range, which wins when both are valid,
 * and optional filtering by employee ('all' or specific employee_id).
 * 
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('analytics', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const periodParam = (searchParams.get('period') || 'weekly').toLowerCase();
        const employeeIdParam = searchParams.get('employee_id');
        const isEmployeeFiltered = Boolean(employeeIdParam && employeeIdParam !== 'all');

        const timezone = await getBusinessTimezone(authUser.business_id);
        const nowInBusiness = getDateInTimezone(new Date().toISOString(), timezone);

        const periodKey = (periodParam === 'monthly' || periodParam === 'month')
            ? 'monthly'
            : (periodParam === 'fortnightly' || periodParam === 'fortnight')
                ? 'fortnightly'
                : (periodParam === 'daily' || periodParam === 'today' || periodParam === 'day')
                    ? 'daily'
                    : 'weekly';

        // An explicit from/to (the owner dashboard's shared filter) wins over the
        // rolling period. normaliseCustomRange swaps an inverted pair and caps it at a year.
        const custom = normaliseCustomRange(searchParams.get('from') ?? '', searchParams.get('to') ?? '');
        const rollingDays = periodKey === 'monthly' ? 30 : periodKey === 'fortnightly' ? 14 : periodKey === 'daily' ? 1 : 7;
        const periodStartStr = custom?.from ?? shiftDateKey(nowInBusiness, -(rollingDays - 1));
        const periodEndStr = custom?.to ?? nowInBusiness;
        const rangeDates = datesBetween(periodStartStr, periodEndStr);
        const daysForPeriod = rangeDates.length;

        const supabase = await createClient();

        // If filtering by specific employee, verify employee info
        let employeeName: string = 'All Team Members';
        if (isEmployeeFiltered && employeeIdParam) {
            const { data: emp } = await supabase
                .from('Employee')
                .select('first_name, last_name, role_title')
                .eq('employee_id', employeeIdParam)
                .eq('business_id', authUser.business_id)
                .maybeSingle();

            if (emp) {
                employeeName = `${emp.first_name || ''} ${emp.last_name || ''}`.trim() || 'Employee';
            }
        }

        // Paged reads: PostgREST stops at 1000 rows, which a yearly range passes.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any PostgREST builder
        const byEmployee = (q: any) => (isEmployeeFiltered && employeeIdParam ? q.eq('employee_id', employeeIdParam) : q);

        const [records, shifts] = await Promise.all([
            fetchAllRows<{ timesheet_id: string; date: string; actual_hours: number | null; rostered_hours: number | null; employee_id: string | null; status: string | null }>(() => byEmployee(supabase
                .from('TimeSheet')
                .select('timesheet_id, date, actual_hours, rostered_hours, employee_id, status')
                .eq('business_id', authUser.business_id)
                .gte('date', periodStartStr)
                .lte('date', periodEndStr)
                .order('timesheet_id')), 'timesheets'),
            // Shifts are the fallback for dates with no timesheets yet (e.g. today)
            fetchAllRows<{ shift_id: string; shift_date: string; start_time: string | null; end_time: string | null; employee_id: string | null; shift_status: string | null }>(() => byEmployee(supabase
                .from('Shift')
                .select('shift_id, shift_date, start_time, end_time, employee_id, shift_status')
                .eq('business_id', authUser.business_id)
                .eq('shift_status', 'published')
                .not('employee_id', 'is', null)
                .gte('shift_date', periodStartStr)
                .lte('shift_date', periodEndStr)
                .order('shift_id')), 'roster shifts'),
        ]);

        // Group records by date
        const recordsByDate: Record<string, typeof records> = {};
        for (const r of records) {
            if (r.date) {
                if (!recordsByDate[r.date]) recordsByDate[r.date] = [];
                recordsByDate[r.date].push(r);
            }
        }

        // Group shifts by date
        const shiftsByDate: Record<string, typeof shifts> = {};
        for (const s of shifts) {
            if (s.shift_date) {
                const d = s.shift_date.slice(0, 10);
                if (!shiftsByDate[d]) shiftsByDate[d] = [];
                shiftsByDate[d].push(s);
            }
        }

        let totalPeriodHours = 0;
        let totalPeriodShifts = 0;
        const allDistinctStaff = new Set<string>();

        const chartData: Array<{
            date: string;
            fullDate: string;
            dayOfWeek: string;
            avg_hours: number;
            total_hours: number;
            staff_count: number;
            shifts: number;
        }> = [];

        for (let i = 0; i < daysForPeriod; i++) {
            const dateStr = rangeDates[i];
            const dayRecords = recordsByDate[dateStr] || [];

            let dayHours = 0;
            const dayStaffSet = new Set<string>();
            let dayShiftCount = dayRecords.length;

            if (dayRecords.length > 0) {
                for (const r of dayRecords) {
                    const actualH = Number(r.actual_hours ?? 0);
                    const rosteredH = Number(r.rostered_hours ?? 0);
                    const h = actualH > 0 ? actualH : (rosteredH > 0 ? rosteredH : 0);
                    dayHours += h;
                    if (r.employee_id) {
                        dayStaffSet.add(r.employee_id);
                        allDistinctStaff.add(r.employee_id);
                    }
                }
            } else {
                // If timesheets not yet generated (e.g. today or ungenerated recent dates), fallback to published shifts
                const dayShifts = shiftsByDate[dateStr] || [];
                dayShiftCount = dayShifts.length;
                for (const s of dayShifts) {
                    if (s.start_time && s.end_time) {
                        const start = new Date(s.start_time).getTime();
                        const end = new Date(s.end_time).getTime();
                        const h = Math.max(0, (end - start) / 3600000);
                        dayHours += h;
                        if (s.employee_id) {
                            dayStaffSet.add(s.employee_id);
                            allDistinctStaff.add(s.employee_id);
                        }
                    }
                }
            }

            totalPeriodHours += dayHours;
            totalPeriodShifts += dayShiftCount;
            const staffCount = dayStaffSet.size;

            // When viewing an individual employee: avg_hours is their total hours for that day.
            // When viewing all employees: avg_hours is the average hours per staff member working on that day.
            let avgHours = 0;
            if (isEmployeeFiltered) {
                avgHours = dayHours;
            } else {
                avgHours = staffCount > 0 ? dayHours / staffCount : 0;
            }

            const [y, m, d] = dateStr.split('-').map(Number);
            const dateObj = new Date(y, m - 1, d);
            const dayOfWeek = dateObj.toLocaleDateString('en-AU', { weekday: 'short' });
            const dayNum = dateObj.getDate();
            const monthStr = dateObj.toLocaleDateString('en-AU', { month: 'short' });

            const label = daysForPeriod === 1
                ? (dateStr === nowInBusiness ? `Today (${dayOfWeek})` : `${dayOfWeek} ${dayNum}`)
                : daysForPeriod <= 7
                    ? `${dayOfWeek} ${dayNum}`
                    : `${dayNum} ${monthStr}`;

            chartData.push({
                date: label,
                fullDate: dateStr,
                dayOfWeek,
                avg_hours: Number(avgHours.toFixed(1)),
                total_hours: Number(dayHours.toFixed(1)),
                staff_count: staffCount,
                shifts: dayRecords.length
            });
        }

        // Overall period average calculation:
        // Average hours per shift worked across the period
        const overallAvgHours = totalPeriodShifts > 0
            ? totalPeriodHours / totalPeriodShifts
            : 0;

        return successResponse({
            period: periodKey,
            employee_id: isEmployeeFiltered ? employeeIdParam : null,
            employee_name: employeeName,
            overall_avg_hours: Number(overallAvgHours.toFixed(1)),
            total_hours: Number(totalPeriodHours.toFixed(1)),
            total_shifts: totalPeriodShifts,
            active_staff_count: allDistinctStaff.size,
            chart_data: chartData
        });

    } catch (err) {
        return errorResponse(err instanceof Error ? err.message : 'Internal server error', 500);
    }
}
