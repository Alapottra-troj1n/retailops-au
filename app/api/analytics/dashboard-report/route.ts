import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getBusinessTimezone } from '@/lib/auth';
import { getDateInTimezone, createBusinessTimestamp } from '@/lib/timezone-utils';
import { datesBetween, shiftDateKey, toWeekStartDay } from '@/lib/calendar-period';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { fetchApprovedRows } from '@/lib/sales-approval';
import type { RateRow } from '@/lib/rate-history';
import {
    calculateAttendanceHoursByDate,
    calculateShiftHoursByDate,
    type RawAttendanceLogRow,
    type RawShiftRow,
} from '@/lib/labour-revenue-calc';
import {
    bucketsFor,
    grainFor,
    isDateKey,
    parsePeriod,
    rangeTitle,
    resolveDashboardRange,
    trendBuckets,
} from '@/lib/dashboard-period';
import {
    buildDailyMetrics,
    rangeTotals,
    rollUp,
    trendSeries,
    type ChecklistRow,
    type SalesDataRow,
    type ShiftSaleRow,
    type TimesheetRow,
} from '@/lib/dashboard-report';

const TREND_COUNT = 12;

type ChecklistItemRow = {
    status: string | null;
    Shift: { shift_date: string } | { shift_date: string }[] | null;
};

/**
 * GET /api/analytics/dashboard-report
 *
 * Everything the owner dashboard charts, for one filter selection: sales
 * (card / cash), labour hours (rostered / clocked / timesheet), labour cost
 * (timesheet gross pay + an estimate for days without timesheets), checklist
 * completion, and 12-week / 12-month trends ending with the selected period.
 * The arithmetic is in lib/dashboard-report.ts; this route only reads rows.
 *
 * Query params:
 *   period  daily | weekly (default) | fortnightly | monthly | quarterly | yearly | custom
 *   anchor  YYYY-MM-DD inside the wanted period (default: today, business time)
 *   from,to YYYY-MM-DD, for period=custom
 *
 * Access: Owner, Manager (analytics:read)
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('analytics', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);
        const businessId = authUser.business_id;

        const { searchParams } = new URL(request.url);
        const period = parsePeriod(searchParams.get('period'));

        const timezone = await getBusinessTimezone(businessId);
        const nowIso = new Date().toISOString();
        const today = getDateInTimezone(nowIso, timezone);
        const anchorParam = searchParams.get('anchor');
        const anchor = isDateKey(anchorParam) ? anchorParam : today;

        const db = createAdminClient();

        const [businessRes, weekStartRes] = await Promise.all([
            db.from('Business')
                .select('labour_threshold_min, labour_theshold_max')
                .eq('business_id', businessId)
                .maybeSingle(),
            // Separate read: a database without migration 036 has no such column,
            // and that must not take the thresholds down with it.
            db.from('Business')
                .select('pay_week_start_day')
                .eq('business_id', businessId)
                .maybeSingle(),
        ]);

        const weekStartsOn = toWeekStartDay((weekStartRes.data as { pay_week_start_day?: number | null } | null)?.pay_week_start_day);
        const range = resolveDashboardRange({
            period,
            anchor,
            customFrom: searchParams.get('from'),
            customTo: searchParams.get('to'),
            weekStartsOn,
        });
        const grain = grainFor(period, range);
        const buckets = bucketsFor(range, grain, weekStartsOn);
        // The trend ends at today when the selected range includes it, so a
        // Monthly view doesn't show the rest of the month as empty weeks.
        const trendEnd = range.from <= today && today < range.to ? today : range.to;
        const weeklyTrend = trendBuckets('week', trendEnd, TREND_COUNT, weekStartsOn);
        const monthlyTrend = trendBuckets('month', trendEnd, TREND_COUNT, weekStartsOn);

        // One window covers the selected range and both trends.
        const dataFrom = [range.from, weeklyTrend[0].from, monthlyTrend[0].from].sort()[0];
        const dataTo = [range.to, weeklyTrend.at(-1)!.to, monthlyTrend.at(-1)!.to].sort().at(-1)!;

        // Attendance is read across the whole window, not just the selected
        // range: days without timesheets are costed from it, and the trend and
        // the range cards must cost the same day the same way. (A first version
        // read less to save time, and the yearly cards and monthly trend
        // disagreed by tens of thousands of dollars on live data.)
        const attendanceFrom = dataFrom;
        const attendanceTo = dataTo < today ? dataTo : today;

        const logFrom = createBusinessTimestamp(shiftDateKey(attendanceFrom, -1), '00:00', timezone);
        const logTo = createBusinessTimestamp(shiftDateKey(attendanceTo, 1), '23:59', timezone);

        const [salesData, shiftSales, timesheets, shifts, attendance, employeesRes, checklistRows] = await Promise.all([
            fetchAllRows<SalesDataRow>(() => db
                .from('SalesData')
                .select('sales_date, total_sales')
                .eq('business_id', businessId)
                .gte('sales_date', dataFrom)
                .lte('sales_date', dataTo)
                .order('sales_date'), 'daily sales'),
            fetchApprovedRows<ShiftSaleRow>(() => db
                .from('ShiftSale')
                .select('trading_date, cash_sales, eftpos_sales, gross_sales')
                .eq('business_id', businessId)
                .gte('trading_date', dataFrom)
                .lte('trading_date', dataTo)
                .order('trading_date'), 'shift sales'),
            fetchAllRows<TimesheetRow>(() => db
                .from('TimeSheet')
                .select('timesheet_id, employee_id, date, gross_pay, actual_hours, status')
                .eq('business_id', businessId)
                .gte('date', dataFrom)
                .lte('date', dataTo)
                .order('timesheet_id'), 'timesheets'),
            fetchAllRows<RawShiftRow>(() => db
                .from('Shift')
                .select('shift_id, employee_id, shift_date, start_time, end_time, shift_status')
                .eq('business_id', businessId)
                .eq('shift_status', 'published')
                .not('employee_id', 'is', null)
                .gte('shift_date', range.from)
                .lte('shift_date', range.to)
                .order('shift_id'), 'roster shifts'),
            fetchAllRows<RawAttendanceLogRow>(() => db
                .from('AttendanceLog')
                .select('log_id, employee_id, event_type, timestamp')
                .eq('business_id', businessId)
                .gte('timestamp', logFrom)
                .lte('timestamp', logTo)
                .order('log_id'), 'attendance'),
            db.from('Employee')
                .select('employee_id, EmployeeRateHistory (weekday_rate, saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_rate, evening_start_time, evening_end_time, effective_from, effective_to)')
                .eq('business_id', businessId),
            fetchAllRows<ChecklistItemRow>(() => db
                .from('ShiftChecklistItem')
                .select('checklist_item_id, status, Shift!inner(shift_date, shift_status)')
                .eq('business_id', businessId)
                .eq('Shift.shift_status', 'published')
                .gte('Shift.shift_date', range.from)
                .lte('Shift.shift_date', range.to)
                .order('checklist_item_id'), 'checklist tasks'),
        ]);

        const rateMap: Record<string, RateRow[]> = {};
        for (const e of (employeesRes.data || []) as { employee_id: string; EmployeeRateHistory?: RateRow[] | null }[]) {
            rateMap[e.employee_id] = (e.EmployeeRateHistory || []) as RateRow[];
        }

        const checklist: ChecklistRow[] = checklistRows.map((r) => ({
            status: r.status,
            shift_date: (Array.isArray(r.Shift) ? r.Shift[0] : r.Shift)?.shift_date ?? '',
        }));

        const daily = buildDailyMetrics({
            dates: allDates(dataFrom, dataTo),
            today,
            salesData,
            shiftSales,
            timesheets,
            rosteredByEmp: calculateShiftHoursByDate(shifts, timezone),
            clockedByEmp: calculateAttendanceHoursByDate(attendance, timezone, nowIso),
            attendanceFrom,
            rateMap,
            checklist,
        });

        const totals = rangeTotals(daily, range.from, range.to);
        // `labour_theshold_max` is the column's real (misspelt) name.
        const business = businessRes.data as { labour_threshold_min?: number | null; labour_theshold_max?: number | null } | null;
        const thresholdMin = Number(business?.labour_threshold_min ?? 25);
        const thresholdMax = Number(business?.labour_theshold_max ?? 35);
        const pct = totals.labour_percentage;
        const alertStatus = pct === null ? 'normal'
            : pct > thresholdMax ? 'critical_high'
                : pct < thresholdMin ? 'critical_low' : 'normal';

        return successResponse({
            period,
            anchor,
            today,
            week_starts_on: weekStartsOn,
            range,
            title: rangeTitle(period, range),
            grain,
            buckets: rollUp(daily, buckets),
            totals,
            threshold_min: thresholdMin,
            threshold_max: thresholdMax,
            alert_status: alertStatus,
            trend: {
                weekly: trendSeries(daily, weeklyTrend, today),
                monthly: trendSeries(daily, monthlyTrend, today),
            },
            checklist: {
                // No checklist records waste yet; the dashboard shows a "not set up" state.
                waste: { tracked: false },
            },
        });
    } catch (err) {
        console.error('[Dashboard Report] Error:', err);
        return errorResponse(err instanceof Error ? err.message : 'Internal server error', 500);
    }
}

/**
 * Every date in the window. datesBetween caps at 366 days, and the window
 * (a year of custom range plus 12 trend months) can run longer, so this walks
 * in capped chunks.
 */
function allDates(from: string, to: string): string[] {
    const out: string[] = [];
    let cursor = from;
    while (cursor <= to) {
        const chunk = datesBetween(cursor, to);
        if (chunk.length === 0) break;
        out.push(...chunk);
        cursor = shiftDateKey(chunk[chunk.length - 1], 1);
    }
    return out;
}
