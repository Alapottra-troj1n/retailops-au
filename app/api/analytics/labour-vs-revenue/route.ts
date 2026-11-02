import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getBusinessTimezone } from '@/lib/auth';
import { getDateInTimezone } from '@/lib/timezone-utils';
import { shiftDateKey } from '@/lib/calendar-period';

/**
 * GET /api/analytics/labour-vs-revenue
 * 
 * Calculate labour cost % against total sales with weekly, fortnightly, and monthly filtering.
 * Access: Owner, Manager
 * 
 * Query params:
 *   - period: 'weekly' | 'fortnightly' | 'monthly' (default: 'weekly')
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
        const nowInBusiness = getDateInTimezone(new Date().toISOString(), timezone);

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

        const supabase = await createClient();

        // Run queries in parallel
        const [
            businessResult,
            salesResult,
            timesheetsResult
        ] = await Promise.all([
            // 1. Fetch Business thresholds
            supabase
                .from('Business')
                .select('labour_threshold_min, labour_theshold_max')
                .eq('business_id', authUser.business_id)
                .single(),
            // 2. Fetch daily sales for the window
            supabase
                .from('SalesData')
                .select('sales_date, total_sales')
                .eq('business_id', authUser.business_id)
                .gte('sales_date', queryStart)
                .lte('sales_date', queryEnd),
            // 3. Fetch timesheets for the window
            supabase
                .from('TimeSheet')
                .select('date, gross_pay, actual_hours, rostered_hours')
                .eq('business_id', authUser.business_id)
                .gte('date', queryStart)
                .lte('date', queryEnd)
        ]);

        const business = businessResult.data;
        const sales = salesResult.data || [];
        const timesheets = timesheetsResult.data || [];

        if (salesResult.error) return errorResponse(salesResult.error.message);
        if (timesheetsResult.error) return errorResponse(timesheetsResult.error.message);

        // Group sales by date
        const salesByDate: Record<string, number> = {};
        for (const s of sales) {
            if (s.sales_date) {
                salesByDate[s.sales_date] = (salesByDate[s.sales_date] || 0) + Number(s.total_sales || 0);
            }
        }

        // Group labour cost and hours by date
        const labourByDate: Record<string, number> = {};
        const hoursByDate: Record<string, number> = {};
        for (const ts of timesheets) {
            if (ts.date) {
                labourByDate[ts.date] = (labourByDate[ts.date] || 0) + Number(ts.gross_pay || 0);
                const actualH = Number(ts.actual_hours ?? 0);
                const rosteredH = Number(ts.rostered_hours ?? 0);
                const h = actualH > 0 ? actualH : (rosteredH > 0 ? rosteredH : 0);
                hoursByDate[ts.date] = (hoursByDate[ts.date] || 0) + h;
            }
        }

        // Build chart breakdown for the requested period
        const chartData: Array<{
            date: string;
            fullDate: string;
            dayOfWeek: string;
            revenue: number;
            labour: number;
            labour_percentage: number;
        }> = [];

        for (let i = 0; i < daysForPeriod; i++) {
            const daysOffset = i - (daysForPeriod - 1);
            const dateStr = shiftDateKey(nowInBusiness, daysOffset);

            const rev = salesByDate[dateStr] || 0;
            const lab = labourByDate[dateStr] || 0;
            const pct = rev > 0 ? Number(((lab / rev) * 100).toFixed(1)) : 0;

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
                labour_percentage: pct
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

        const labourPercentage = totalRevenue > 0
            ? Number(((totalLabourCost / totalRevenue) * 100).toFixed(1))
            : 0;

        // Helper to sum metrics for standard periods (today, 7 days, 14 days, 30 days)
        const calcPeriodMetrics = (daysCount: number) => {
            let cost = 0;
            let rev = 0;
            let hours = 0;

            for (let i = 0; i < daysCount; i++) {
                const daysOffset = i - (daysCount - 1);
                const k = shiftDateKey(nowInBusiness, daysOffset);
                cost += labourByDate[k] || 0;
                rev += salesByDate[k] || 0;
                hours += hoursByDate[k] || 0;
            }

            cost = Number(cost.toFixed(2));
            rev = Number(rev.toFixed(2));

            return {
                cost,
                revenue: rev,
                hours: Number(hours.toFixed(1)),
                labour_percentage: rev > 0 ? Number(((cost / rev) * 100).toFixed(1)) : 0
            };
        };

        const todayMetrics = calcPeriodMetrics(1);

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
                weekly: calcPeriodMetrics(7),
                fortnightly: calcPeriodMetrics(14),
                monthly: calcPeriodMetrics(30)
            }
        });

    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
