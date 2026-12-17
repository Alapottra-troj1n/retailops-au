/* ============================================
   Repeat reminders for unfinished shift tasks (migration 049)

   While a shift is under way and the person working it still has tasks
   pending, they are reminded every N minutes until the tasks are done or the
   shift ends. The owner chooses N in Settings; the default is one hour.

   WHEN ONE IS DUE
     - the shift is published, assigned, and under way by the business clock
       (started, not yet ended);
     - the person has clocked in for it and not clocked out — someone who
       never turned up gets the clock-in reminder, not hourly task nagging;
     - at least one of its tasks is still 'pending' ('done', 'not_done' and
       'not_applicable' are all answers);
     - at least N minutes have passed since the shift started, and since the
       last task reminder for this shift and person. The clock-in "you have
       tasks" notice counts as the first, so the next comes N minutes after it.

   Sent by the shift-reminders cron, which ticks every 5 minutes, so a
   reminder lands within ~5 minutes of its due time. TICK_SLACK_MINUTES keeps
   a run that fires a few seconds early from pushing a reminder a whole tick
   late.

   The pure rules come first and are client-safe (the settings card uses the
   options and bounds). sendTaskReminders takes the cron's admin client.
   ============================================ */

import { businessNow, normalizeLocalTimestamp } from './business-time';
import { createBusinessTimestamp } from './timezone-utils';

export const TASK_REMINDER_DEFAULT_MINUTES = 60;
export const TASK_REMINDER_MIN_MINUTES = 15;
export const TASK_REMINDER_MAX_MINUTES = 480;

/** What the settings card offers. Multiples of the cron's 5-minute tick. */
export const TASK_REMINDER_INTERVAL_OPTIONS = [15, 30, 45, 60, 90, 120, 180, 240] as const;

const TICK_SLACK_MINUTES = 2;

export interface TaskReminderSettings {
    task_reminders_enabled: boolean;
    task_reminder_interval_minutes: number;
}

export const TASK_REMINDER_DEFAULTS: TaskReminderSettings = {
    task_reminders_enabled: true,
    task_reminder_interval_minutes: TASK_REMINDER_DEFAULT_MINUTES,
};

/** "1 hour", "90 minutes", "2 hours". */
export function describeInterval(minutes: number): string {
    if (minutes % 60 === 0) {
        const h = minutes / 60;
        return `${h} hour${h === 1 ? '' : 's'}`;
    }
    return `${minutes} minutes`;
}

/** A stored row (or nothing, before migration 049) as settings with defaults. */
export function normaliseTaskReminderSettings(row: Partial<TaskReminderSettings> | null | undefined): TaskReminderSettings {
    const interval = Number(row?.task_reminder_interval_minutes);
    return {
        task_reminders_enabled: row?.task_reminders_enabled ?? TASK_REMINDER_DEFAULTS.task_reminders_enabled,
        task_reminder_interval_minutes:
            Number.isInteger(interval) && interval >= TASK_REMINDER_MIN_MINUTES && interval <= TASK_REMINDER_MAX_MINUTES
                ? interval
                : TASK_REMINDER_DEFAULT_MINUTES,
    };
}

/** Validate a PATCH body. Only the keys present are returned. */
export function validateTaskReminderSettings(
    body: Record<string, unknown>
): { updates: Partial<TaskReminderSettings> } | { error: string } {
    const updates: Partial<TaskReminderSettings> = {};
    if ('task_reminders_enabled' in body) {
        if (typeof body.task_reminders_enabled !== 'boolean') return { error: 'task_reminders_enabled must be true or false.' };
        updates.task_reminders_enabled = body.task_reminders_enabled;
    }
    if ('task_reminder_interval_minutes' in body) {
        const n = Number(body.task_reminder_interval_minutes);
        if (!Number.isInteger(n) || n < TASK_REMINDER_MIN_MINUTES || n > TASK_REMINDER_MAX_MINUTES) {
            return { error: `The reminder interval must be between ${TASK_REMINDER_MIN_MINUTES} minutes and ${TASK_REMINDER_MAX_MINUTES / 60} hours.` };
        }
        updates.task_reminder_interval_minutes = n;
    }
    if (Object.keys(updates).length === 0) return { error: 'No valid settings provided.' };
    return { updates };
}

/**
 * Is a task reminder due for this shift right now?
 *
 * @param shiftStartMs  the shift's start as a UTC instant
 * @param lastSentMs    the last task reminder for this shift and person, if any
 */
export function isTaskReminderDue(opts: {
    nowMs: number;
    shiftStartMs: number;
    lastSentMs: number | null;
    intervalMinutes: number;
}): boolean {
    const intervalMs = opts.intervalMinutes * 60_000;
    const slackMs = TICK_SLACK_MINUTES * 60_000;
    if (opts.nowMs - opts.shiftStartMs < intervalMs - slackMs) return false;
    if (opts.lastSentMs !== null && opts.nowMs - opts.lastSentMs < intervalMs - slackMs) return false;
    return true;
}

export function taskReminderMessage(pending: number, shiftType: string | null | undefined): string {
    const tasks = `${pending} task${pending === 1 ? '' : 's'}`;
    const shift = shiftType ? `${shiftType} shift` : 'shift';
    return `You still have ${tasks} to finish on your ${shift}. Open the app to complete ${pending === 1 ? 'it' : 'them'} before you clock out.`;
}

/* ── Sending (cron) ──────────────────────────────────────────────────────── */

type Client = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    from: (table: string) => any;
};

type Notify = (params: {
    business_id: string;
    user_ids: string[];
    type: 'CHECKLIST_REMINDER';
    title: string;
    message: string;
    entity_id: string;
    entity_type: string;
    link_url: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    supabaseClient?: any;
}) => Promise<unknown>;

interface BusinessRow extends Partial<TaskReminderSettings> {
    business_id: string;
    timezone: string | null;
}

interface ShiftRow {
    shift_id: string;
    business_id: string;
    employee_id: string | null;
    shift_type: string | null;
    start_time: string;
    end_time: string;
    Employee?: { user_id: string | null } | null;
}

/** Business rows with the settings, degrading to defaults before migration 049. */
async function loadBusinesses(client: Client): Promise<BusinessRow[]> {
    const withSettings = await client
        .from('Business')
        .select('business_id, timezone, task_reminders_enabled, task_reminder_interval_minutes');
    if (!withSettings.error) return withSettings.data ?? [];
    if (!/task_reminder/.test(withSettings.error.message || '')) throw new Error(withSettings.error.message);
    const plain = await client.from('Business').select('business_id, timezone');
    if (plain.error) throw new Error(plain.error.message);
    return plain.data ?? [];
}

export async function sendTaskReminders(
    client: Client,
    notify: Notify,
    now: Date = new Date()
): Promise<{ sent: number; checked: number }> {
    const nowMs = now.getTime();
    let sent = 0;
    let checked = 0;

    for (const business of await loadBusinesses(client)) {
        const settings = normaliseTaskReminderSettings(business);
        if (!settings.task_reminders_enabled) continue;

        const tz = business.timezone || 'Australia/Sydney';
        const nowLocal = businessNow(tz, now);

        // Published, assigned shifts under way right now, by the business clock.
        const { data: shifts, error: shiftError } = await client
            .from('Shift')
            .select('shift_id, business_id, employee_id, shift_type, start_time, end_time, Employee:employee_id(user_id)')
            .eq('business_id', business.business_id)
            .eq('shift_status', 'published')
            .not('employee_id', 'is', null)
            .lte('start_time', nowLocal)
            .gt('end_time', nowLocal);
        if (shiftError) {
            console.error(`[task-reminders] Shift read failed for ${business.business_id}:`, shiftError.message);
            continue;
        }
        const live = ((shifts ?? []) as ShiftRow[]).filter((s) => s.employee_id && s.Employee?.user_id);
        if (live.length === 0) continue;

        // Pending tasks per shift, in one read. '*' includes shop_task_id
        // (migration 069): shared checks have their own reminders
        // (lib/scheduled-task-reminders.ts), so they are not counted here.
        const { data: items, error: itemError } = await client
            .from('ShiftChecklistItem')
            .select('*')
            .in('shift_id', live.map((s) => s.shift_id))
            .eq('status', 'pending');
        if (itemError) {
            console.error(`[task-reminders] Task read failed for ${business.business_id}:`, itemError.message);
            continue;
        }
        const pendingByShift = new Map<string, number>();
        for (const i of (items ?? []) as Array<{ shift_id: string; shop_task_id?: string | null }>) {
            if (i.shop_task_id) continue;
            pendingByShift.set(i.shift_id, (pendingByShift.get(i.shift_id) ?? 0) + 1);
        }

        for (const shift of live) {
            const pending = pendingByShift.get(shift.shift_id) ?? 0;
            if (pending === 0) continue;
            checked++;

            const userId = shift.Employee!.user_id!;
            const startLocal = normalizeLocalTimestamp(shift.start_time);
            const shiftStartMs = Date.parse(createBusinessTimestamp(startLocal.slice(0, 10), startLocal.slice(11, 16), tz));

            const { data: last } = await client
                .from('notifications')
                .select('created_at')
                .eq('type', 'CHECKLIST_REMINDER')
                .eq('entity_id', shift.shift_id)
                .eq('user_id', userId)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();
            const lastSentMs = last?.created_at ? Date.parse(last.created_at) : null;

            if (!isTaskReminderDue({ nowMs, shiftStartMs, lastSentMs, intervalMinutes: settings.task_reminder_interval_minutes })) continue;

            // Clocked in for this shift and not out again. The window opens 4
            // hours before the start, like the clock-in/out reminders.
            const { data: logs } = await client
                .from('AttendanceLog')
                .select('event_type, timestamp')
                .eq('employee_id', shift.employee_id)
                .in('event_type', ['CLOCK_IN', 'CLOCK_OUT'])
                .gte('timestamp', new Date(shiftStartMs - 4 * 60 * 60_000).toISOString())
                .lte('timestamp', now.toISOString())
                .order('timestamp', { ascending: false })
                .limit(1);
            if (!logs || logs.length === 0 || logs[0].event_type !== 'CLOCK_IN') continue;

            await notify({
                business_id: shift.business_id,
                user_ids: [userId],
                type: 'CHECKLIST_REMINDER',
                title: '📋 Tasks still to do',
                message: taskReminderMessage(pending, shift.shift_type),
                entity_id: shift.shift_id,
                entity_type: 'shift',
                link_url: `/shifts?shiftId=${shift.shift_id}`,
                supabaseClient: client,
            });
            sent++;
        }
    }

    return { sent, checked };
}
