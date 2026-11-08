/* ============================================
   Forgotten clock-outs (2026-11-05)

   Someone finishes a shift and walks out without clocking out. Before this:
   the next day the kiosk offered "Clock In (New Shift)", yesterday stayed
   clocked in for ever, its Sales Entry stayed "pending" for ever, and nobody
   was told.

   Now:
     1. Shift ended, still clocked in → the person is reminded to clock out
        (15 minutes after the end, and again at 2 hours).
     2. The shift is declared "forgot to clock out" when either
          - they clock in again for a new shift (next day), or
          - the shift's task window closes (16 h after the end) and they are
            still clocked in (the cron sweep).
        Then: a Sales Entry not submitted is recorded as NOT SUBMITTED, with the
        note "Not submitted — forgot to clock out"; the owners are told (hours
        to correct, sales to enter on the Sales page) and so is the person.
        Once per shift.

   The open clock-in is NOT closed automatically: inventing a clock-out time
   would put made-up hours on a timesheet. The owner corrects it in
   Attendance, as for any missed punch.

   Attendance timestamps are UTC instants; shift times are business-local
   wall-clock strings (convert with localToUtcMs).
   ============================================ */

import { createBusinessTimestamp } from './timezone-utils';
import { businessNow, normalizeLocalTimestamp } from './business-time';
import { SALES_ENTRY_ITEM_TYPE, normaliseDefaultClerks } from './sales-entry';
import { salesTaskProgress } from './sales-approval';
import type { createNotification } from './notifications';

// Loose like lib/sales-entry-server.ts: the cron's admin client and test stubs.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (table: string) => any };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Notify = typeof createNotification;

export const FORGOT_CLOCK_OUT_NOTE = 'Not submitted — forgot to clock out';
/** Matches TASK_WINDOW_AFTER_END_MINUTES in lib/roster-rules.ts. */
const WINDOW_AFTER_END_MS = 16 * 60 * 60_000;
const FIRST_NUDGE_MS = 15 * 60_000;
const SECOND_NUDGE_MS = 2 * 60 * 60_000;

/** A stored business-local timestamp as a UTC epoch, from its own date. */
export function localToUtcMs(value: string, tz: string): number {
    const local = normalizeLocalTimestamp(value);
    return Date.parse(createBusinessTimestamp(local.slice(0, 10), local.slice(11, 16), tz));
}

function hhmm(value: string): string {
    return normalizeLocalTimestamp(value).slice(11, 16);
}

function dayLabel(value: string): string {
    const d = normalizeLocalTimestamp(value).slice(0, 10);
    const [y, m, day] = d.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/**
 * Did this person clock in for the shift and not clock out since?
 * Looks from 4 h before the start: the first CLOCK_IN, then any CLOCK_OUT after it.
 */
export async function isStillClockedIn(db: Db, employeeId: string, shiftStartUtcMs: number): Promise<boolean> {
    const { data: logs } = await db
        .from('AttendanceLog')
        .select('event_type, timestamp')
        .eq('employee_id', employeeId)
        .gte('timestamp', new Date(shiftStartUtcMs - 4 * 60 * 60_000).toISOString())
        .order('timestamp', { ascending: true });
    const events = (logs ?? []) as Array<{ event_type: string; timestamp: string }>;
    const clockIn = events.findIndex((e) => e.event_type === 'CLOCK_IN');
    if (clockIn < 0) return false;
    return !events.slice(clockIn + 1).some((e) => e.event_type === 'CLOCK_OUT');
}

async function sentCount(db: Db, type: string, shiftId: string, userId?: string): Promise<{ count: number; last: number | null }> {
    let q = db.from('notifications').select('created_at').eq('type', type).eq('entity_id', shiftId);
    if (userId) q = q.eq('user_id', userId);
    const { data } = await q.order('created_at', { ascending: false });
    const rows = (data ?? []) as Array<{ created_at: string }>;
    return { count: rows.length, last: rows[0] ? Date.parse(rows[0].created_at) : null };
}

/**
 * Are this shift's sales still not submitted? Not every clerk the shift
 * needs is entered, or a clerk was sent back (2026-11-08). Waiting for the
 * owner's approval counts as submitted.
 */
async function unsubmittedSalesTasks(db: Db, shiftId: string): Promise<Row[]> {
    const { data: tasks } = await db
        .from('ShiftChecklistItem')
        .select('checklist_item_id, status, reason, business_id')
        .eq('shift_id', shiftId)
        .eq('item_type', SALES_ENTRY_ITEM_TYPE)
        .neq('status', 'done');
    const open = (tasks ?? []) as Row[];
    if (open.length === 0) return [];
    const { data: own } = await db
        .from('ShiftSale')
        .select('*')
        .in('checklist_item_id', open.map((t) => t.checklist_item_id));
    const { data: otherClerks } = await db
        .from('ShiftSale')
        .select('*')
        .eq('shift_id', shiftId)
        .is('checklist_item_id', null);
    const others = (Array.isArray(otherClerks) ? otherClerks : []) as Row[];
    const out: Row[] = [];
    for (const t of open) {
        const rows = [...((Array.isArray(own) ? own : []) as Row[]).filter((r) => r.checklist_item_id === t.checklist_item_id), ...others];
        let needed = 1;
        if (t.business_id) {
            const { data: biz, error } = await db.from('Business').select('sales_entry_default_clerks').eq('business_id', t.business_id).maybeSingle();
            needed = normaliseDefaultClerks(error ? null : (biz as Row | null)?.sales_entry_default_clerks);
        }
        if (!salesTaskProgress(rows, needed).canClockOut) out.push(t);
    }
    return out;
}

async function ownerIds(db: Db, businessId: string): Promise<string[]> {
    const { data } = await db.from('User').select('user_id').eq('business_id', businessId).eq('role', 'owner');
    return ((data ?? []) as Array<{ user_id: string }>).map((o) => o.user_id);
}

export interface ForgottenShift {
    shift_id: string;
    business_id: string;
    employee_id: string;
    start_time: string;
    end_time: string;
    employeeName: string;
    userId: string | null;
}

/**
 * Declares a shift "forgot to clock out", once. Records any unsubmitted Sales
 * Entry as not submitted (with the note), and tells the owners and the person.
 * Returns false when it had already been done.
 */
export async function finaliseForgottenClockOut(db: Db, notify: Notify, shift: ForgottenShift): Promise<boolean> {
    const already = await sentCount(db, 'FORGOT_CLOCK_OUT', shift.shift_id);
    if (already.count > 0) return false;

    const unsubmitted = await unsubmittedSalesTasks(db, shift.shift_id);
    for (const task of unsubmitted) {
        const { error } = await db
            .from('ShiftChecklistItem')
            .update({ status: 'not_done', reason: FORGOT_CLOCK_OUT_NOTE, updated_at: new Date().toISOString() })
            .eq('checklist_item_id', task.checklist_item_id);
        if (error) console.error('[forgotten-clock-out] Sales task not marked:', error.message);
    }

    const when = `${dayLabel(shift.start_time)} (${hhmm(shift.start_time)}–${hhmm(shift.end_time)})`;
    const salesLine = unsubmitted.length > 0 ? ' Their sales were NOT submitted — enter them on the Sales page.' : '';
    const owners = (await ownerIds(db, shift.business_id)).filter((id) => id !== shift.userId);
    if (owners.length > 0) {
        await notify({
            business_id: shift.business_id,
            user_ids: owners,
            type: 'FORGOT_CLOCK_OUT',
            title: `⚠️ ${shift.employeeName} forgot to clock out`,
            message: `${shift.employeeName} did not clock out of their shift on ${when}. Correct the hours in Attendance.${salesLine}`,
            entity_id: shift.shift_id,
            entity_type: 'shift',
            link_url: `/owner/attendance?shift_id=${shift.shift_id}`,
            supabaseClient: db,
        });
    }
    if (shift.userId) {
        await notify({
            business_id: shift.business_id,
            user_ids: [shift.userId],
            type: 'FORGOT_CLOCK_OUT',
            title: '⚠️ You did not clock out',
            message: `You did not clock out of your shift on ${when}. Your manager has been told and will correct your hours.${unsubmitted.length > 0 ? ' Its sales were recorded as not submitted.' : ''}`,
            entity_id: shift.shift_id,
            entity_type: 'shift',
            link_url: `/employee/shifts?shiftId=${shift.shift_id}`,
            supabaseClient: db,
        });
    }
    return true;
}

/**
 * A new clock-in while the last one was never closed (the kiosk's
 * "Clock In (New Shift)"): finalise the shift that clock-in belonged to.
 * `openClockIn` is the last attendance event, which was not a CLOCK_OUT.
 */
export async function finaliseShiftOfOpenClockIn(
    db: Db,
    notify: Notify,
    args: { employeeId: string; businessId: string; employeeName: string; userId: string | null; openClockIn: { timestamp: string } ; tz: string },
): Promise<void> {
    const ref = Date.parse(args.openClockIn.timestamp);
    const fromLocal = businessNow(args.tz, new Date(ref - 20 * 60 * 60_000));
    const toLocal = businessNow(args.tz, new Date(ref + 20 * 60 * 60_000));
    const { data: shifts } = await db
        .from('Shift')
        .select('shift_id, business_id, employee_id, start_time, end_time')
        .eq('employee_id', args.employeeId)
        .eq('shift_status', 'published')
        .gte('end_time', fromLocal)
        .lte('start_time', toLocal);
    const { resolveClockOutShift } = await import('./shift-utils');
    const shift = resolveClockOutShift((shifts ?? []) as Row[], args.tz, args.openClockIn.timestamp);
    if (!shift) return;
    await finaliseForgottenClockOut(db, notify, {
        shift_id: shift.shift_id,
        business_id: shift.business_id,
        employee_id: shift.employee_id,
        start_time: shift.start_time,
        end_time: shift.end_time,
        employeeName: args.employeeName,
        userId: args.userId,
    });
}

/**
 * Cron, every 5 minutes. For each published shift that ended between 15
 * minutes and 40 hours ago and whose person is still clocked in:
 *   - before the task window closes: remind them to clock out (at 15 min and 2 h);
 *   - after it closes: finalise it as forgotten.
 */
export async function sweepForgottenClockOuts(db: Db, notify: Notify, now: Date = new Date()): Promise<{ reminded: number; finalised: number }> {
    let reminded = 0;
    let finalised = 0;
    const nowMs = now.getTime();

    const { data: businesses, error } = await db.from('Business').select('business_id, timezone');
    if (error) throw new Error(error.message);

    for (const business of (businesses ?? []) as Row[]) {
        const tz = business.timezone || 'Australia/Sydney';
        const { data: shifts } = await db
            .from('Shift')
            .select('shift_id, business_id, employee_id, start_time, end_time, Employee:employee_id(user_id, first_name, last_name)')
            .eq('business_id', business.business_id)
            .eq('shift_status', 'published')
            .gte('end_time', businessNow(tz, new Date(nowMs - 40 * 60 * 60_000)))
            .lte('end_time', businessNow(tz, new Date(nowMs - FIRST_NUDGE_MS)));

        for (const shift of (shifts ?? []) as Row[]) {
            if (!shift.employee_id || !shift.start_time || !shift.end_time) continue;
            const endMs = localToUtcMs(shift.end_time, tz);
            const startMs = localToUtcMs(shift.start_time, tz);
            if (!(await isStillClockedIn(db, shift.employee_id, startMs))) continue;

            const userId: string | null = shift.Employee?.user_id ?? null;
            const name = [shift.Employee?.first_name, shift.Employee?.last_name].filter(Boolean).join(' ') || 'A staff member';

            if (nowMs - endMs >= WINDOW_AFTER_END_MS) {
                const done = await finaliseForgottenClockOut(db, notify, {
                    shift_id: shift.shift_id, business_id: shift.business_id, employee_id: shift.employee_id,
                    start_time: shift.start_time, end_time: shift.end_time, employeeName: name, userId,
                });
                if (done) finalised++;
                continue;
            }

            if (!userId) continue;
            const sent = await sentCount(db, 'SHIFT_STILL_CLOCKED_IN', shift.shift_id, userId);
            const due = (sent.count === 0 && nowMs - endMs >= FIRST_NUDGE_MS)
                || (sent.count === 1 && nowMs - endMs >= SECOND_NUDGE_MS);
            if (!due) continue;

            const salesOpen = (await unsubmittedSalesTasks(db, shift.shift_id)).length > 0;
            await notify({
                business_id: shift.business_id,
                user_ids: [userId],
                type: 'SHIFT_STILL_CLOCKED_IN',
                title: '⏰ You are still clocked in',
                message: `Your shift ended at ${hhmm(shift.end_time)} and you have not clocked out.${salesOpen ? ' Enter your sales in My Shifts first, then' : ''} Clock out on the kiosk now.`,
                entity_id: shift.shift_id,
                entity_type: 'shift',
                link_url: `/employee/shifts?shiftId=${shift.shift_id}`,
                supabaseClient: db,
            });
            reminded++;
        }
    }
    return { reminded, finalised };
}
