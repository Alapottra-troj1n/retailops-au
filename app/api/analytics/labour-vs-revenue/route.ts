import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getBusinessTimezone } from '@/lib/auth';
import { getDateInTimezone } from '@/lib/timezone-utils';

/**
 * GET /api/analytics/labour-vs-revenue
 * 
 * Calculate labour cost % against total sales
 * Access: Owner
 * 
 * Query params: from, to (YYYY-MM-DD)
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('analytics', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const from = searchParams.get('from');
        const to = searchParams.get('to');

        const timezone = await getBusinessTimezone(authUser.business_id);
        const nowInBusiness = getDateInTimezone(new Date().toISOString(), timezone);
        const [currYear, currMonth, currDay] = nowInBusiness.split('-').map(Number);

        // Default to current month if not specified
        const defaultFrom = from || `${currYear}-${String(currMonth).padStart(2, '0')}-01`;
        const defaultTo = to || new Date(currYear, currMonth, 0).toISOString().split('T')[0];

        // Generate Daily Breakdown bounds for the last 7 days (including today)
        const businessDate = new Date(currYear, currMonth - 1, currDay);
        const sevenDaysAgo = new Date(businessDate);
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
        
        const chartStart = sevenDaysAgo.toISOString().split('T')[0];
        const chartEnd = nowInBusiness;

        const supabase = await createClient();

        // Run all queries in parallel
        const [
            businessResult,
            linesResult,
            salesResult,
            dailySalesResult,
            dailySheetsResult
        ] = await Promise.all([
            // 1. Fetch Business thresholds
            supabase.from('Business').select('labour_threshold_min, labour_theshold_max').eq('business_id', authUser.business_id).single(),
            // 2. Fetch total wages from PayrollLine for the period
            supabase.from('PayrollLine').select('gross_wages, Payroll!inner(*)').eq('Payroll.business_id', authUser.business_id).gte('Payroll.period_start', defaultFrom).lte('Payroll.period_end', defaultTo),
            // 3. Fetch total sales from SalesData
            supabase.from('SalesData').select('total_sales').eq('business_id', authUser.business_id).gte('sales_date', defaultFrom).lte('sales_date', defaultTo),
            // 5a. Daily breakdown sales
            supabase.from('SalesData').select('sales_date, total_sales').eq('business_id', authUser.business_id).gte('sales_date', chartStart).lte('sales_date', chartEnd),
            // 5b. Daily breakdown timesheets
            supabase.from('TimeSheet').select('date, gross_pay').eq('business_id', authUser.business_id).gte('date', chartStart).lte('date', chartEnd)
        ]);

        const { data: business } = businessResult;
        const { data: lines, error: lineError } = linesResult;
        const { data: sales, error: sError } = salesResult;
        const { data: dailySales } = dailySalesResult;
        const { data: dailySheets } = dailySheetsResult;

        if (lineError) return errorResponse(lineError.message);
        if (sError) return errorResponse(sError.message);

        const totalLabourCost = (lines || []).reduce((sum: number, l: any) => sum + Number(l.gross_wages), 0);
        const totalRevenue = (sales || []).reduce((sum: number, s: any) => sum + Number(s.total_sales), 0);

        // 4. Calculate Percentage
        const labourPercentage = totalRevenue > 0
            ? (totalLabourCost / totalRevenue) * 100
            : 0;

        // Determine Alert Status
        let status = 'normal';
        if (business) {
            if (labourPercentage > (business.labour_theshold_max ?? 50)) status = 'critical_high';
            else if (labourPercentage < (business.labour_threshold_min ?? 10)) status = 'critical_low';
        }

        const dailyBreakdown: Array<{ date: string; labour: number; revenue: number }> = [];

        // Group by date
        const salesByDate = (dailySales || []).reduce((acc: any, s: any) => {
            acc[s.sales_date] = (acc[s.sales_date] || 0) + Number(s.total_sales);
            return acc;
        }, {});

        const labourByDate = (dailySheets || []).reduce((acc: any, s: any) => {
            acc[s.date] = (acc[s.date] || 0) + Number(s.gross_pay);
            return acc;
        }, {});

        for (let i = 0; i < 7; i++) {
            const d = new Date(sevenDaysAgo);
            d.setDate(d.getDate() + i);
            const dateStr = d.toISOString().split('T')[0];
            const displayDate = d.toLocaleDateString('en-AU', { weekday: 'short' });
            
            dailyBreakdown.push({
                date: displayDate,
                revenue: salesByDate[dateStr] || 0,
                labour: labourByDate[dateStr] || 0
            });
        }

        return successResponse({
            total_labour: Number(totalLabourCost.toFixed(2)),
            total_revenue: Number(totalRevenue.toFixed(2)),
            labour_percentage: Number(labourPercentage.toFixed(2)),
            threshold_min: business?.labour_threshold_min ?? 10,
            threshold_max: business?.labour_theshold_max ?? 50,
            alert_status: status,
            chart_data: dailyBreakdown
        });

    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
