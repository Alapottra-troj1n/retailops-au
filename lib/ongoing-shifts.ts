import { createAdminClient } from '@/lib/supabase/admin';

export type OngoingShiftSummary = {
    shift_id: string;
    start_time: string;
    end_time: string;
    employee_name: string | null;
};

/**
 * Who is working these shifts and when, for the "apply changes to shifts in
 * progress?" prompt. Read with the admin client: Employee rows are hidden from
 * custom-role sessions by RLS, and only names leave this function.
 */
export async function describeShifts(businessId: string, shiftIds: string[]): Promise<OngoingShiftSummary[]> {
    if (shiftIds.length === 0) return [];
    const { data, error } = await createAdminClient()
        .from('Shift')
        .select('shift_id, start_time, end_time, Employee:employee_id(first_name, last_name)')
        .eq('business_id', businessId)
        .in('shift_id', shiftIds)
        .order('start_time', { ascending: true });
    if (error) throw error;
    return (data || []).map((s: any) => ({
        shift_id: s.shift_id,
        start_time: s.start_time,
        end_time: s.end_time,
        employee_name: [s.Employee?.first_name, s.Employee?.last_name].filter(Boolean).join(' ') || null,
    }));
}
