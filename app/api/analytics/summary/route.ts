import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { getBusinessTimezone } from '@/lib/auth';
import { getDateInTimezone } from '@/lib/timezone-utils';

/**
 * GET /api/analytics/summary
 * 
 * Get dashboard summary stats
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('analytics', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const supabase = await createClient();
        const timezone = await getBusinessTimezone(authUser.business_id);
        const today = getDateInTimezone(new Date().toISOString(), timezone);

        const [
            { count: employeeCount },
            { count: pendingTimesheets },
            { count: pendingLeave },
            { count: shiftsToday },
            { data: timesheetsToday }
        ] = await Promise.all([
            supabase.from('Employee').select('*', { count: 'exact', head: true }).eq('business_id', authUser.business_id).eq('status', 'active'),
            supabase.from('TimeSheet').select('*', { count: 'exact', head: true }).eq('business_id', authUser.business_id).eq('status', 'pending'),
            supabase.from('LeaveRequest').select('*', { count: 'exact', head: true }).eq('business_id', authUser.business_id).eq('status', 'pending'),
            // Published, assigned shifts on the business's date (9.23).
            supabase.from('Shift').select('*', { count: 'exact', head: true }).eq('business_id', authUser.business_id).eq('shift_status', 'published').not('employee_id', 'is', null).eq('shift_date', today),
            supabase.from('TimeSheet').select('gross_pay').eq('business_id', authUser.business_id).eq('date', today)
        ]);

        const labourCostToday = timesheetsToday?.reduce((sum: number, t: any) => sum + Number(t.gross_pay), 0) ?? 0;

        return successResponse({
            active_employees: employeeCount ?? 0,
            pending_timesheets: pendingTimesheets ?? 0,
            pending_leave: pendingLeave ?? 0,
            shifts_today: shiftsToday ?? 0,
            estimated_labour_cost_today: Number(labourCostToday.toFixed(2)),
        });
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
