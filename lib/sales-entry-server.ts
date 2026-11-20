/* ============================================
   Sales Entry task — the server half (migration 051)

   The clock-out gate, the lock at clock-out, the owner's variance alert and
   the pre-shift-end push. The pure rules are in lib/sales-entry.ts.
   ============================================ */

import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from './supabase/admin';
import { createNotification } from './notifications';
import { businessNow, normalizeLocalTimestamp } from './business-time';
import { createBusinessTimestamp } from './timezone-utils';
import {
    SALES_ENTRY_ITEM_TYPE,
    describeLead,
    isSalesEntryEditable,
    normaliseDefaultClerks,
    normaliseSalesReminderSettings,
    normaliseThreshold,
    type SalesVariance,
} from './sales-entry';
import { getBusinessTimezone, type AuthUser } from './auth';
import { approvalStatusOf, entryApprovalStatus, salesTaskProgress, type SalesTaskProgress } from './sales-approval';
import { FORGOT_CLOCK_OUT_NOTE, isStillClockedIn } from './forgotten-clock-out';
import { hasAccess, hasApiAccess } from './permissions/modules';
import { callerEmployeeId, canManageShiftTasks } from './roster-guards';
import { isTaskWindowOpen } from './roster-rules';

// Loose on purpose, as in lib/task-reminders.ts: the cron passes its admin
// client and tests pass a stub; neither needs the generated table types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (table: string) => any };
type Client = SupabaseClient | Db;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

/** The sales reminder repeats this often, and stops this long after the shift ends. */
export const SALES_REMINDER_REPEAT_MS = 10 * 60_000;
export const SALES_REMINDER_AFTER_END_MS = 60 * 60_000;

export const SALES_REQUIRED_MESSAGE =
    'Sales Entry Required: upload your end-of-shift docket and safe-drop slip in My Shifts before clocking out.';
/** Starts with "Sales Entry Required" so the kiosk shows its sales pop-up for both. */
export const SALES_REJECTED_PREFIX = 'Sales Entry Required: the owner sent your sales back.';

/* ── Who may do what with one sales task ──────────────────────────────────── */

/** The business owner: the only one who approves or rejects a sales entry. */
export function isOwnerUser(authUser: Pick<AuthUser, 'role' | 'base_role'>): boolean {
    return authUser.role === 'owner' || authUser.base_role === 'owner';
}

/**
 * Who decides staff sales: approve, reject, and fix or delete a sent-back
 * entry (2026-11-20, owner's rule). The owner, and anyone the owner gave
 * Sales "Full access", who can do everything the owner does here. "Add &
 * edit" and "View only" see the entries but cannot decide them.
 *
 * Full access is the level that clears a 'delete' need, which is why that is
 * the check. A direct grant only: implied read access never decides.
 */
export function canDecideSales(authUser: Pick<AuthUser, 'role' | 'base_role' | 'permissions'>): boolean {
    return isOwnerUser(authUser) || hasAccess(authUser.permissions, 'sales', 'delete');
}

export interface SalesTaskContext {
    item: Row;
    shift: { shift_id: string; employee_id: string | null; shift_status: string; start_time: string; end_time: string; shift_date: string };
    sale: Row | null;
    /** Every clerk row on the shift: the task's own (clerk 1) first, then the rest. */
    rows: Row[];
    /** The entry as a whole (lib/sales-approval.ts entryApprovalStatus); null before a submit. */
    approval: 'pending' | 'approved' | 'rejected' | null;
    /**
     * Writes are open only because a clerk was sent back: after clock-out (or
     * outside the shift), the person may fix the rejected clerks and nothing else.
     */
    onlyRejected: boolean;
    /** The caller is the person rostered on this shift. */
    isAssignee: boolean;
    /** May upload, edit and submit: the assignee, while the shift's task window is open and before clock-out. */
    canWrite: boolean;
    /** May see the money: the assignee, the owner, or anyone granted Sales. */
    canSeeFigures: boolean;
    /** Why canWrite is false, in words the person can act on. */
    readOnlyReason: string | null;
}

/** "Mon 9 Nov" from a stored date or local timestamp. */
function shiftDayLabel(value: string): string {
    const d = normalizeLocalTimestamp(value).slice(0, 10);
    const [y, m, day] = d.split('-').map(Number);
    if (!y || !m || !day) return 'another day';
    return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

export const NOT_CLOCKED_IN_MESSAGE = 'Clock in to this shift first — sales can only be entered while you are clocked in.';

/**
 * Is this person clocked in now (on shift or on a break) for a shift starting
 * at `shiftStartLocal`? Reads attendance from four hours before the start —
 * the same window tasks open in — and goes by the latest event, so clocking
 * out and back in again counts.
 */
export async function isClockedInForShift(db: Db, employeeId: string, shiftStartLocal: string, tz: string): Promise<boolean> {
    const startLocal = normalizeLocalTimestamp(shiftStartLocal);
    const startMs = Date.parse(createBusinessTimestamp(startLocal.slice(0, 10), startLocal.slice(11, 16), tz));
    if (!Number.isFinite(startMs)) return false;
    const { data: logs, error } = await db
        .from('AttendanceLog')
        .select('event_type, timestamp')
        .eq('employee_id', employeeId)
        .gte('timestamp', new Date(startMs - 4 * 60 * 60_000).toISOString())
        .order('timestamp', { ascending: false })
        .limit(1);
    if (error) return false;
    const latest = (logs ?? [])[0] as { event_type?: string } | undefined;
    return !!latest && ['CLOCK_IN', 'BREAK_START', 'BREAK_END'].includes(String(latest.event_type));
}

/**
 * Loads a sales task and decides access. Null when the caller may not even
 * know it exists — a colleague's shift reads as not found, as the task route does.
 *
 * Read with the admin client: ShiftSale is owner-only under RLS, and staff
 * must reach their own row. Every check below stands in for that policy.
 */
export async function loadSalesTaskContext(
    authUser: AuthUser,
    shiftId: string,
    itemId: string,
): Promise<SalesTaskContext | null> {
    const admin = createAdminClient();

    const { data: item } = await admin
        .from('ShiftChecklistItem')
        .select('*')
        .eq('checklist_item_id', itemId)
        .eq('shift_id', shiftId)
        .eq('business_id', authUser.business_id)
        .maybeSingle();
    if (!item || item.item_type !== SALES_ENTRY_ITEM_TYPE) return null;

    const { data: shift } = await admin
        .from('Shift')
        .select('shift_id, employee_id, shift_status, start_time, end_time, shift_date')
        .eq('shift_id', shiftId)
        .eq('business_id', authUser.business_id)
        .maybeSingle();
    if (!shift) return null;

    const ownId = await callerEmployeeId(authUser, admin);
    const isAssignee = !!ownId && shift.employee_id === ownId;
    const isOwner = isOwnerUser(authUser);
    const canSeeFigures = isAssignee || isOwner || hasApiAccess(authUser.permissions, 'sales', 'read');

    if (!isAssignee && !canSeeFigures && !canManageShiftTasks(authUser, 'read')) return null;
    if (isAssignee && !canManageShiftTasks(authUser, 'read') && shift.shift_status !== 'published') return null;

    const { data: sale } = await admin
        .from('ShiftSale')
        .select('*')
        .eq('checklist_item_id', itemId)
        .maybeSingle();
    // The other clerks on the shift (checklist_item_id null), oldest first.
    const { data: siblings } = await admin
        .from('ShiftSale')
        .select('*')
        .eq('shift_id', shiftId)
        .eq('business_id', authUser.business_id)
        .is('checklist_item_id', null)
        .order('created_at', { ascending: true });
    const rows: Row[] = [...(sale ? [sale] : []), ...(Array.isArray(siblings) ? (siblings as Row[]) : [])];

    const tz = await getBusinessTimezone(authUser.business_id);
    const windowOpen = isTaskWindowOpen(shift, businessNow(tz));

    // Owner approval, per clerk (054, 2026-11-07). An approved clerk is final,
    // but the entry stays open: the next register's clerk can still be added
    // until clock-out. A clerk sent back can be fixed even after clock-out.
    const approval = entryApprovalStatus(rows);
    const reopened = rows.some((r) => approvalStatusOf(r) === 'rejected');
    const locked = rows.some((r) => !!r.locked_at);

    // Why the shift itself is closed to new entries, if it is.
    let closedReason: string | null = null;
    if (locked) closedReason = 'Locked — you have clocked out of this shift.';
    // Names the day: two shifts with the same hours on consecutive days look
    // identical, and "this shift has finished" on yesterday's read as today's.
    else if (!windowOpen) closedReason = `This is the shift on ${shiftDayLabel(shift.shift_date || shift.start_time)}, which has finished — its sales can no longer be changed here. If you are on a shift now, open it from Ongoing in My Shifts.`;
    // Sales are entered while on the shift, like every other task (9.6).
    else if (shift.employee_id && !(await isClockedInForShift(admin, shift.employee_id, shift.start_time, tz))) {
        closedReason = NOT_CLOCKED_IN_MESSAGE;
    }

    let readOnlyReason: string | null = null;
    if (!isAssignee) readOnlyReason = 'Only the person on this shift can enter its sales.';
    else if (shift.shift_status !== 'published') readOnlyReason = 'This shift is not published yet.';
    else if (sale?.entered_by && sale.entered_by !== authUser.user_id) readOnlyReason = 'Only the person who uploaded this entry can change it.';
    else if (closedReason && !reopened) readOnlyReason = closedReason;

    const canWrite = readOnlyReason === null && (reopened || isSalesEntryEditable(locked ? { locked_at: 'locked' } : null, windowOpen));
    const onlyRejected = canWrite && !!closedReason && reopened;

    return { item, shift, sale: sale ?? null, rows, approval, onlyRejected, isAssignee, canWrite, canSeeFigures, readOnlyReason };
}

/** The business's alert threshold, $2.00 on a database that has not run 051. */
export async function getSalesVarianceThreshold(client: Client, businessId: string): Promise<number> {
    const { data, error } = await (client as Db)
        .from('Business')
        .select('sales_variance_threshold')
        .eq('business_id', businessId)
        .maybeSingle();
    if (error) return normaliseThreshold(null);
    return normaliseThreshold(data?.sales_variance_threshold);
}

/** How many clerks a shift has: the owner's setting (migration 057), 2 before it. */
export async function getDefaultClerks(client: Client, businessId: string): Promise<number> {
    const { data, error } = await (client as Db)
        .from('Business')
        .select('sales_entry_default_clerks')
        .eq('business_id', businessId)
        .maybeSingle();
    return normaliseDefaultClerks(error ? null : data?.sales_entry_default_clerks);
}

/** Every clerk row on a shift: the task's own first, then the others. */
export async function shiftClerkRows(db: Db, shiftId: string, itemId: string): Promise<Row[]> {
    const { data: own } = await db.from('ShiftSale').select('*').eq('checklist_item_id', itemId);
    const { data: others } = await db.from('ShiftSale').select('*').eq('shift_id', shiftId).is('checklist_item_id', null);
    return [...(Array.isArray(own) ? own : []), ...(Array.isArray(others) ? others : [])] as Row[];
}

/**
 * Sets the Sales Entry task's status from its clerks (2026-11-08): 'done'
 * only when every clerk the shift needs is entered and approved, otherwise
 * 'pending'. Called after a submit, an owner decision, or a clerk removed.
 */
export async function syncSalesTaskStatus(args: {
    client: Client;
    businessId: string;
    shiftId: string;
    itemId: string;
    actorUserId?: string | null;
}): Promise<SalesTaskProgress> {
    const db = args.client as Db;
    const rows = await shiftClerkRows(db, args.shiftId, args.itemId);
    const progress = salesTaskProgress(rows, await getDefaultClerks(db, args.businessId));
    const own = rows.find((r) => r.checklist_item_id === args.itemId);
    const now = new Date().toISOString();
    const update = progress.done
        ? { status: 'done', reason: null, completed_at: now, completed_by: args.actorUserId ?? null, shift_sale_id: own?.shift_sale_id ?? null, updated_at: now }
        : { status: 'pending', completed_at: null, completed_by: null, shift_sale_id: own?.shift_sale_id ?? null, updated_at: now };
    const { error } = await db.from('ShiftChecklistItem').update(update).eq('checklist_item_id', args.itemId).eq('shift_id', args.shiftId);
    if (error) console.error('[sales-entry] Task status not updated:', error.message);
    return progress;
}

/** "Clerk 2" / "2 more clerks". */
function missingClerksText(p: SalesTaskProgress): string {
    return p.missing === 1 ? '1 more clerk' : `${p.missing} more clerks`;
}

/**
 * Is a Sales Entry task on this shift still not submitted?
 *
 * Runs BEFORE the general checklist gate so the kiosk can show the sales
 * pop-up rather than a generic "tasks pending". 'done' is the only way out:
 * the task route refuses Not Done and N/A for this type, so a reason typed
 * into a box cannot stand in for the figures.
 */
export async function validateClockOutSales(
    shiftId: string,
    client: Client,
): Promise<{ blocked: boolean; pendingTasks: string[]; rejected: boolean; rejectionReason: string | null; message: string }> {
    const db = client as Db;
    const { data, error } = await db
        .from('ShiftChecklistItem')
        .select('checklist_item_id, task_text, status, reason, business_id')
        .eq('shift_id', shiftId)
        .eq('item_type', SALES_ENTRY_ITEM_TYPE);
    if (error) throw error;
    const tasks = (data ?? []) as Array<{ checklist_item_id: string; task_text: string; status: string; reason?: string | null; business_id?: string }>;
    // Already recorded as not submitted because the clock-out was forgotten
    // (lib/forgotten-clock-out.ts): the owner has been told; it no longer blocks.
    // 'done' means every clerk entered and approved: nothing left to do.
    const open = tasks.filter((t) => t.status !== 'done' && t.reason !== FORGOT_CLOCK_OUT_NOTE);
    if (open.length === 0) return { blocked: false, pendingTasks: [], rejected: false, rejectionReason: null, message: '' };

    // The clerks are the record (2026-11-08): every clerk the shift needs must
    // be entered and none sent back. Waiting for the owner does not block.
    const stillOpen: typeof open = [];
    let rejectionReason: string | null = null;
    let rejected = false;
    let missingText: string | null = null;
    for (const task of open) {
        const rows = await shiftClerkRows(db, shiftId, task.checklist_item_id);
        const needed = task.business_id ? await getDefaultClerks(db, task.business_id) : 1;
        const progress = salesTaskProgress(rows, needed);
        if (progress.canClockOut) continue;
        if (progress.rejected > 0) {
            rejected = true;
            rejectionReason = rejectionReason ?? (rows.find((r) => approvalStatusOf(r) === 'rejected')?.rejection_reason || null);
        } else if (progress.entered > 0) {
            missingText = missingText ?? missingClerksText(progress);
        }
        stillOpen.push(task);
    }

    if (stillOpen.length === 0) return { blocked: false, pendingTasks: [], rejected: false, rejectionReason: null, message: '' };
    return {
        blocked: true,
        pendingTasks: stillOpen.map((t) => t.task_text),
        rejected,
        rejectionReason,
        message: rejected
            ? `${SALES_REJECTED_PREFIX}${rejectionReason ? ` "${rejectionReason}"` : ''} Fix it in My Shifts and resubmit, then clock out.`
            : missingText
                ? `Sales Entry Required: enter ${missingText} in My Shifts (one per register) before clocking out.`
                : SALES_REQUIRED_MESSAGE,
    };
}

/** Clock-out happened: the entry can no longer be changed by the person on the shift. */
export async function lockShiftSales(shiftId: string): Promise<void> {
    const admin = createAdminClient();
    const { error } = await admin
        .from('ShiftSale')
        .update({ locked_at: new Date().toISOString() })
        .eq('shift_id', shiftId)
        .is('locked_at', null);
    if (error) console.error('[sales-entry] Lock at clock-out failed:', error.message);
}

/** Push to the person on the shift when the kiosk refuses their clock-out. */
export async function notifySalesEntryRequired(args: {
    userId: string;
    businessId: string;
    shiftId: string;
    /** The owner sent the entry back: say so rather than "upload your docket". */
    rejectionReason?: string | null;
    rejected?: boolean;
}): Promise<void> {
    await createNotification({
        business_id: args.businessId,
        user_ids: [args.userId],
        type: 'SALES_ENTRY_REQUIRED',
        title: args.rejected ? '🧾 Sales sent back — fix before clock-out' : '🧾 Sales entry required',
        message: args.rejected
            ? `Clock-out blocked — the owner sent your sales back${args.rejectionReason ? `: "${args.rejectionReason}"` : '.'} Fix and resubmit, then try again.`
            : 'Clock-out blocked — upload your end-of-shift docket and safe-drop slip, then try again.',
        entity_id: args.shiftId,
        entity_type: 'shift',
        link_url: `/employee/shifts?shiftId=${args.shiftId}`,
        supabaseClient: createAdminClient(),
    });
}

/**
 * Tell every owner a sales entry was submitted or changed — on every submit,
 * not only on a mismatch. A mismatch goes out as SALES_VARIANCE (its own
 * preference toggle, a warning title); anything else as SALES_SUBMITTED.
 *
 * The person who submitted is left out when they are an owner themselves.
 * Callers must AWAIT this: on Vercel an unawaited promise can be frozen the
 * moment the response is sent, and the owner then hears nothing.
 */
export async function notifyOwnersOfSalesSubmission(args: {
    businessId: string;
    actorUserId: string;
    employeeName: string;
    shiftId: string;
    tradingDate: string;
    operatorLabel: string | null;
    cashSales: number;
    eftposSales: number;
    variance: SalesVariance;
    /** Every clerk on the entry. A clerk whose safe drop is off gets its own warning. */
    clerks?: Array<{ operator_label: string; cash_sales: number; eftpos_sales: number; flagged: boolean; warning: string | null }>;
    resubmitted: boolean;
}): Promise<void> {
    const admin = createAdminClient();
    const { data: owners, error } = await admin
        .from('User')
        .select('user_id')
        .eq('business_id', args.businessId)
        .eq('role', 'owner');
    if (error) {
        console.error('[sales-entry] Owner lookup failed:', error.message);
        return;
    }
    const recipients = (owners ?? [])
        .map((o: { user_id: string }) => o.user_id)
        .filter((id: string) => id !== args.actorUserId);
    if (recipients.length === 0) return;

    const clerks = args.clerks ?? [];
    const verbFor = args.resubmitted ? 'updated' : 'submitted';
    const send = async (type: 'SALES_VARIANCE' | 'SALES_SUBMITTED', title: string, message: string) => {
        const sent = await createNotification({
            business_id: args.businessId,
            user_ids: recipients,
            actor_id: args.actorUserId,
            type,
            title,
            message: `${message} Tap to approve or reject.`,
            entity_id: args.shiftId,
            entity_type: 'shift',
            link_url: `/owner/sales?review=${args.shiftId}`,
            supabaseClient: admin,
        });
        if (sent && 'success' in sent && sent.success === false) {
            console.error('[sales-entry] Owner notification failed:', 'error' in sent ? sent.error : sent);
        }
    };

    // One warning per clerk whose safe drop is off: "⚠️ Mismatch warning for Clerk 2".
    const flaggedClerks = clerks.filter((c) => c.flagged);
    if (flaggedClerks.length > 0) {
        for (const clerk of flaggedClerks) {
            await send(
                'SALES_VARIANCE',
                `⚠️ Mismatch warning for ${clerk.operator_label}`,
                `${args.employeeName} ${verbFor} sales for ${args.tradingDate}. ${clerk.warning ?? ''}`.trim(),
            );
        }
        return;
    }
    if (clerks.length > 1) {
        const cash = clerks.reduce((sum, c) => sum + c.cash_sales, 0);
        const card = clerks.reduce((sum, c) => sum + c.eftpos_sales, 0);
        await send(
            'SALES_SUBMITTED',
            `🧾 Sales ${verbFor} — $${(cash + card).toFixed(2)}`,
            `${args.employeeName} ${verbFor} sales for ${args.tradingDate} (${clerks.map((c) => c.operator_label).join(', ')}): cash $${cash.toFixed(2)}, EFTPOS $${card.toFixed(2)}. Safe drops match.`,
        );
        return;
    }

    const who = args.operatorLabel ? `${args.employeeName} (${args.operatorLabel})` : args.employeeName;
    const total = (args.cashSales + args.eftposSales).toFixed(2);
    const verb = args.resubmitted ? 'updated' : 'submitted';
    const flagged = args.variance.flagged;

    const result = await createNotification({
        business_id: args.businessId,
        user_ids: recipients,
        actor_id: args.actorUserId,
        type: flagged ? 'SALES_VARIANCE' : 'SALES_SUBMITTED',
        title: flagged
            ? `⚠️ Sales mismatch — $${Math.abs(args.variance.drawer_variance).toFixed(2)}`
            : `🧾 Sales ${verb} — $${total}`,
        message: flagged
            ? `${who} ${verb} sales for ${args.tradingDate}. ${args.variance.reasons.join(' ')}`
            : `${who} ${verb} sales for ${args.tradingDate}: cash $${args.cashSales.toFixed(2)}, EFTPOS $${args.eftposSales.toFixed(2)}. Safe drop matches. Tap to approve or reject.`,
        entity_id: args.shiftId,
        entity_type: 'shift',
        link_url: `/owner/sales?review=${args.shiftId}`,
        supabaseClient: admin,
    });
    if (result && 'success' in result && result.success === false) {
        console.error('[sales-entry] Owner notification failed:', 'error' in result ? result.error : result);
    }
}

/* ── Reminder (shift-reminders cron) ─────────────────────────────────────── */

type Notify = typeof createNotification;

/**
 * One push, the owner's chosen minutes before the shift ends (default 30;
 * Settings → Sales Entry, can be switched off), to anyone on a
 * live shift whose Sales Entry task is still not submitted. The hourly task
 * reminders (lib/task-reminders.ts) keep covering it as an unfinished task;
 * this is the pointed "do your sales now" one.
 */
export async function sendSalesEntryReminders(
    client: Client,
    notify: Notify,
    now: Date = new Date(),
): Promise<{ sent: number }> {
    const db = client as Db;
    let sent = 0;
    const nowMs = now.getTime();

    // Degrades to the defaults (on, 30 minutes) before migration 051.
    let { data: businesses, error } = await db
        .from('Business')
        .select('business_id, timezone, sales_reminder_enabled, sales_reminder_lead_minutes');
    if (error && /sales_reminder/.test(error.message || '')) {
        ({ data: businesses, error } = await db.from('Business').select('business_id, timezone'));
    }
    if (error) throw new Error(error.message);

    for (const business of businesses ?? []) {
        const settings = normaliseSalesReminderSettings(business);
        if (!settings.sales_reminder_enabled) continue;
        const leadMinutes = settings.sales_reminder_lead_minutes;
        const tz = business.timezone || 'Australia/Sydney';
        const nowLocal = businessNow(tz, now);

        const { data: items } = await db
            .from('ShiftChecklistItem')
            .select('shift_id')
            .eq('business_id', business.business_id)
            .eq('item_type', SALES_ENTRY_ITEM_TYPE)
            .neq('status', 'done');
        const shiftIds = [...new Set(((items ?? []) as Array<{ shift_id: string }>).map((i) => i.shift_id))];
        if (shiftIds.length === 0) continue;

        // Shifts under way, and those ended in the last hour (still clocked in).
        const { data: shifts } = await db
            .from('Shift')
            .select('shift_id, business_id, employee_id, start_time, end_time, Employee:employee_id(user_id)')
            .in('shift_id', shiftIds)
            .eq('shift_status', 'published')
            .lte('start_time', nowLocal)
            .gt('end_time', businessNow(tz, new Date(nowMs - SALES_REMINDER_AFTER_END_MS)));

        for (const shift of shifts ?? []) {
            const userId = shift.Employee?.user_id;
            if (!userId) continue;

            const endLocal = normalizeLocalTimestamp(shift.end_time);
            const endMs = Date.parse(createBusinessTimestamp(endLocal.slice(0, 10), endLocal.slice(11, 16), tz));
            if (endMs - nowMs > leadMinutes * 60_000) continue;

            // Repeats every 10 minutes from the owner's lead time (default 30)
            // until the sales are in, the person clocks out, or an hour after
            // the end (then the "still clocked in" reminders take over).
            const { data: last } = await db
                .from('notifications')
                .select('created_at')
                .eq('type', 'SALES_ENTRY_REMINDER')
                .eq('entity_id', shift.shift_id)
                .eq('user_id', userId)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();
            // 9 minutes, not 10: the cron ticks every 5, so "10 minutes later" can land a little early.
            if (last && nowMs - Date.parse(last.created_at) < SALES_REMINDER_REPEAT_MS - 60_000) continue;

            // Every clerk entered (waiting for the owner is fine): nothing to remind about.
            {
                const { data: own } = await db.from('ShiftChecklistItem').select('checklist_item_id').eq('shift_id', shift.shift_id).eq('item_type', SALES_ENTRY_ITEM_TYPE).limit(1).maybeSingle();
                if (own?.checklist_item_id) {
                    const progress = salesTaskProgress(await shiftClerkRows(db, shift.shift_id, own.checklist_item_id), await getDefaultClerks(db, business.business_id));
                    if (progress.canClockOut) continue;
                }
            }

            // Someone who never clocked in, or already clocked out, is not nagged.
            const startLocal = normalizeLocalTimestamp(shift.start_time);
            const startMs = Date.parse(createBusinessTimestamp(startLocal.slice(0, 10), startLocal.slice(11, 16), tz));
            if (shift.employee_id && !(await isStillClockedIn(db, shift.employee_id, startMs))) continue;

            const minutesLeft = Math.round((endMs - nowMs) / 60_000);
            await notify({
                business_id: shift.business_id,
                user_ids: [userId],
                type: 'SALES_ENTRY_REMINDER',
                title: minutesLeft > 0 ? '🧾 Enter your sales' : '🧾 Sales not entered yet',
                message: minutesLeft > 0
                    ? `Your shift ends in about ${describeLead(Math.max(5, Math.round(minutesLeft / 5) * 5))}. Upload the end-of-shift docket and safe-drop slip — you cannot clock out until it is submitted.`
                    : `Your shift ended at ${endLocal.slice(11, 16)}. Upload the end-of-shift docket and safe-drop slip in My Shifts, then clock out.`,
                entity_id: shift.shift_id,
                entity_type: 'shift',
                link_url: `/employee/shifts?shiftId=${shift.shift_id}`,
                supabaseClient: client,
            });
            sent++;
        }
    }

    return { sent };
}
