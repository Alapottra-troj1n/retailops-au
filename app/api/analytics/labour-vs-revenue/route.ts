import { fetchApprovedRows } from '@/lib/sales-approval';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { buildDailyMetrics } from '@/lib/dashboard-report';
import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getBusinessTimezone } from '@/lib/auth';
import { getDateInTimezone, createBusinessTimestamp } from '@/lib/timezone-utils';
import { shiftDateKey } from '@/lib/calendar-period';
import { RateRow } from '@/lib/rate-history';
import {
    calculateAttendanceHoursByDate,
    calculateShiftHoursByDate,
    calculateLabourPercentage,
    calcPeriodMetrics,
    RawSalesDataRow,
    RawShiftSaleRow,
    RawTimeSheetRow,
    RawShiftRow,
    RawAttendanceLogRow
} from '@/lib/labour-revenue-calc';

/**
 * GET /api/analytics/labour-vs-revenue
 * 
 * Reconciles revenue (ShiftSale dockets + SalesData rollup) and labour costs
 * (finalized TimeSheet gross pay + live AttendanceLog & Shift estimation for current/ungenerated dates)
 * against total revenue with daily, weekly, fortnightly, and monthly filtering.
 * 
 * Access: Owner, Manager
 * 
 * Query params:
 *   - period: 'daily' | 'weekly' | 'fortnightly' | 'monthly' (default: 'weekly')
 *   - from, to: optional custom date range (YYYY-MM-DD)
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('analytics', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const periodParam = (searchParams.get('period') || 'weekly').toLowerCase();
        const customFrom = searchParams.get('from');
        const customTo = searchParams.get('to');

        const timezone = await getBusinessTimezone(authUser.business_id);
        const nowIso = new Date().toISOString();
        const nowInBusiness = getDateInTimezone(nowIso, timezone);

        // Standardise period key
        const periodKey = (periodParam === 'monthly' || periodParam === 'month')
            ? 'monthly'
            : (periodParam === 'fortnightly' || periodParam === 'fortnight')
                ? 'fortnightly'
                : (periodParam === 'daily' || periodParam === 'today' || periodParam === 'day')
                    ? 'daily'
                    : 'weekly';

        const daysForPeriod = periodKey === 'monthly' ? 30 : periodKey === 'fortnightly' ? 14 : periodKey === 'daily' ? 1 : 7;

        // Query up to 30 days ago to cover all periods for summary cards simultaneously
        const queryStart = customFrom || shiftDateKey(nowInBusiness, -29);
        const queryEnd = customTo || nowInBusiness;

        const db = createAdminClient();

        // Attendance timestamp window expanded by ±1 day to capture cross-midnight sessions
        const expandedStart = shiftDateKey(queryStart, -1);
        const expandedEnd = shiftDateKey(queryEnd, 1);
        const logStartTimestamp = createBusinessTimestamp(expandedStart, '00:00', timezone);
        const logEndTimestamp = createBusinessTimestamp(expandedEnd, '23:59', timezone);

        // Run queries in parallel
        const [
            businessResult,
            salesResult,
            shiftSalesResult,
            timesheetsResult,
            shiftsResult,
            attendanceResult,
            employeesResult
        ] = await Promise.all([
            // 1. Business thresholds
            db
                .from('Business')
                .select('labour_threshold_min, labour_theshold_max')
                .eq('business_id', authUser.business_id)
                .single(),
            // 2. SalesData (daily summary totals)
            db
                .from('SalesData')
                .select('sales_date, total_sales, cogs')
                .eq('business_id', authUser.business_id)
                .gte('sales_date', queryStart)
                .lte('sales_date', queryEnd),
            // 3. ShiftSale (approved only; cash + card / gross sales from shift dockets)
            fetchApprovedRows<RawShiftSaleRow>(() => db
                .from('ShiftSale')
                .select('trading_date, cash_sales, eftpos_sales, gross_sales, nett_sales')
                .eq('business_id', authUser.business_id)
                .gte('trading_date', queryStart)
                .lte('trading_date', queryEnd)
                .order('trading_date'), 'shift sales'),
            // 4. TimeSheet records (paged: PostgREST stops at 1000 rows)
            fetchAllRows<RawTimeSheetRow>(() => db
                .from('TimeSheet')
                .select('timesheet_id, employee_id, date, gross_pay, actual_hours, rostered_hours, status')
                .eq('business_id', authUser.business_id)
                .gte('date', queryStart)
                .lte('date', queryEnd)
                .order('timesheet_id'), 'timesheets'),
            // 5. Published Shifts for scheduled hours
            db
                .from('Shift')
                .select('shift_id, employee_id, shift_date, start_time, end_time, shift_status')
                .eq('business_id', authUser.business_id)
                .eq('shift_status', 'published')
                .not('employee_id', 'is', null)
                .gte('shift_date', queryStart)
                .lte('shift_date', queryEnd),
            // 6. Attendance logs for worked session calculation (paged)
            fetchAllRows<RawAttendanceLogRow>(() => db
                .from('AttendanceLog')
                .select('log_id, employee_id, event_type, timestamp')
                .eq('business_id', authUser.business_id)
                .gte('timestamp', logStartTimestamp)
                .lte('timestamp', logEndTimestamp)
                .order('log_id'), 'attendance'),
            // 7. Active employees and their pay rates
            db
                .from('Employee')
                .select(`
                    employee_id,
                    EmployeeRateHistory (
                        weekday_rate,
                        saturday_multiplier,
                        sunday_multiplier,
                        public_holiday_multiplier,
                        evening_rate,
                        evening_start_time,
                        evening_end_time,
                        effective_from,
                        effective_to
                    )
                `)
                .eq('business_id', authUser.business_id)
        ]);

        if (salesResult.error) return errorResponse(salesResult.error.message);

        const business = businessResult.data;
        const salesRows = (salesResult.data || []) as RawSalesDataRow[];
        const shiftSaleRows = shiftSalesResult;
        const timesheets = timesheetsResult;
        const shifts = (shiftsResult.data || []) as RawShiftRow[];
        const attendanceLogs = attendanceResult;
        const employees = (employeesResult.data || []) as Array<{
            employee_id: string;
            EmployeeRateHistory?: RateRow[];
        }>;

        // Build list of dates across 30 days to compute multi-period stats simultaneously
        const allDatesInWindow: string[] = [];
        for (let i = 0; i < 30; i++) {
            const daysOffset = i - 29;
            allDatesInWindow.push(shiftDateKey(nowInBusiness, daysOffset));
        }

        // 2. Map employee rates
        const employeeRateMap: Record<string, RateRow[]> = {};
        for (const emp of employees) {
            if (emp.employee_id) {
                employeeRateMap[emp.employee_id] = (emp.EmployeeRateHistory || []) as RateRow[];
            }
        }

        // Same engine as the owner dashboard (lib/dashboard-report.ts), so the two
        // can never disagree. It replaced reconcileDailyRevenue + calculateDailyLabour
        // here on 2026-11-06 after a live comparison found this route:
        //  - charging TODAY at max(clocked, rostered): shift time not yet worked;
        //  - (the dashboard, briefly) taking "No Pay Rate Set" $0 timesheets at $0.
        // Revenue already matched the raw data to the cent and still does.
        const daily = buildDailyMetrics({
            dates: allDatesInWindow,
            today: nowInBusiness,
            salesData: salesRows,
            shiftSales: shiftSaleRows,
            timesheets,
            rosteredByEmp: calculateShiftHoursByDate(shifts, timezone),
            clockedByEmp: calculateAttendanceHoursByDate(attendanceLogs, timezone, nowIso),
            attendanceFrom: allDatesInWindow[0],
            rateMap: employeeRateMap,
            checklist: [],
        });
        const revenueByDate: Record<string, number> = {};
        const labourByDate: Record<string, number> = {};
        const hoursByDate: Record<string, number> = {};
        for (const [d, m] of Object.entries(daily)) {
            revenueByDate[d] = m.sales;
            labourByDate[d] = Number((m.timesheet_cost + m.estimated_cost).toFixed(2));
            // Hours worked: timesheet hours where generated, else clocked hours.
            hoursByDate[d] = m.timesheet_hours > 0 ? m.timesheet_hours : m.clocked_hours;
        }

        // 5. Build chart breakdown for the requested period
        const chartData: Array<{
            date: string;
            fullDate: string;
            dayOfWeek: string;
            revenue: number;
            labour: number;
            labour_percentage: number;
            hours: number;
        }> = [];

        for (let i = 0; i < daysForPeriod; i++) {
            const daysOffset = i - (daysForPeriod - 1);
            const dateStr = shiftDateKey(nowInBusiness, daysOffset);

            const rev = revenueByDate[dateStr] || 0;
            const lab = labourByDate[dateStr] || 0;
            const hrs = hoursByDate[dateStr] || 0;
            const pct = calculateLabourPercentage(lab, rev);

            const [y, m, d] = dateStr.split('-').map(Number);
            const dateObj = new Date(y, m - 1, d);
            const dayOfWeek = dateObj.toLocaleDateString('en-AU', { weekday: 'short' });
            const dayNum = dateObj.getDate();
            const monthStr = dateObj.toLocaleDateString('en-AU', { month: 'short' });

            const label = daysForPeriod === 1
                ? `Today (${dayOfWeek})`
                : daysForPeriod <= 7
                    ? `${dayOfWeek} ${dayNum}`
                    : `${dayNum} ${monthStr}`;

            chartData.push({
                date: label,
                fullDate: dateStr,
                dayOfWeek,
                revenue: Number(rev.toFixed(2)),
                labour: Number(lab.toFixed(2)),
                labour_percentage: pct,
                hours: Number(hrs.toFixed(1))
            });
        }

        // Calculate totals for requested period
        let totalRevenue = 0;
        let totalLabourCost = 0;
        for (const item of chartData) {
            totalRevenue += item.revenue;
            totalLabourCost += item.labour;
        }

        totalRevenue = Number(totalRevenue.toFixed(2));
        totalLabourCost = Number(totalLabourCost.toFixed(2));
        const labourPercentage = calculateLabourPercentage(totalLabourCost, totalRevenue);

        // Multi-period rollups
        const todayMetrics = calcPeriodMetrics(1, labourByDate, revenueByDate, hoursByDate, nowInBusiness);

        const thresholdMin = business?.labour_threshold_min ?? 25;
        const thresholdMax = business?.labour_theshold_max ?? 35;

        let status = 'normal';
        if (labourPercentage > thresholdMax) status = 'critical_high';
        else if (labourPercentage < thresholdMin && totalRevenue > 0) status = 'critical_low';

        return successResponse({
            period: periodKey,
            total_labour: totalLabourCost,
            total_revenue: totalRevenue,
            labour_percentage: labourPercentage,
            threshold_min: thresholdMin,
            threshold_max: thresholdMax,
            alert_status: status,
            chart_data: chartData,
            labour_by_period: {
                today: todayMetrics,
                daily: todayMetrics,
                weekly: calcPeriodMetrics(7, labourByDate, revenueByDate, hoursByDate, nowInBusiness),
                fortnightly: calcPeriodMetrics(14, labourByDate, revenueByDate, hoursByDate, nowInBusiness),
                monthly: calcPeriodMetrics(30, labourByDate, revenueByDate, hoursByDate, nowInBusiness)
            }
        });

    } catch (err) {
        return errorResponse(err instanceof Error ? err.message : 'Internal server error', 500);
    }
}
