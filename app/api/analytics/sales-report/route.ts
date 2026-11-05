import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getBusinessTimezone } from '@/lib/auth';
import { getDateInTimezone } from '@/lib/timezone-utils';
import { shiftDateKey } from '@/lib/calendar-period';
import { approvedSalesQuery } from '@/lib/sales-approval';

/**
 * GET /api/analytics/sales-report
 * 
 * Aggregates daily sales performance, payment split (card vs cash),
 * and transaction volumes with weekly, fortnightly, and monthly filtering.
 * 
 * Access: Owner, Manager
 * 
 * Query params:
 *   - period: 'weekly' | 'fortnightly' | 'monthly' (default: 'weekly')
 *   - from, to: optional custom date range (YYYY-MM-DD)
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('sales', 'read', 'owner', 'manager');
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
        const periodStartStr = customFrom || shiftDateKey(nowInBusiness, -(daysForPeriod - 1));
        const periodEndStr = customTo || nowInBusiness;

        const supabase = await createClient();

        // Run queries in parallel
        const [salesDataResult, shiftSalesResult] = await Promise.all([
            // 1. Fetch SalesData (daily summary totals)
            supabase
                .from('SalesData')
                .select('sales_date, total_sales, cogs')
                .eq('business_id', authUser.business_id)
                .gte('sales_date', periodStartStr)
                .lte('sales_date', periodEndStr),
            // 2. Fetch ShiftSale (docket breakdown: cash, card, GST, transaction count)
            approvedSalesQuery(() => supabase
                .from('ShiftSale')
                .select(`
                    trading_date,
                    cash_sales,
                    eftpos_sales,
                    gst_collected,
                    cash_count,
                    eftpos_count
                `)
                .eq('business_id', authUser.business_id)
                .gte('trading_date', periodStartStr)
                .lte('trading_date', periodEndStr)),
        ]);

        if (salesDataResult.error) return errorResponse(salesDataResult.error.message);
        if (shiftSalesResult.error) return errorResponse(shiftSalesResult.error.message);

        const salesDataRows = salesDataResult.data || [];
        const shiftSalesRows = shiftSalesResult.data || [];

        // Map SalesData by date
        const salesDataByDate: Record<string, { total_sales: number; cogs: number }> = {};
        for (const s of salesDataRows) {
            if (s.sales_date) {
                salesDataByDate[s.sales_date] = {
                    total_sales: Number(s.total_sales || 0),
                    cogs: Number(s.cogs || 0)
                };
            }
        }

        // Aggregate ShiftSale by date
        const shiftSalesByDate: Record<string, {
            cash: number;
            card: number;
            gst: number;
            transactions: number;
            has_shifts: boolean;
        }> = {};

        for (const shift of shiftSalesRows) {
            if (shift.trading_date) {
                const date = shift.trading_date;
                if (!shiftSalesByDate[date]) {
                    shiftSalesByDate[date] = {
                        cash: 0,
                        card: 0,
                        gst: 0,
                        transactions: 0,
                        has_shifts: true
                    };
                }
                shiftSalesByDate[date].cash += Number(shift.cash_sales || 0);
                shiftSalesByDate[date].card += Number(shift.eftpos_sales || 0);
                shiftSalesByDate[date].gst += Number(shift.gst_collected || 0);
                shiftSalesByDate[date].transactions +=
                    (Number(shift.cash_count || 0) + Number(shift.eftpos_count || 0));
            }
        }

        // Build chart breakdown
        const chartData: Array<{
            date: string;
            fullDate: string;
            dayOfWeek: string;
            total_sales: number;
            card_sales: number;
            cash_sales: number;
            gst_collected: number;
            transactions: number;
        }> = [];

        let totalPeriodSales = 0;
        let totalPeriodCard = 0;
        let totalPeriodCash = 0;
        let totalPeriodGst = 0;
        let totalPeriodTransactions = 0;
        let activeTradingDays = 0;

        for (let i = 0; i < daysForPeriod; i++) {
            const daysOffset = i - (daysForPeriod - 1);
            const dateStr = shiftDateKey(nowInBusiness, daysOffset);

            const shifts = shiftSalesByDate[dateStr];
            const salesSummary = salesDataByDate[dateStr];

            let dayCash = 0;
            let dayCard = 0;
            let dayTotal = 0;
            let dayGst = 0;
            let dayTransactions = 0;

            if (shifts && shifts.has_shifts) {
                dayCash = Number(shifts.cash.toFixed(2));
                dayCard = Number(shifts.card.toFixed(2));
                dayTotal = Number((dayCash + dayCard).toFixed(2));
                dayGst = Number(shifts.gst.toFixed(2));
                dayTransactions = shifts.transactions;
            } else if (salesSummary) {
                dayTotal = Number(salesSummary.total_sales.toFixed(2));
                dayCard = dayTotal; // Default tender allocation if shift breakdown not entered
                dayCash = 0;
            }

            if (dayTotal > 0) {
                activeTradingDays++;
            }

            totalPeriodSales += dayTotal;
            totalPeriodCard += dayCard;
            totalPeriodCash += dayCash;
            totalPeriodGst += dayGst;
            totalPeriodTransactions += dayTransactions;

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
                total_sales: Number(dayTotal.toFixed(2)),
                card_sales: Number(dayCard.toFixed(2)),
                cash_sales: Number(dayCash.toFixed(2)),
                gst_collected: Number(dayGst.toFixed(2)),
                transactions: dayTransactions
            });
        }

        totalPeriodSales = Number(totalPeriodSales.toFixed(2));
        totalPeriodCard = Number(totalPeriodCard.toFixed(2));
        totalPeriodCash = Number(totalPeriodCash.toFixed(2));
        totalPeriodGst = Number(totalPeriodGst.toFixed(2));

        const avgDailySales = daysForPeriod > 0
            ? Number((totalPeriodSales / daysForPeriod).toFixed(2))
            : 0;

        const cardPercentage = totalPeriodSales > 0
            ? Number(((totalPeriodCard / totalPeriodSales) * 100).toFixed(1))
            : 0;

        const cashPercentage = totalPeriodSales > 0
            ? Number(((totalPeriodCash / totalPeriodSales) * 100).toFixed(1))
            : 0;

        const avgTransactionValue = totalPeriodTransactions > 0
            ? Number((totalPeriodSales / totalPeriodTransactions).toFixed(2))
            : 0;

        return successResponse({
            period: periodKey,
            start_date: periodStartStr,
            end_date: periodEndStr,
            total_sales: totalPeriodSales,
            card_sales: totalPeriodCard,
            cash_sales: totalPeriodCash,
            gst_collected: totalPeriodGst,
            transaction_count: totalPeriodTransactions,
            avg_daily_sales: avgDailySales,
            avg_transaction_value: avgTransactionValue,
            card_percentage: cardPercentage,
            cash_percentage: cashPercentage,
            active_trading_days: activeTradingDays,
            chart_data: chartData
        });

    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}

