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
        const status = searchParams.get('status');
        const dateFrom = searchParams.get('date_from');
        const dateTo = searchParams.get('date_to');

        /*
         * Paging.
         *
         * This query was unbounded, and it is not a cheap row: each submission
         * drags its values, every value's field, corrective actions, approvals
         * with the approving manager, and signatures. At the current two
         * submissions that is invisible; a year of daily logs across a handful
         * of templates is tens of thousands of rows with their children, in one
         * response, rendered into one table.
         *
         * Capped rather than optional, so a client that has not been updated
         * gets a bounded response instead of the old behaviour.
         */
        const MAX_LIMIT = 200;
        const DEFAULT_LIMIT = 50;
        const requestedLimit = Number(searchParams.get('limit'));
        const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
            ? Math.min(Math.trunc(requestedLimit), MAX_LIMIT)
            : DEFAULT_LIMIT;
        const requestedOffset = Number(searchParams.get('offset'));
        const offset = Number.isFinite(requestedOffset) && requestedOffset > 0
            ? Math.trunc(requestedOffset)
            : 0;

        const supabase = await createClient();

        let query = supabase
            .from('ComplianceSubmission')
            .select(`
                *,
                template:ComplianceLogTemplate(name),
                values:ComplianceSubmissionValue(
                    *,
                    field:ComplianceField(label, field_type, grid_columns_json)
                ),
                corrective_actions:CorrectiveAction(*),
                approvals:Approval(*, manager:User(first_name, last_name)),
                signatures:DigitalSignature(*)
            `, { count: 'exact' })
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

        // Applied last, so every filter above narrows the count as well.
        const { data: submissions, error, count } = await query.range(offset, offset + limit - 1);

        if (error) return errorResponse(error.message, 400);

        // Fetch User and Employee profiles matching user_ids in memory
        // entered_by too: a manual log names who typed it in (migration 047).
        const userIds = Array.from(new Set((submissions || []).flatMap((s: any) => [s.user_id, s.entered_by]).filter(Boolean)));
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
            const enteredBy = s.entered_by ? profiles[s.entered_by] : null;
            return {
                ...s,
                submitted_by_name: profile ? `${profile.first_name} ${profile.last_name}`.trim() : "Unknown",
                entered_by_name: enteredBy ? `${enteredBy.first_name} ${enteredBy.last_name}`.trim() : null
            };
        });

        const total = count ?? formattedSubmissions.length;

        return successResponse(
            {
                submissions: formattedSubmissions,
                total,
                limit,
                offset,
                has_more: offset + formattedSubmissions.length < total
            },
            `Showing ${formattedSubmissions.length} of ${total} report submission(s)`
        );
    } catch (err) {
        console.error('Compliance reports fetch error:', err);
        return errorResponse('Internal server error', 500);
    }
}
