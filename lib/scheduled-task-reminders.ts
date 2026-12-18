/* ============================================
   Reminders for shared timed checks (Task_Scheduling_Plan.md, phase 3)

   Agreed with the owner (2026-12-17), for a timed check such as the 12:00
   fridge check, done once for the shop:

     to staff   from the due time, every `remind_every_minutes` (default 15),
                to EVERYONE clocked in on a shift that carries the check,
                until someone ticks it (or answers it: not done / N/A);
     to owner   ONE alert when it goes overdue (15 min after it was due), to
                the owner and managers;
                and one more when the day's last shift ends if it is still
                not done.

   One reminder stream per check, not one per person per task: the general
   "you still have tasks" reminder (lib/task-reminders.ts) and the compliance
   overdue alert leave shared copies to this file.

   Runs on the existing 5-minute shift-reminders cron. Each send first CLAIMS
   the task (an update that only succeeds if nobody else has sent since), so
   two overlapping cron runs never send twice.

   MONTHLY DEADLINE TASKS (phase 4, same agreement)
     to staff   one reminder on each of the last 2 days of the window, to
                everyone clocked in on a shift carrying it (once a day);
     to owner   one alert when the deadline passes, then one a day (from
                9 am) until it is done. When it goes overdue, upcoming shifts
                are re-synced so the carried-over task reaches them.
   ============================================ */

import { businessNow, normalizeLocalTimestamp, addDaysToDate } from './business-time';
import { createBusinessTimestamp, getDateInTimezone } from './timezone-utils';
import { describeDueTime } from './scheduled-tasks';

/** A run that fires a little early still counts (the cron ticks every 5 minutes). */
const SLACK_MS = 2 * 60_000;

/** The ShopTask fields the reminder rules read. */
export interface ReminderTask {
    shop_task_id: string;
    business_id: string;
    source_template_id?: string | null;
    task_text: string;
    kind: 'timed' | 'monthly';
    status: string;
    period_key: string;
    occurrence_key: string;
    due_local: string;
    overdue_local: string;
    remind_every_minutes: number;
    last_reminded_at: string | null;
    overdue_alerted_at: string | null;
    final_alerted_at: string | null;
}

/** A local wall-clock time as an instant, in the business timezone. */
export function localToMs(local: string, timezone: string): number {
    const l = normalizeLocalTimestamp(local);
    return Date.parse(createBusinessTimestamp(l.slice(0, 10), l.slice(11, 16), timezone));
}

/** Is a staff reminder due now? From the due time, then every N minutes. */
export function staffReminderDue(t: ReminderTask, nowMs: number, timezone: string): boolean {
    if (t.status !== 'pending') return false;
    if (nowMs + SLACK_MS < localToMs(t.due_local, timezone)) return false;
    if (!t.last_reminded_at) return true;
    return nowMs - Date.parse(t.last_reminded_at) >= t.remind_every_minutes * 60_000 - SLACK_MS;
}

/** The one overdue alert to the owner and managers. */
export function overdueAlertDue(t: ReminderTask, nowLocal: string): boolean {
    return t.status === 'pending' && !t.overdue_alerted_at
        && normalizeLocalTimestamp(nowLocal) >= normalizeLocalTimestamp(t.overdue_local);
}

/** The end-of-day alert: the day's last shift has ended and it is still not done. */
export function finalAlertDue(t: ReminderTask, nowLocal: string, lastShiftEndLocal: string | null): boolean {
    if (t.status !== 'pending' || t.final_alerted_at || !lastShiftEndLocal) return false;
    const now = normalizeLocalTimestamp(nowLocal);
    return now >= normalizeLocalTimestamp(t.overdue_local) && now >= normalizeLocalTimestamp(lastShiftEndLocal);
}

/** Daily owner reminders for an overdue monthly task wait until this local time. */
export const MONTHLY_DAILY_REMINDER_TIME = '09:00';

/** Monthly: a staff reminder on each of the last 2 days of the window, once a day, before the deadline. */
export function monthlyStaffReminderDue(t: ReminderTask, nowLocal: string, timezone: string): boolean {
    if (t.kind !== 'monthly' || t.status !== 'pending') return false;
    const now = normalizeLocalTimestamp(nowLocal);
    const dueDate = normalizeLocalTimestamp(t.due_local).slice(0, 10);
    const today = now.slice(0, 10);
    if (today !== dueDate && today !== addDaysToDate(dueDate, -1)) return false;
    if (now >= normalizeLocalTimestamp(t.overdue_local)) return false;
    return !t.last_reminded_at || getDateInTimezone(t.last_reminded_at, timezone) !== today;
}

/** Monthly: after the overdue alert, one owner reminder a day (from 9 am) until done. */
export function monthlyDailyOwnerReminderDue(t: ReminderTask, nowLocal: string, timezone: string): boolean {
    if (t.kind !== 'monthly' || t.status !== 'pending' || !t.overdue_alerted_at) return false;
    const now = normalizeLocalTimestamp(nowLocal);
    if (now.slice(11, 16) < MONTHLY_DAILY_REMINDER_TIME) return false;
    const last = t.final_alerted_at ?? t.overdue_alerted_at;
    return getDateInTimezone(last, timezone) < now.slice(0, 10);
}

const dayOf = (local: string) =>
    new Date(`${normalizeLocalTimestamp(local).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** "Deep-clean the coffee machine (due 15 Dec, 5:00 pm)". */
export function monthlyName(t: Pick<ReminderTask, 'task_text' | 'due_local'>): string {
    return `${t.task_text} (due ${dayOf(t.due_local)}, ${describeDueTime(normalizeLocalTimestamp(t.due_local).slice(11, 16))})`;
}

/** "Fridge check (12:00 pm)" / "Fridge check (start of day)". */
export function checkName(t: Pick<ReminderTask, 'task_text' | 'occurrence_key'>): string {
    const when = t.occurrence_key === 'start' ? 'start of day' : describeDueTime(t.occurrence_key);
    return `${t.task_text} (${when})`;
}

export function staffReminderText(t: ReminderTask, nowLocal: string): { title: string; message: string } {
    const overdue = normalizeLocalTimestamp(nowLocal) >= normalizeLocalTimestamp(t.overdue_local);
    return overdue
        ? { title: '⏰ Check overdue', message: `${checkName(t)} is overdue and not done yet. Anyone on shift can do it — open your shift to tick it.` }
        : { title: '⏰ Check due now', message: `${checkName(t)} is due. Anyone on shift can do it — open your shift to tick it.` };
}

/* ── Sending (cron) ──────────────────────────────────────────────────────── */

type Client = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    from: (table: string) => any;
};

type Notify = (params: {
    business_id: string;
    user_ids: string[];
    type: 'SHOP_TASK_DUE' | 'SHOP_TASK_OVERDUE';
    title: string;
    message: string;
    entity_id: string;
    entity_type: string;
    link_url: string;
}) => Promise<unknown>;

interface LinkedShift {
    shift_id: string;
    employee_id: string | null;
    shift_status: string;
    start_time: string;
    end_time: string;
    Employee?: { user_id: string | null } | null;
}

/**
 * Claim a send: set `column` to now only if it still holds what we read, so
 * an overlapping run that already sent finds nothing to claim.
 */
async function claim(client: Client, taskId: string, column: string, previous: string | null, nowIso: string): Promise<boolean> {
    let q = client.from('ShopTask').update({ [column]: nowIso }).eq('shop_task_id', taskId).eq('status', 'pending');
    q = previous ? q.eq(column, previous) : q.is(column, null);
    const { data, error } = await q.select('shop_task_id');
    if (error) {
        console.error(`[shared-reminders] claim ${column} failed:`, error.message);
        return false;
    }
    return Array.isArray(data) && data.length > 0;
}

export async function sendSharedTaskReminders(
    client: Client,
    notify: Notify,
    now: Date = new Date(),
    /** A monthly task just went overdue: bring its template's upcoming shifts in line (carry-over). */
    onMonthlyOverdue?: (businessId: string, templateId: string) => Promise<void>,
): Promise<{ staff: number; overdue: number; final: number; monthly: number }> {
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const out = { staff: 0, overdue: 0, final: 0, monthly: 0 };

    // One read for every business: pending timed checks of the last few days
    // (each business then keeps only its own today and yesterday). Most ticks
    // find none and stop here.
    const utcToday = nowIso.slice(0, 10);
    const { data: allTasks, error: taskError } = await client
        .from('ShopTask')
        .select('*')
        .eq('kind', 'timed')
        .eq('status', 'pending')
        .gte('period_key', addDaysToDate(utcToday, -2));
    if (taskError) throw new Error(taskError.message);
    // Pending monthly tasks of any month: an overdue one carries over until done.
    const { data: monthlyTasks, error: monthlyError } = await client
        .from('ShopTask')
        .select('*')
        .eq('kind', 'monthly')
        .eq('status', 'pending');
    if (monthlyError) throw new Error(monthlyError.message);
    const byBusiness = new Map<string, ReminderTask[]>();
    for (const t of [...(allTasks ?? []), ...(monthlyTasks ?? [])] as ReminderTask[]) byBusiness.set(t.business_id, [...(byBusiness.get(t.business_id) ?? []), t]);
    if (byBusiness.size === 0) return out;

    const { data: businesses, error: bizError } = await client
        .from('Business')
        .select('business_id, timezone')
        .in('business_id', Array.from(byBusiness.keys()));
    if (bizError) throw new Error(bizError.message);

    for (const business of (businesses ?? []) as Array<{ business_id: string; timezone: string | null }>) {
        const tz = business.timezone || 'Australia/Sydney';
        const nowLocal = businessNow(tz, now);
        const today = nowLocal.slice(0, 10);

        // Today's and yesterday's (an overnight shift's early check), due by
        // now. Older ones are history, not reminders.
        const mine = byBusiness.get(business.business_id) ?? [];
        const pending = mine.filter((t) =>
            t.kind === 'timed'
            && (t.period_key === today || t.period_key === addDaysToDate(today, -1))
            && normalizeLocalTimestamp(t.due_local) <= nowLocal);
        const monthly = mine.filter((t) => t.kind === 'monthly'
            && (monthlyStaffReminderDue(t, nowLocal, tz) || overdueAlertDue(t, nowLocal) || monthlyDailyOwnerReminderDue(t, nowLocal, tz)));
        if (pending.length === 0 && monthly.length === 0) continue;

        // The shifts carrying each check, with who works them.
        const { data: copies } = await client
            .from('ShiftChecklistItem')
            .select('shop_task_id, Shift:shift_id(shift_id, employee_id, shift_status, start_time, end_time, Employee:employee_id(user_id))')
            .in('shop_task_id', [...pending, ...monthly].map((t) => t.shop_task_id));
        const shiftsByTask = new Map<string, LinkedShift[]>();
        for (const c of (copies ?? []) as Array<{ shop_task_id: string; Shift: LinkedShift | LinkedShift[] | null }>) {
            const s = Array.isArray(c.Shift) ? c.Shift[0] : c.Shift;
            if (!s || s.shift_status !== 'published') continue;
            shiftsByTask.set(c.shop_task_id, [...(shiftsByTask.get(c.shop_task_id) ?? []), s]);
        }

        let managers: string[] | null = null;
        const ownersAndManagers = async () => {
            if (managers) return managers;
            const { data } = await client.from('User').select('user_id, role').eq('business_id', business.business_id).in('role', ['owner', 'manager']);
            managers = ((data ?? []) as Array<{ user_id: string }>).map((u) => u.user_id);
            return managers;
        };
        const lastEndByDate = new Map<string, string | null>();
        const lastShiftEnd = async (date: string) => {
            if (lastEndByDate.has(date)) return lastEndByDate.get(date)!;
            const { data } = await client
                .from('Shift')
                .select('end_time')
                .eq('business_id', business.business_id)
                .eq('shift_status', 'published')
                .eq('shift_date', date)
                .order('end_time', { ascending: false })
                .limit(1);
            const end = (data?.[0]?.end_time as string | undefined) ?? null;
            lastEndByDate.set(date, end);
            return end;
        };
        const anyShiftLink = (taskId: string) => {
            const s = shiftsByTask.get(taskId)?.[0];
            return s ? `/attendance?shift_id=${s.shift_id}` : '/attendance';
        };

        /** Shifts carrying a task that are working now, whose person is clocked in. */
        const clockedInOn = async (taskId: string): Promise<LinkedShift[]> => {
            const onNow = (shiftsByTask.get(taskId) ?? []).filter((s) =>
                s.employee_id && s.Employee?.user_id
                && normalizeLocalTimestamp(s.start_time) <= nowLocal && nowLocal < normalizeLocalTimestamp(s.end_time));
            const clockedIn: LinkedShift[] = [];
            for (const s of onNow) {
                const { data: logs } = await client
                    .from('AttendanceLog')
                    .select('event_type, timestamp')
                    .eq('employee_id', s.employee_id)
                    .in('event_type', ['CLOCK_IN', 'CLOCK_OUT'])
                    .gte('timestamp', new Date(localToMs(s.start_time, tz) - 4 * 60 * 60_000).toISOString())
                    .lte('timestamp', nowIso)
                    .order('timestamp', { ascending: false })
                    .limit(1);
                if (logs?.[0]?.event_type === 'CLOCK_IN') clockedIn.push(s);
            }
            return clockedIn;
        };

        for (const t of pending) {
            // 1. Everyone clocked in on a shift carrying it, every N minutes.
            if (staffReminderDue(t, nowMs, tz)) {
                const clockedIn = await clockedInOn(t.shop_task_id);
                if (clockedIn.length > 0 && await claim(client, t.shop_task_id, 'last_reminded_at', t.last_reminded_at, nowIso)) {
                    const { title, message } = staffReminderText(t, nowLocal);
                    for (const s of clockedIn) {
                        await notify({
                            business_id: business.business_id,
                            user_ids: [s.Employee!.user_id!],
                            type: 'SHOP_TASK_DUE',
                            title,
                            message,
                            entity_id: t.shop_task_id,
                            entity_type: 'shop_task',
                            link_url: `/shifts?shiftId=${s.shift_id}`,
                        });
                        out.staff++;
                    }
                }
            }

            // 2. One alert to the owner and managers when it goes overdue.
            if (overdueAlertDue(t, nowLocal) && await claim(client, t.shop_task_id, 'overdue_alerted_at', null, nowIso)) {
                const to = await ownersAndManagers();
                if (to.length > 0) {
                    await notify({
                        business_id: business.business_id,
                        user_ids: to,
                        type: 'SHOP_TASK_OVERDUE',
                        title: '⚠️ Check overdue',
                        message: `${checkName(t)} is overdue and nobody has done it yet. Staff on shift are being reminded.`,
                        entity_id: t.shop_task_id,
                        entity_type: 'shop_task',
                        link_url: anyShiftLink(t.shop_task_id),
                    });
                    out.overdue++;
                }
            }

            // 3. One more if it is still not done when the day's last shift ends.
            if (finalAlertDue(t, nowLocal, await lastShiftEnd(t.period_key))
                && await claim(client, t.shop_task_id, 'final_alerted_at', null, nowIso)) {
                const to = await ownersAndManagers();
                if (to.length > 0) {
                    await notify({
                        business_id: business.business_id,
                        user_ids: to,
                        type: 'SHOP_TASK_OVERDUE',
                        title: '❗ Check not done today',
                        message: `${checkName(t)} was not done today. The last shift has ended.`,
                        entity_id: t.shop_task_id,
                        entity_type: 'shop_task',
                        link_url: anyShiftLink(t.shop_task_id),
                    });
                    out.final++;
                }
            }
        }

        // Monthly deadline tasks.
        for (const t of monthly) {
            // Last 2 days of the window: everyone clocked in on a shift carrying it, once a day.
            if (monthlyStaffReminderDue(t, nowLocal, tz)) {
                const clockedIn = await clockedInOn(t.shop_task_id);
                if (clockedIn.length > 0 && await claim(client, t.shop_task_id, 'last_reminded_at', t.last_reminded_at, nowIso)) {
                    for (const s of clockedIn) {
                        await notify({
                            business_id: business.business_id,
                            user_ids: [s.Employee!.user_id!],
                            type: 'SHOP_TASK_DUE',
                            title: '📅 Monthly task due soon',
                            message: `${monthlyName(t)} is still to do this month. Anyone on shift can do it — open your shift to tick it.`,
                            entity_id: t.shop_task_id,
                            entity_type: 'shop_task',
                            link_url: `/shifts?shiftId=${s.shift_id}`,
                        });
                        out.monthly++;
                    }
                }
            }

            // Deadline passed: one alert, and carry it over onto upcoming shifts.
            if (overdueAlertDue(t, nowLocal) && await claim(client, t.shop_task_id, 'overdue_alerted_at', null, nowIso)) {
                const to = await ownersAndManagers();
                if (to.length > 0) {
                    await notify({
                        business_id: business.business_id,
                        user_ids: to,
                        type: 'SHOP_TASK_OVERDUE',
                        title: '⚠️ Monthly task overdue',
                        message: `${monthlyName(t)} was not done by its deadline. It stays on shifts as overdue until someone does it.`,
                        entity_id: t.shop_task_id,
                        entity_type: 'shop_task',
                        link_url: '/checklists',
                    });
                    out.overdue++;
                }
                if (onMonthlyOverdue && t.source_template_id) {
                    try {
                        await onMonthlyOverdue(business.business_id, t.source_template_id);
                    } catch (err) {
                        console.error('[shared-reminders] carry-over re-sync failed:', err instanceof Error ? err.message : err);
                    }
                }
            } else if (monthlyDailyOwnerReminderDue(t, nowLocal, tz)
                && await claim(client, t.shop_task_id, 'final_alerted_at', t.final_alerted_at, nowIso)) {
                // Then one a day until it is done.
                const to = await ownersAndManagers();
                if (to.length > 0) {
                    await notify({
                        business_id: business.business_id,
                        user_ids: to,
                        type: 'SHOP_TASK_OVERDUE',
                        title: '📅 Monthly task still overdue',
                        message: `${monthlyName(t)} is still not done.`,
                        entity_id: t.shop_task_id,
                        entity_type: 'shop_task',
                        link_url: '/checklists',
                    });
                    out.monthly++;
                }
            }
        }
    }
    return out;
}
