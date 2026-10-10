import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getScopedAuthUser, hasAccess } from '@/lib/permissions';
import { attachEmployeeNames } from '@/lib/employee-names';
import { successResponse, errorResponse } from '@/lib/api-helpers';

export async function GET(request: NextRequest) {
    try {
        // Scoped, so an Attendance add-on sees the team's requests on the
        // team pages and only its own on /employee/attendance.
        const authUser = await getScopedAuthUser('attendance', 'read');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const status = searchParams.get('status') || 'pending';
        let employee_id = searchParams.get('employee_id');

        // Security: If not manager/owner, force filter to own employee_id.
        // A custom role (or add-on) granted Attendance reviews these too —
        // PUT /api/attendance/requests/[id] already lets it decide them.
        const isManager =
            ['owner', 'manager'].includes(authUser.role) ||
            (authUser.role === 'custom' && hasAccess(authUser.permissions, 'attendance', 'read'));
        if (!isManager) {
            employee_id = authUser.employee_id || 'none';
        }

        const supabase = await createClient();

        let query = supabase
            .from('AttendanceEditRequest')
            .select(`
                *,
                Employee:employee_id(first_name, last_name, role_title),
                AttendanceLog:attendance_log_id(*)
            `)
            .eq('business_id', authUser.business_id);

        if (status !== 'all') {
            query = query.eq('status', status);
        }
        
        if (employee_id) {
            query = query.eq('employee_id', employee_id);
        }

        const { data, error } = await query.order('created_at', { ascending: false });

        if (error) {
            console.error('List edit requests error:', error);
            return errorResponse(error.message, 400);
        }

        // A custom reviewer's session cannot read colleagues' Employee rows,
        // so their names come back empty — fill in just the names.
        if (isManager && authUser.role === 'custom') {
            return successResponse(await attachEmployeeNames(data ?? [], authUser.business_id));
        }

        return successResponse(data);
    } catch (err) {
        console.error('List attendance requests error:', err);
        return errorResponse('Internal server error', 500);
    }
}
