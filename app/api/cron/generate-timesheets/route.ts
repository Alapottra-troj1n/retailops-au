import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { generateTimesheets } from '@/lib/timesheet-engine';
import { assertCronRequest } from '@/lib/cron-auth';
import { loadApprovedLock, withoutLocked, yesterdayIn } from '@/lib/timesheet-approved-lock';

/**
 * GET /api/cron/generate-timesheets
 *
 * Scheduled task: build yesterday's timesheets for every business.
 * Access: System/Cron (CRON_SECRET). Fired nightly by pg_cron
 * (`generate-timesheets-cron`, 16:00 UTC).
 *
 * Three things this used to get wrong, each of which is why it wrote nothing
 * from 17 July onward without a single failed run in cron.job_run_details:
 *
 *  1. It used the cookie-session client. A cron request carries no session,
 *     and `Business` is behind an `authenticated`-only RLS policy — so the
 *     "all businesses" read returned zero rows, the route answered 200
 *     "No businesses found", and pg_cron logged a success. Every other cron
 *     route already used the admin client; this one now does too.
 *  2. "Yesterday" was UTC's. At 02:00 Sydney that is the day BEFORE yesterday
 *     locally, so timesheets lagged a full extra day. Each business now gets
 *     its own yesterday, in its own timezone.
 *  3. It upserted straight over approved timesheets (audit finding 3). The
 *     same approved-row lock the manual route uses now protects them — which
 *     matters twice over now that the engine can approve its own output.
 *
 * Businesses are processed independently: one bad read stops that business,
 * not the run, and the response says which.
 */
export async function GET(request: NextRequest) {
    try {
        const unauthorized = assertCronRequest(request);
        if (unauthorized) return unauthorized;

        // Admin client bypasses RLS — correct here: the caller is the
        // scheduler, authenticated by CRON_SECRET above, acting for every tenant.
        const supabase = createAdminClient();

        const { data: businesses, error: businessError } = await supabase
            .from('Business')
            .select('business_id, business_name, timezone');

        if (businessError) {
            return errorResponse(`Could not list businesses: ${businessError.message}`, 500);
        }
        if (!businesses || businesses.length === 0) {
            return successResponse({ totalGenerated: 0, businesses: [] }, 'No businesses found');
        }

        const now = new Date();
        let totalGenerated = 0;
        let totalSkippedApproved = 0;
        const results: Array<{
            business_id: string;
            date: string;
            generated: number;
            skippedApproved: number;
            error?: string;
        }> = [];

        for (const business of businesses) {
            const date = yesterdayIn(business.timezone, now);
            const summary = { business_id: business.business_id, date, generated: 0, skippedApproved: 0 };

            try {
                const lock = await loadApprovedLock(supabase, business.business_id, date, date);
                if ('error' in lock) {
                    // Fail closed for this business: writing without the lock is
                    // exactly what destroys approvals.
                    results.push({ ...summary, error: `Could not check approved timesheets: ${lock.error}` });
                    continue;
                }

                const generated = await generateTimesheets(business.business_id, date, date);
                const { rows, skippedApproved } = withoutLocked(generated, lock.locked);
                summary.skippedApproved = skippedApproved;
                totalSkippedApproved += skippedApproved;

                if (rows.length > 0) {
                    const { error } = await supabase
                        .from('TimeSheet')
                        .upsert(rows, { onConflict: 'employee_id,date' });

                    if (error) {
                        results.push({ ...summary, error: `Upsert failed: ${error.message}` });
                        continue;
                    }
                    summary.generated = rows.length;
                    totalGenerated += rows.length;
                }

                results.push(summary);
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                console.error(`[cron/generate-timesheets] ${business.business_id} (${date}): ${message}`);
                results.push({ ...summary, error: message });
            }
        }

        const failed = results.filter(r => r.error).length;
        const message = failed > 0
            ? `Generated ${totalGenerated} timesheet(s); ${failed} of ${businesses.length} businesses failed.`
            : `Generated ${totalGenerated} timesheet(s) across ${businesses.length} businesses.`;

        return successResponse(
            { totalGenerated, totalSkippedApproved, businesses: results },
            message
        );
    } catch (err) {
        console.error('Cron timesheets error:', err);
        return errorResponse('Internal server error', 500);
    }
}
