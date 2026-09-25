import { generateTimesheets } from '@/lib/timesheet-engine';
import { loadApprovedLock, withoutLocked } from '@/lib/timesheet-approved-lock';
import { normaliseTimesheetSettings, TIMESHEET_SETTINGS_COLUMNS } from '@/lib/timesheet-settings';
import { generationWindow, isGenerationDue, type GenerationWindow } from '@/lib/timesheet-schedule';
import { getDateInTimezone, resolveTimezone } from '@/lib/timezone-utils';
import type { SupabaseClient } from '@supabase/supabase-js';

/* ============================================
   The scheduled generation run for ONE business

   Called by the hourly cron for every business, and by the owner's
   "Generate now" button for theirs. Both go through the same function so
   the window, the approved-row lock and the marker update cannot drift.

   `supabase` must be the ADMIN client. The cron has no session, and the
   engine reads Employee, AttendanceLog and Shift, all behind authenticated-
   only RLS — the exact gap that had the cron reporting "generated 0" for
   ten weeks.
   ============================================ */

/** The Business columns the runner needs: identity, timezone and the schedule. */
export const BUSINESS_SCHEDULE_SELECT = ['business_id', 'business_name', 'timezone', ...TIMESHEET_SETTINGS_COLUMNS].join(', ');

export type BusinessScheduleRow = {
    business_id: string;
    business_name?: string | null;
    timezone?: string | null;
} & Record<string, unknown>;

export type AutoRunOutcome = {
    business_id: string;
    /** Business-local date the run was evaluated on. */
    today: string;
    due: boolean;
    ran: boolean;
    window: GenerationWindow | null;
    generated: number;
    skippedApproved: number;
    /** The marker after this run, when it moved. */
    generated_through?: string;
    error?: string;
};

/** Minutes since local midnight of `now` in a business's timezone. */
export function localMinuteOfDay(now: Date, timezone: string): number {
    const parts = new Intl.DateTimeFormat('en-AU', {
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timezone,
    }).formatToParts(now);
    const read = (type: string) => Number(parts.find(p => p.type === type)?.value.replace(/\D/g, '') || 0);
    return (read('hour') % 24) * 60 + read('minute');
}

export async function runScheduledGeneration(
    supabase: SupabaseClient,
    business: BusinessScheduleRow,
    options: { now?: Date; force?: boolean } = {}
): Promise<AutoRunOutcome> {
    const now = options.now ?? new Date();
    const timezone = resolveTimezone(business.timezone);
    const today = getDateInTimezone(now.toISOString(), timezone);
    const nowMinutes = localMinuteOfDay(now, timezone);
    const settings = normaliseTimesheetSettings(business);

    const base: AutoRunOutcome = {
        business_id: business.business_id,
        today,
        due: false,
        ran: false,
        window: null,
        generated: 0,
        skippedApproved: 0,
    };

    const due = options.force || isGenerationDue(settings, today, nowMinutes);
    if (!due) return base;
    base.due = true;

    const window = generationWindow(settings, today);
    if (!window) return base; // Yesterday is already covered.
    base.window = window;

    const lock = await loadApprovedLock(supabase, business.business_id, window.start, window.end);
    if ('error' in lock) {
        // Fail closed: writing without the lock is what destroys approvals.
        return { ...base, error: `Could not check approved timesheets: ${lock.error}` };
    }

    const generated = await generateTimesheets(business.business_id, window.start, window.end, undefined, supabase);
    const { rows, skippedApproved } = withoutLocked(generated, lock.locked);
    base.skippedApproved = skippedApproved;

    if (rows.length > 0) {
        const { error } = await supabase
            .from('TimeSheet')
            .upsert(rows, { onConflict: 'employee_id,date' });
        if (error) return { ...base, error: `Upsert failed: ${error.message}` };
        base.generated = rows.length;
    }

    // Advance the marker only once the rows are safely written, so a failed
    // upsert is retried on the next tick rather than skipped forever.
    const { error: markError } = await supabase
        .from('Business')
        .update({ timesheet_generated_through: window.end })
        .eq('business_id', business.business_id);
    if (markError) return { ...base, ran: true, error: `Generated, but could not record progress: ${markError.message}` };

    return { ...base, ran: true, generated_through: window.end };
}
