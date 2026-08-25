import { errorResponse, successResponse } from '@/lib/api-helpers';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { createClient } from '@/lib/supabase/server';
import { NextRequest } from 'next/server';

/**
 * GET /api/compliance-reports
 * 
 * Fetch, filter and search compliance log reports
 * Access: Owner, Manager, Supervisor, Employee (Limited to own logs)
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('compliance', 'read', 'owner', 'manager', 'supervisor', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const templateId = searchParams.get('template_id');
        const department = searchParams.get('department');
        const category = searchParams.get('category');
        const status = searchParams.get('status');
        const dateFrom = searchParams.get('date_from');
        const dateTo = searchParams.get('date_to');

        const supabase = await createClient();

        let query = supabase
            .from('ComplianceSubmission')
            .select(`
                *,
                template:ComplianceLogTemplate(name, department, category),
                values:ComplianceSubmissionValue(
                    *,
                    field:ComplianceField(label, field_type)
                ),
                corrective_actions:CorrectiveAction(*),
                approvals:Approval(*, manager:User(first_name, last_name)),
                signatures:DigitalSignature(*)
            `)
            .eq('business_id', authUser.business_id)
            .order('submitted_at', { ascending: false });

        // If regular employee, limit results to their own completed logs
        if (authUser.role === 'employee') {
            query = query.eq('user_id', authUser.user_id);
        }

        // Apply filters
        if (templateId) {
            query = query.eq('template_id', templateId);
        }
        if (status) {
            query = query.eq('status', status);
        }
        if (dateFrom) {
            query = query.gte('submitted_at', `${dateFrom}T00:00:00.000Z`);
        }
        if (dateTo) {
            query = query.lte('submitted_at', `${dateTo}T23:59:59.999Z`);
        }

        const { data: submissions, error } = await query;

        if (error) return errorResponse(error.message, 400);

        // Fetch User and Employee profiles matching user_ids in memory
        const userIds = Array.from(new Set((submissions || []).map((s: any) => s.user_id).filter(Boolean)));
        const profiles: Record<string, { first_name: string; last_name: string }> = {};

        if (userIds.length > 0) {
            const [usersRes, employeesRes] = await Promise.all([
                supabase.from('User').select('user_id, first_name, last_name').in('user_id', userIds),
                supabase.from('Employee').select('user_id, first_name, last_name').in('user_id', userIds)
            ]);

            usersRes.data?.forEach((u: any) => {
                profiles[u.user_id] = { first_name: u.first_name, last_name: u.last_name };
            });

            employeesRes.data?.forEach((e: any) => {
                if (e.user_id) {
                    profiles[e.user_id] = { first_name: e.first_name || "", last_name: e.last_name || "" };
                }
            });
        }

        // Format submissions and map submitter names
        let formattedSubmissions = (submissions || []).map((s: any) => {
            const profile = s.user_id ? profiles[s.user_id] : null;
            return {
                ...s,
                submitted_by_name: profile ? `${profile.first_name} ${profile.last_name}`.trim() : "Unknown"
            };
        });

        // Client-side filtering for template fields (department/category) since postgrest filtering on nested tables can be tricky
        if (department) {
            formattedSubmissions = formattedSubmissions.filter((s: any) => s.template?.department === department);
        }
        if (category) {
            formattedSubmissions = formattedSubmissions.filter((s: any) => s.template?.category === category);
        }

        return successResponse(formattedSubmissions, `Found ${formattedSubmissions.length} report submission(s)`);
    } catch (err) {
        console.error('Compliance reports fetch error:', err);
        return errorResponse('Internal server error', 500);
    }
}
