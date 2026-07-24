import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';

export async function GET() {
    try {
        const supabase = createAdminClient();
        const employeeId = "GPP0008";
        const businessId = "12fb566e-3c5b-4dd3-8efb-09db2a7375e6";

        const { data: logs, error } = await supabase
            .from('AttendanceLog')
            .select('*, Employee:employee_id(first_name, last_name)')
            .eq('employee_id', employeeId)
            .eq('business_id', businessId)
            .gte('timestamp', '2026-07-23T00:00:00Z')
            .lte('timestamp', '2026-07-25T23:59:59Z')
            .order('timestamp', { ascending: false });

        if (error) {
            return NextResponse.json({ error: error.message }, { status: 400 });
        }

        return NextResponse.json({
            employeeId,
            businessId,
            logs
        });
    } catch (err: any) {
        return NextResponse.json({ error: err.message }, { status: 500 });
    }
}
