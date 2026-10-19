import { errorResponse, successResponse, validateRequiredFields } from '@/lib/api-helpers';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { countErrorKinds, submitComplianceLog } from '@/lib/compliance-engine';
import { checkManualEntry } from '@/lib/compliance-manual';
import { authoriseManualLog, businessTimezone } from '@/lib/compliance-manual-auth';
import { assertAllBelongToBusiness } from '@/lib/tenant';
import { notifyOwnersOfSubmission } from '@/lib/compliance-notify';
import { NextRequest } from 'next/server';

/**
 * Manually entered compliance logs (migration 047).
 *
 * Access, by manualComplianceScope:
 *   'any'  Owner, Manager, and anyone holding "Compliance: Full access", as a
 *          custom role or as an add-on to a base role: for anyone, up to
 *          MANUAL_MAX_AGE_DAYS back.
 *   'own'  Staff: their own reading only, taken today by the business clock.
 *
 * Supervisors and custom roles below Full access are refused, as before.
 *
 * Lives under /api/compliance-reports so the module registry maps it to
 * 'compliance'. /api/compliance-submissions belongs to the checklists module,
 * because it is how staff submit from their own shift.
 *
 * The guard and the scope live in lib/compliance-manual-auth.ts, shared with
 * the edit route ([id]/route.ts).
 */

/**
 * GET /api/compliance-reports/manual
 *
 * The people a manual log can be recorded for: everyone in the business still
 * active, owners and managers included, since they take readings too. Staff
 * get only themselves. `scope` tells the form which rules to show.
 */
export async function GET() {
    try {
        const auth = await authoriseManualLog();
        if (!auth) return errorResponse('Unauthorized', 401);
        const { authUser, scope } = auth;

        if (scope === 'own') {
            const name = `${authUser.first_name || ''} ${authUser.last_name || ''}`.trim() || 'You';
            return successResponse(
                { people: [{ user_id: authUser.user_id, name, role: authUser.role }], me: authUser.user_id, scope },
                'Found 1 staff member(s)'
            );
        }

        // Admin client: a custom role has no grant on the staff module, and this
        // list is names only, scoped to the caller's business below.
        const admin = createAdminClient();
        const [usersRes, employeesRes] = await Promise.all([
            admin.from('User')
                .select('user_id, first_name, last_name, role')
                .eq('business_id', authUser.business_id),
            admin.from('Employee')
                .select('user_id, first_name, last_name, status')
                .eq('business_id', authUser.business_id),
        ]);

        if (usersRes.error) return errorResponse(usersRes.error.message, 400);

        const employees = new Map<string, { first_name: string | null; last_name: string | null; status: string | null }>();
        for (const e of employeesRes.data ?? []) {
            if (e.user_id) employees.set(e.user_id, e);
        }

        const people = (usersRes.data ?? [])
            .filter((u: any) => employees.get(u.user_id)?.status !== 'inactive')
            .map((u: any) => {
                // The Employee row carries the name staff are known by; the
                // History tab names submitters the same way.
                const e = employees.get(u.user_id);
                const name = `${e?.first_name ?? u.first_name ?? ''} ${e?.last_name ?? u.last_name ?? ''}`.trim();
                return { user_id: u.user_id, name: name || 'Unnamed user', role: u.role };
            })
            .sort((a: any, b: any) => a.name.localeCompare(b.name));

        return successResponse({ people, me: authUser.user_id, scope }, `Found ${people.length} staff member(s)`);
    } catch (err) {
        console.error('List manual compliance staff error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/compliance-reports/manual
 *
 * Body: the same template_id / values / corrective_action /
 * employee_signature_url a form submission sends, plus:
 *   recorded_at   when the reading was taken (ISO); may be in the past
 *   reason        why it is being entered by hand (required)
 *   recorded_for  whose reading it is (optional, defaults to the caller;
 *                 staff may only name themselves)
 *
 * Goes through submitComplianceLog like every other log, so a manual entry is
 * validated, flagged out of range, sent for sign-off and alerted on exactly
 * as a form submission would be. It is never linked to a shift task:
 * ticking a task off from the office would let a task be completed by
 * someone who was not there.
 */
export async function POST(request: NextRequest) {
    try {
        const auth = await authoriseManualLog();
        if (!auth) return errorResponse('Unauthorized', 401);
        const { authUser, scope } = auth;

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['template_id', 'values']);
        if (validationError) return errorResponse(validationError, 400);

        const { template_id, values, notes, corrective_action, employee_signature_url, recorded_for } = body;

        if (!Array.isArray(values) || values.length === 0) {
            return errorResponse('Enter at least one reading.', 400);
        }

        const recordedFor = typeof recorded_for === 'string' && recorded_for ? recorded_for : authUser.user_id;
        if (scope === 'own' && recordedFor !== authUser.user_id) {
            return errorResponse('You can only add a manual log for your own reading.', 403);
        }

        const entry = checkManualEntry(
            { recorded_at: body.recorded_at, reason: body.reason },
            new Date(),
            { todayOnlyIn: scope === 'own' ? await businessTimezone(authUser.business_id) : null }
        );
        if (!entry.ok) return errorResponse(entry.error, 400);

        const supabase = await createClient();

        // Tenant isolation: both ids come from the body and the engine reads
        // through them, so both must be proven to belong to this business.
        // Checked through the admin client: a custom role may not be able to
        // read another person's User row under RLS, which would refuse a valid
        // staff member. The business_id comparison is the check either way.
        const invalidField = await assertAllBelongToBusiness(createAdminClient(), authUser.business_id, [
            { field: 'template_id', table: 'ComplianceLogTemplate', pkColumn: 'template_id', id: template_id },
            { field: 'recorded_for', table: 'User', pkColumn: 'user_id', id: recordedFor },
        ]);
        if (invalidField) {
            return errorResponse(`Invalid ${invalidField} for this business.`, 403);
        }

        const result = await submitComplianceLog({
            template_id,
            shift_id: null,
            checklist_item_id: null,
            user_id: recordedFor,
            business_id: authUser.business_id,
            values,
            notes,
            corrective_action,
            employee_signature_url,
            manual: {
                entered_by: authUser.user_id,
                recorded_at: entry.recordedAt,
                reason: entry.reason,
            },
        }, supabase);

        // Tell the owners, as a form submission does. Without this, an in-range
        // log typed in by a manager or a custom role told nobody it existed:
        // the engine only alerts on out-of-range or sign-off. Best-effort,
        // because the log is saved already.
        try {
            const admin = createAdminClient();
            const [{ data: u }, { data: e }] = await Promise.all([
                admin.from('User').select('first_name, last_name').eq('user_id', recordedFor).maybeSingle(),
                admin.from('Employee').select('first_name, last_name').eq('user_id', recordedFor).maybeSingle(),
            ]);
            const p = e ?? u;
            await notifyOwnersOfSubmission({
                supabase,
                businessId: authUser.business_id,
                actorUserId: authUser.user_id,
                actorName: `${authUser.first_name || ''} ${authUser.last_name || ''}`.trim() || 'A team member',
                templateId: template_id,
                submissionId: result.submission_id,
                readings: values.length,
                ...countErrorKinds(result.errors),
                correctiveAction: Boolean(corrective_action),
                manual: { recordedForName: `${p?.first_name ?? ''} ${p?.last_name ?? ''}`.trim() || 'a team member' },
            });
        } catch (notifyErr) {
            console.error('[compliance-reports/manual] Owner notification failed:', notifyErr);
        }

        return successResponse(result, 'Manual compliance log added', 201);
    } catch (err: any) {
        console.error('Add manual compliance log error:', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}
