import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { assertCronRequest } from '@/lib/cron-auth';
import {
    BUSINESS_SCHEDULE_SELECT,
    runScheduledGeneration,
    type AutoRunOutcome,
    type BusinessScheduleRow,
} from '@/lib/timesheet-autorun';

/**
 * GET /api/cron/generate-timesheets
 *
 * Scheduled task: run each business's automatic timesheet generation if it
 * is due. Access: System/Cron (CRON_SECRET). Fired EVERY 15 MINUTES by
 * pg_cron (`generate-timesheets-cron`, at :00, :15, :30 and :45); each business decides,
 * in its own timezone and against its own schedule (daily / weekly /
 * fortnightly / monthly, at the owner's chosen time), whether this tick is
 * its run. A run covers every
 * day since the last one, so nothing is skipped and a missed tick catches up.
 * See lib/timesheet-schedule.ts for the rule and lib/timesheet-autorun.ts
 * for the run itself.
 *
 * History worth keeping, because each of these produced a cron that logged
 * success nightly while writing nothing:
 *
 *  1. It read Business with the cookie-session client. No session → RLS
 *     returned zero businesses → "No businesses found", 200.
 *  2. After that was moved to the admin client, the engine it called still
 *     built its own cookie client, so every business had zero employees and
 *     the engine returned []. The admin client now goes INTO the engine.
 *  3. "Yesterday" was UTC's, a day behind Sydney at 02:00. Each business now
 *     gets its own today.
 *  4. It upserted straight over approved timesheets. The shared lock in
 *     lib/timesheet-approved-lock.ts holds them back.
 *
 * Businesses are processed independently: one failure is reported for that
 * business and the rest still run.
 */
export async function GET(request: NextRequest) {
    try {
        const unauthorized = assertCronRequest(request);
        if (unauthorized) return unauthorized;

        // Admin client bypasses RLS — correct here: the caller is the
        // scheduler, authenticated by CRON_SECRET above, acting for every tenant.
        const supabase = createAdminClient();

        const { data, error: businessError } = await supabase
            .from('Business')
            .select(BUSINESS_SCHEDULE_SELECT);

        if (businessError) {
            return errorResponse(`Could not list businesses: ${businessError.message}`, 500);
        }
        // The column list is assembled at runtime, which supabase-js cannot
        // type; the shape is the one BUSINESS_SCHEDULE_SELECT names.
        const businesses = (data ?? []) as unknown as BusinessScheduleRow[];
        if (businesses.length === 0) {
            return successResponse({ totalGenerated: 0, totalSkippedApproved: 0, due: 0, businesses: [] }, 'No businesses found');
        }

        const now = new Date();
        const results: AutoRunOutcome[] = [];

        for (const business of businesses) {
            try {
                results.push(await runScheduledGeneration(supabase, business, { now }));
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                console.error(`[cron/generate-timesheets] ${business.business_id}: ${message}`);
                results.push({
                    business_id: business.business_id,
                    today: '',
                    due: true,
                    ran: false,
                    window: null,
                    generated: 0,
                    skippedApproved: 0,
                    error: message,
                });
            }
        }

        const totalGenerated = results.reduce((n, r) => n + r.generated, 0);
        const totalSkippedApproved = results.reduce((n, r) => n + r.skippedApproved, 0);
        const due = results.filter(r => r.due).length;
        const failed = results.filter(r => r.error).length;

        const message = failed > 0
            ? `Generated ${totalGenerated} timesheet(s); ${failed} of ${due} due businesses failed.`
            : due === 0
                ? `No business was due on this tick (${businesses.length} checked).`
                : `Generated ${totalGenerated} timesheet(s) across ${due} due businesses.`;

        return successResponse({ totalGenerated, totalSkippedApproved, due, businesses: results }, message);
    } catch (err) {
        console.error('Cron timesheets error:', err);
        return errorResponse('Internal server error', 500);
    }
}
