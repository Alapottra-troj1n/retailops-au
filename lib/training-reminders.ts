import type { SupabaseClient } from '@supabase/supabase-js';
import { createNotification } from '@/lib/notifications';
import { loadCandidates } from '@/lib/staff-messages';
import { businessNow } from '@/lib/business-time';
import {
    assignmentStatus,
    syncAutoAssignments,
    type TrainingAssignment,
    type TrainingItem,
} from '@/lib/training-engine';

/*
 * Training reminders (PDF §13 "notifications for overdue training"; migration
 * 055). Rides on the 5-minute shift-reminders cron, so it needs no pg_cron job
 * of its own, but only does anything once an hour (the tick in the first five
 * minutes) and only in the business's daytime, 09:00–20:59 — nobody should be
 * woken by a training reminder.
 *
 * Each hourly pass, per business:
 *   1. gives auto-assign packs to anyone newly in their roles;
 *   2. tells each person whose training became overdue, or whose refresher fell
 *      due, in one push per person;
 *   3. tells owners and managers, in one push, how many items became overdue.
 *
 * Remembered on the assignment, so no one is told twice:
 *   overdue_notified_at    set when the overdue push goes. Sent again only a
 *                          week later if it is still overdue, or after a new
 *                          completion round (a refresher that ran out).
 *   refresher_notified_at  set when the "refresher due" push goes; sent again
 *                          only after the next completion.
 */

export const REMIND_FROM_HOUR = 9;
export const REMIND_UNTIL_HOUR = 21;
export const OVERDUE_REPEAT_DAYS = 7;

type Row = TrainingAssignment & { overdue_notified_at?: string | null; refresher_notified_at?: string | null };

/**
 * Which assignments need a push now. Pure, for tests.
 *   overdue        overdue, and not told since it became so (or for a week)
 *   refresher      refresher due, and not told since the last completion
 *   firstOverdue   the overdue ones never told about before — what managers hear
 */
export function pickReminders(
    rows: Row[],
    items: Map<string, Pick<TrainingItem, 'retrain_months' | 'is_active'>>,
    today: string,
    nowMs: number,
    timeZone?: string | null
): { overdue: Row[]; refresher: Row[]; firstOverdue: Row[] } {
    const overdue: Row[] = [];
    const refresher: Row[] = [];
    const firstOverdue: Row[] = [];
    const weekMs = OVERDUE_REPEAT_DAYS * 24 * 60 * 60 * 1000;

    for (const a of rows) {
        const item = items.get(a.item_id);
        if (!item || !item.is_active) continue;
        const status = assignmentStatus(a, today, item, timeZone);

        if (status === 'overdue') {
            const last = a.overdue_notified_at ? Date.parse(a.overdue_notified_at) : null;
            // A notice from before the latest completion was for an earlier round.
            const stale = last !== null && a.completed_at && last < Date.parse(a.completed_at);
            if (last === null || stale) {
                overdue.push(a);
                firstOverdue.push(a);
            } else if (nowMs - last >= weekMs) {
                overdue.push(a);
            }
        } else if (status === 'refresher_due') {
            const last = a.refresher_notified_at ? Date.parse(a.refresher_notified_at) : null;
            if (last === null || (a.completed_at && last < Date.parse(a.completed_at))) refresher.push(a);
        }
    }
    return { overdue, refresher, firstOverdue };
}

/** Is this the hourly tick, in the business's daytime? `nowLocal` is 'YYYY-MM-DDTHH:mm:ss'. */
export function isReminderTick(nowLocal: string): boolean {
    const hour = Number(nowLocal.slice(11, 13));
    const minute = Number(nowLocal.slice(14, 16));
    return minute < 5 && hour >= REMIND_FROM_HOUR && hour < REMIND_UNTIL_HOUR;
}

export async function sendTrainingReminders(
    db: SupabaseClient,
    now: Date = new Date(),
    opts: { force?: boolean } = {}
): Promise<{ businesses: number; staff: number; managers: number; autoAssigned: number }> {
    const totals = { businesses: 0, staff: 0, managers: 0, autoAssigned: 0 };

    // Only businesses that use training at all.
    const { data: used, error: usedError } = await db.from('TrainingItem').select('business_id').eq('is_active', true);
    if (usedError) throw usedError;
    const businessIds = [...new Set(((used ?? []) as Array<{ business_id: string }>).map(r => r.business_id))];
    if (businessIds.length === 0) return totals;

    const { data: businesses, error: bizError } = await db.from('Business').select('business_id, timezone').in('business_id', businessIds);
    if (bizError) throw bizError;

    for (const business of (businesses ?? []) as Array<{ business_id: string; timezone: string | null }>) {
        const tz = business.timezone || 'Australia/Sydney';
        const nowLocal = businessNow(tz, now);
        if (!opts.force && !isReminderTick(nowLocal)) continue;
        const today = nowLocal.slice(0, 10);
        const bid = business.business_id;
        totals.businesses++;

        try {
            totals.autoAssigned += (await syncAutoAssignments(db, bid, today)).created;

            const [itemsRes, assignmentsRes, people] = await Promise.all([
                db.from('TrainingItem').select('*').eq('business_id', bid),
                db.from('TrainingAssignment').select('*').eq('business_id', bid),
                loadCandidates(db, bid),
            ]);
            if (itemsRes.error) throw itemsRes.error;
            if (assignmentsRes.error) throw assignmentsRes.error;

            const items = new Map(((itemsRes.data ?? []) as TrainingItem[]).map(i => [i.item_id, i]));
            const userByEmployee = new Map(people.map(p => [p.employee_id, p.user_id]));
            // Current staff only — someone who has left is not chased.
            const rows = ((assignmentsRes.data ?? []) as Row[]).filter(a => userByEmployee.has(a.employee_id));
            const picked = pickReminders(rows, items, today, now.getTime(), tz);
            const stamp = now.toISOString();

            // ── Staff: one push each ────────────────────────────────────────
            const perPerson = new Map<string, { overdue: number; refresher: number }>();
            for (const a of picked.overdue) {
                const c = perPerson.get(a.employee_id) ?? { overdue: 0, refresher: 0 };
                c.overdue++;
                perPerson.set(a.employee_id, c);
            }
            for (const a of picked.refresher) {
                const c = perPerson.get(a.employee_id) ?? { overdue: 0, refresher: 0 };
                c.refresher++;
                perPerson.set(a.employee_id, c);
            }

            for (const [employeeId, c] of perPerson) {
                const userId = userByEmployee.get(employeeId);
                if (!userId) continue;
                const parts = [
                    c.overdue > 0 ? `${c.overdue} overdue` : null,
                    c.refresher > 0 ? `${c.refresher} refresher${c.refresher === 1 ? '' : 's'} due` : null,
                ].filter(Boolean).join(' and ');
                await createNotification({
                    business_id: bid,
                    user_ids: [userId],
                    type: 'TRAINING_DUE',
                    title: c.overdue > 0 ? 'Training overdue' : 'Training refresher due',
                    message: `You have ${parts} training. Open My Training to finish it.`,
                    entity_type: 'training',
                    party_user_ids: [userId],
                });
                totals.staff++;
            }

            // Stamp what was sent, so the next hour does not send it again.
            if (picked.overdue.length > 0) {
                await db.from('TrainingAssignment').update({ overdue_notified_at: stamp })
                    .eq('business_id', bid).in('assignment_id', picked.overdue.map(a => a.assignment_id));
            }
            if (picked.refresher.length > 0) {
                await db.from('TrainingAssignment').update({ refresher_notified_at: stamp })
                    .eq('business_id', bid).in('assignment_id', picked.refresher.map(a => a.assignment_id));
            }

            // ── Owners and managers: one summary of what newly went overdue ──
            if (picked.firstOverdue.length > 0) {
                const { data: owners } = await db.from('User').select('user_id').eq('business_id', bid).eq('role', 'owner');
                const managers = people.filter(p => p.role === 'manager').map(p => p.user_id);
                const recipients = [...new Set([...((owners ?? []) as Array<{ user_id: string }>).map(o => o.user_id), ...managers])];
                if (recipients.length > 0) {
                    const staffCount = new Set(picked.firstOverdue.map(a => a.employee_id)).size;
                    const n = picked.firstOverdue.length;
                    await createNotification({
                        business_id: bid,
                        user_ids: recipients,
                        type: 'TRAINING_OVERDUE_SUMMARY',
                        title: 'Training overdue',
                        message: `${n} training item${n === 1 ? '' : 's'} became overdue for ${staffCount} ${staffCount === 1 ? 'person' : 'people'}. See who on the Training page.`,
                        entity_type: 'training',
                    });
                    totals.managers += recipients.length;
                }
            }
        } catch (err) {
            // One business failing must not stop the others.
            console.error(`[training-reminders] ${bid} failed:`, err instanceof Error ? err.message : err);
        }
    }

    return totals;
}
