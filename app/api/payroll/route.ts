import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { generatePayroll } from '@/lib/payroll-engine';

/**
 * GET /api/payroll
 * 
 * List payroll cycles
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('payroll', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const supabase = await createClient();
        const { data, error } = await supabase
            .from('Payroll')
            .select('*')
            .eq('business_id', authUser.business_id)
            .order('period_start', { ascending: false });

        if (error) return errorResponse(error.message);
        return successResponse(data);
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}

/**
 * POST /api/payroll
 * 
 * Manually trigger payroll generation
 * Access: Owner
 * 
 * Body:
 * {
 *   "period_start": "2026-03-01",
 *   "period_end": "2026-03-14"
 * }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('payroll', 'write', 'owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['period_start', 'period_end']);
        if (validationError) return errorResponse(validationError, 400);

        const { period_start, period_end } = body;

        const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
        if (!DATE_RE.test(period_start) || !DATE_RE.test(period_end)) {
            return errorResponse('period_start and period_end must be YYYY-MM-DD.', 400);
        }
        if (period_start > period_end) {
            return errorResponse('period_start must not be after period_end.', 400);
        }

        const result = await generatePayroll(authUser.business_id, period_start, period_end);

        // `generatePayroll` either returns a payroll or throws, so the previous
        // `if (!result) return 404` branch was unreachable.
        if (result.lines_count === 0) {
            return successResponse(
                result,
                'Payroll draft created, but it has no lines — no approved timesheets or approved leave fell in this period.',
                201
            );
        }

        return successResponse(result, 'Payroll draft generated successfully', 201);
    } catch (err: any) {
        const message = err?.message ?? 'Internal server error';

        // A repeat request for an existing period is a conflict, not a fault.
        if (/already exists/i.test(message)) return errorResponse(message, 409);

        // Read failures name the table they failed on, which the operator needs.
        // Anything else stays generic rather than leaking internals.
        if (/^Payroll generation failed reading/.test(message)) return errorResponse(message, 500);

        console.error('[payroll POST]', err);
        return errorResponse('Could not generate payroll. Nothing has been saved.', 500);
    }
}
