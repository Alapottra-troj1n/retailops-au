import { approvedSalesQuery } from '@/lib/sales-approval';
import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole, getBusinessTimezone } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getDateInTimezone, createBusinessTimestamp } from '@/lib/timezone-utils';
import { businessNow } from '@/lib/business-time';
import { shiftDateKey } from '@/lib/calendar-period';
import { reconcileDailyRevenue } from '@/lib/labour-revenue-calc';

/**
 * GET /api/dashboard/summary
 *
 * Aggregates all manager + owner dashboard data in a single server-side request.
 * For managers, replaces 6 parallel client-side API calls.
 * For owners, replaces 4-5 parallel client-side API calls.
 *
 * Query params:
 *   ?role=owner  — includes compliance, daily orders, and manager swap approvals
 *
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('dashboard', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const isOwner = searchParams.get('role') === 'owner' || authUser.role === 'owner';

        const supabase = await createClient();
        const timezone = await getBusinessTimezone(authUser.business_id);
        const today = getDateInTimezone(new Date().toISOString(), timezone);
        // Business wall-clock time: Shift.start_time is stored business-local,
        // so comparing it with a UTC ISO string was ~10 hours off (9.23).
        const now = businessNow(timezone);
        const chartStart = shiftDateKey(today, -6);

        // --- Base queries (shared by manager + owner) ---
        const baseQueries = [
            // 1. Active employee count
            supabase
                .from('Employee')
                .select('*', { count: 'exact', head: true })
                .eq('business_id', authUser.business_id)
                .eq('status', 'active'),

            // 2. Pending timesheets count
            supabase
                .from('TimeSheet')
                .select('*', { count: 'exact', head: true })
                .eq('business_id', authUser.business_id)
                .eq('status', 'pending'),

            // 3. Pending leave count
            supabase
                .from('LeaveRequest')
                .select('*', { count: 'exact', head: true })
                .eq('business_id', authUser.business_id)
                .eq('status', 'pending'),

            // 4. Shifts today count — published and assigned only (9.23): drafts
            // were never announced and unassigned shifts are on nobody's roster.
            supabase
                .from('Shift')
                .select('shift_id, start_time, end_time, employee_id', { count: 'exact' })
                .eq('business_id', authUser.business_id)
                .eq('shift_status', 'published')
                .not('employee_id', 'is', null)
                .eq('shift_date', today),

            // 5. Labour cost today
            supabase
                .from('TimeSheet')
                .select('gross_pay')
                .eq('business_id', authUser.business_id)
                .eq('date', today),

            // 6. Pending timesheets preview (first 5)
            supabase
                .from('TimeSheet')
                .select('timesheet_id, date, actual_hours, status, employee_id, Employee:employee_id(first_name, last_name)')
                .eq('business_id', authUser.business_id)
                .eq('status', 'pending')
                .order('date', { ascending: false })
                .limit(5),

            // 7. Pending leave preview (first 5)
            supabase
                .from('LeaveRequest')
                .select('request_id, start_date, end_date, status, employee_id, Employee:employee_id(first_name, last_name)')
                .eq('business_id', authUser.business_id)
                .eq('status', 'pending')
                .order('created_at', { ascending: false })
                .limit(5),

            // 8. Pending swap approvals
            supabase
                .from('ShiftSwapRequest')
                .select('request_id, status, target_employee_id, requester_id, Shift:shift_id(start_time, end_time)')
                .eq('business_id', authUser.business_id)
                .eq('status', 'pending_approval')
                .not('target_employee_id', 'is', null),

            // 9. Next upcoming shift (manager's own, or null for owner)
            supabase
                .from('Shift')
                .select('shift_id, start_time, end_time, ShiftChecklistItem(count)')
                .eq('business_id', authUser.business_id)
                .eq('employee_id', authUser.employee_id ?? 'none')
                .eq('shift_status', 'published')
                .gt('start_time', now)
                .order('start_time', { ascending: true })
                .limit(1),

            // 10. SalesData for labour vs revenue chart (last 7 days)
            supabase
                .from('SalesData')
                .select('sales_date, total_sales')
                .eq('business_id', authUser.business_id)
                .gte('sales_date', chartStart)
                .lte('sales_date', today),

            // 10b. ShiftSale for labour vs revenue chart (last 7 days)
            approvedSalesQuery(() => supabase
                .from('ShiftSale')
                .select('trading_date, cash_sales, eftpos_sales, gross_sales')
                .eq('business_id', authUser.business_id)
                .gte('trading_date', chartStart)
                .lte('trading_date', today)),

            // 11. Clock-ins today, for the Attendance card (distinct employees counted below)
            supabase
                .from('AttendanceLog')
                .select('employee_id')
                .eq('business_id', authUser.business_id)
                .eq('event_type', 'CLOCK_IN')
                .gte('timestamp', createBusinessTimestamp(today, '00:00', timezone)),

            // 12. Tasks on today's published shifts, for the Task Management card
            supabase
                .from('ShiftChecklistItem')
                .select('status, Shift!inner(shift_date, shift_status)')
                .eq('business_id', authUser.business_id)
                .eq('Shift.shift_date', today)
                .eq('Shift.shift_status', 'published'),
        ] as const;

        // --- Owner-specific queries ---
        const ownerQueries = isOwner ? [
            // 11. Compliance: Business ABN
            supabase
                .from('Business')
                .select('abn')
                .eq('business_id', authUser.business_id)
                .maybeSingle(),

            // 12. Compliance: Xero integration
            supabase
                .from('XeroConfig')
                .select('tenant_id')
                .eq('business_id', authUser.business_id)
                .maybeSingle(),

            // 13. Compliance: Active employees for rate check
            supabase
                .from('Employee')
                .select('employee_id')
                .eq('business_id', authUser.business_id)
                .eq('status', 'active'),

            // 14. Compliance: Overdue timesheets (pending > 7 days)
            supabase
                .from('TimeSheet')
                .select('*', { count: 'exact', head: true })
                .eq('business_id', authUser.business_id)
                .eq('status', 'pending')
                .lt('created_at', new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()),

            // 15. Daily orders for today
            supabase
                .from('DailyOrderTask')
                .select('order_task_id, order_status, comment_reason')
                .eq('business_id', authUser.business_id)
                .eq('order_date', today),
        ] as const : [];

        // Fire all queries in a single parallel batch
        const allResults = await Promise.all([...baseQueries, ...ownerQueries]);

        const [
            employeeCountRes,
            pendingTimesheetsCountRes,
            pendingLeaveCountRes,
            shiftsTodayCountRes,
            labourCostTodayRes,
            pendingTimesheetsPreviewRes,
            pendingLeavePreviewRes,
            pendingSwapsRes,
            myShiftsRes,
            labourVsRevenueRes,
            shiftSalesRes,
            clockInsTodayRes,
            tasksTodayRes,
            ...ownerResults
        ] = allResults;

        // --- Build shared data ---
        const clockedInToday = new Set(
            ((clockInsTodayRes as any).data ?? []).map((l: any) => l.employee_id)
        ).size;
        const tasksToday = (tasksTodayRes as any).data ?? [];
        const tasksDoneToday = tasksToday.filter((t: any) => t.status === 'done').length;

        let labourCostToday = (labourCostTodayRes as any).data?.reduce(
            (sum: number, t: any) => sum + Number(t.gross_pay ?? 0), 0
        ) ?? 0;

        // If timesheet gross pay is not yet finalized for today, estimate from today's scheduled shifts
        if (labourCostToday === 0 && (shiftsTodayCountRes as any).data?.length > 0) {
            const todayShifts = (shiftsTodayCountRes as any).data || [];
            for (const s of todayShifts) {
                if (s.start_time && s.end_time) {
                    const start = new Date(s.start_time).getTime();
                    const end = new Date(s.end_time).getTime();
                    const h = Math.max(0, (end - start) / 3600000);
                    labourCostToday += h * 30; // standard benchmark hourly rate
                }
            }
        }

        // 7-day chart dates
        const chartDates: string[] = [];
        for (let i = 0; i < 7; i++) {
            chartDates.push(shiftDateKey(today, i - 6));
        }

        // Reconcile sales across ShiftSale and SalesData
        const salesByDate = reconcileDailyRevenue(
            (labourVsRevenueRes as any).data || [],
            (shiftSalesRes as any).data || [],
            chartDates
        );

        const { data: labourSheets } = await supabase
            .from('TimeSheet')
            .select('date, gross_pay')
            .eq('business_id', authUser.business_id)
            .gte('date', chartStart)
            .lte('date', today);

        const labourByDate: Record<string, number> = {};
        (labourSheets || []).forEach((ts: any) => {
            labourByDate[ts.date] = (labourByDate[ts.date] || 0) + Number(ts.gross_pay ?? 0);
        });

        // Ensure today's labour is reflected on the 7-day chart
        if (!labourByDate[today] || labourByDate[today] === 0) {
            labourByDate[today] = labourCostToday;
        }

        const chartData: Array<{ date: string; revenue: number; labour: number }> = [];
        for (const dateStr of chartDates) {
            const [y, m, d] = dateStr.split('-').map(Number);
            const dateObj = new Date(y, m - 1, d);
            chartData.push({
                date: dateObj.toLocaleDateString('en-AU', { weekday: 'short' }),
                revenue: salesByDate[dateStr] || 0,
                labour: labourByDate[dateStr] || 0,
            });
        }

        // Swap requester enrichment
        const swaps = (pendingSwapsRes as any).data ?? [];
        const requesterIds = [...new Set(swaps.map((s: any) => s.requester_id).filter(Boolean))] as string[];
        const requesterMap = new Map<string, any>();

        if (requesterIds.length > 0) {
            const { data: reqEmps } = await supabase
                .from('Employee')
                .select('employee_id, first_name, last_name, user_id')
                .in('employee_id', requesterIds);

            const empUserIds = (reqEmps || []).map((e: { user_id: any; }) => e.user_id).filter(Boolean);
            let roleMap = new Map<string, string>();

            if (empUserIds.length > 0) {
                const { data: userRoles } = await supabase
                    .from('User')
                    .select('user_id, role')
                    .in('user_id', empUserIds);
                (userRoles || []).forEach((u: any) => roleMap.set(u.user_id, u.role));
            }

            (reqEmps || []).forEach((e: any) => {
                requesterMap.set(e.employee_id, {
                    first_name: e.first_name,
                    last_name: e.last_name,
                    User: [{ role: roleMap.get(e.user_id) || 'employee' }]
                });
            });
        }

        const enrichedSwaps = swaps.map((swap: any) => ({
            ...swap,
            Requester: requesterMap.get(swap.requester_id) ?? null,
        }));

        const totalRev = chartData.reduce((s, r) => s + r.revenue, 0);
        const totalLab = chartData.reduce((s, r) => s + r.labour, 0);
        const labourPercentage = totalRev > 0 ? parseFloat(((totalLab / totalRev) * 100).toFixed(1)) : null;

        // --- Owner-specific processing ---
        let complianceData: any = null;
        let dailyOrdersData: any[] = [];

        if (isOwner && ownerResults.length >= 5) {
            const businessRes = ownerResults[0] as any;
            const xeroRes = ownerResults[1] as any;
            const empRes = ownerResults[2] as any;
            const overdueRes = ownerResults[3] as any;
            const ordersRes = ownerResults[4] as any;

            dailyOrdersData = ordersRes.data ?? [];

            // Build compliance score
            const alerts: string[] = [];
            let score = 100;

            if (!businessRes.data?.abn) { score -= 30; alerts.push('ABN/ACN missing from business profile.'); }
            if (!xeroRes.data?.tenant_id) { score -= 10; alerts.push('Xero integration not connected.'); }
            if ((overdueRes as any).count > 0) { score -= 10; alerts.push(`${(overdueRes as any).count} timesheets pending approval for more than 7 days.`); }

            const empList = empRes.data ?? [];
            if (empList.length > 0) {
                // Check pay rates using admin client (same as compliance route)
                const adminClient = createAdminClient();
                const { data: rates } = await adminClient
                    .from('EmployeeRateHistory')
                    .select('employee_id')
                    .in('employee_id', empList.map((e: any) => e.employee_id))
                    .eq('business_id', authUser.business_id);
                const rateMap = new Set(rates?.map((r: any) => r.employee_id) || []);
                const missing = empList.filter((e: any) => !rateMap.has(e.employee_id));
                if (missing.length > 0) { score -= 20; alerts.push(`${missing.length} employees missing base pay rates.`); }
            } else {
                score -= 10;
                alerts.push('No active employees found in the system.');
            }

            complianceData = {
                score: Math.max(0, score),
                status: score < 60 ? 'critical' : score < 90 ? 'warning' : 'healthy',
                alerts,
            };
        }

        return successResponse({
            summary: {
                active_employees: (employeeCountRes as any).count ?? 0,
                pending_timesheets: (pendingTimesheetsCountRes as any).count ?? 0,
                pending_leave: (pendingLeaveCountRes as any).count ?? 0,
                shifts_today: (shiftsTodayCountRes as any).count ?? 0,
                estimated_labour_cost_today: Number(labourCostToday.toFixed(2)),
                clocked_in_today: clockedInToday,
                tasks_today: tasksToday.length,
                tasks_done_today: tasksDoneToday,
            },
            labour_analytics: {
                labour_percentage: labourPercentage,
                threshold_min: 25,
                threshold_max: 35,
                chart_data: chartData,
            },
            pending_timesheets: (pendingTimesheetsPreviewRes as any).data ?? [],
            pending_leave: (pendingLeavePreviewRes as any).data ?? [],
            pending_swaps: enrichedSwaps,
            next_shift: (myShiftsRes as any).data?.[0] ?? null,
            // Owner-only fields (null for managers)
            compliance: complianceData,
            daily_orders: dailyOrdersData,
        });
    } catch (err: any) {
        console.error('[Dashboard Summary] Error:', err);
        return errorResponse('Internal server error', 500);
    }
}
