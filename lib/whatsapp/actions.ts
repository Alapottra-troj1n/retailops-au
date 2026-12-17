import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/lib/auth';
import type { AccessNeed } from '@/lib/permissions/modules';
import type { ActionResult } from '@/lib/action-result';
import { formatLeaveRange, formatLeaveDay, maxLeaveHours } from '@/lib/leave-dates';
import { describeConflictDates, LeaveConflictCheckError, ROSTER_CHECK_FAILED_MESSAGE } from '@/lib/leave-logic';
import { normalizeLocalTimestamp } from '@/lib/business-time';
import { createBusinessTimestamp, getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';
import { createLeaveRequest, decideLeave, deleteLeave, previewLeaveRelease } from '@/lib/leave-actions';
import { actOnSwap } from '@/lib/swap-actions';
import { decideAttendanceEditRequest, deleteAttendanceLog, updateAttendanceLog } from '@/lib/attendance-actions';
import { removeShiftTask, updateShiftTask } from '@/lib/shift-task-actions';
import { deleteDailyOrderTask, updateDailyOrderTask } from '@/lib/daily-order-actions';
import { createShift, deleteShift, publishShifts, updateShift } from '@/lib/shift-actions';
import { copyShiftsRange, daysBetween } from '@/lib/roster-copy-actions';
import { decideSalesEntry, ownerDiscardSentBack, ownerFixAndApprove } from '@/lib/sales-approval-server';
import { SALES_REJECTION_REASON_MAX } from '@/lib/sales-approval';
import { createShiftSale } from '@/lib/sales-shift-create';
import { LATE_REASON_MAX, loadShopTask } from '@/lib/shop-task-server';
import { canTickNow, describeDueTime, describeLateness, needsLateReason } from '@/lib/scheduled-tasks';
import { actionFail, actionOk } from '@/lib/action-result';
import { addDaysToDate } from '@/lib/business-time';
import { buildShiftTimes, businessNow, hasShiftEnded, hasShiftStarted, localDateOf, moveShiftToDate } from '@/lib/business-time';
import type { AssistantArea, AssistantModules } from './access';

/**
 * Changes the owner can make from WhatsApp — always in two steps.
 *
 *   propose  READS ONLY. Checks the id belongs to the business and the thing
 *            is still in a state the change applies to, and writes the exact
 *            sentence the owner will be asked to confirm. Returns the
 *            arguments execute will use — nothing the model says later can
 *            change them.
 *   execute  Runs after the owner replies YES (lib/whatsapp/handle-message),
 *            through the SAME rule functions the app's routes call
 *            (lib/leave-actions, lib/swap-actions, ...), so every refusal,
 *            notification and audit row is the app's own.
 *
 * Each action belongs to one area and needs 'write' (add/change) or 'delete';
 * the owner's level for that module decides whether it is offered at all,
 * and is checked again at YES time in case it changed in between.
 */

export interface ActionContext {
    admin: SupabaseClient;
    actor: AuthUser;
    timezone: string;
    today: string;
    modules: AssistantModules;
}

export type Proposal =
    | { ok: true; summary: string; args: Record<string, unknown> }
    | { ok: false; error: string };

export interface ActionDef {
    name: string;
    description: string;
    area: AssistantArea;
    need: Exclude<AccessNeed, 'read'>;
    parameters: Record<string, unknown>;
    propose: (ctx: ActionContext, args: Record<string, any>) => Promise<Proposal>;
    execute: (ctx: ActionContext, args: Record<string, any>) => Promise<ActionResult>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idParam = (what: string) => ({ type: 'string', description: `The ${what} id, exactly as a lookup tool returned it.` });

function validId(raw: unknown): string | null {
    return typeof raw === 'string' && UUID_RE.test(raw.trim()) ? raw.trim() : null;
}

async function employeeName(ctx: ActionContext, employeeId: string | null | undefined): Promise<string> {
    if (!employeeId) return 'someone';
    const { data } = await ctx.admin
        .from('Employee')
        .select('first_name, last_name')
        .eq('business_id', ctx.actor.business_id)
        .eq('employee_id', employeeId)
        .maybeSingle();
    return `${data?.first_name ?? ''} ${data?.last_name ?? ''}`.trim() || 'someone';
}

/** "Sat 14 Nov, 9:00am–5:00pm" for a business-local shift. */
export function describeShiftTime(start: string | null | undefined, end: string | null | undefined): string {
    const s = normalizeLocalTimestamp(start);
    const e = normalizeLocalTimestamp(end);
    if (!s) return 'a shift';
    const clock = (ts: string) => {
        const [h, m] = ts.slice(11, 16).split(':').map(Number);
        const suffix = h >= 12 ? 'pm' : 'am';
        return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')}${suffix}`;
    };
    return `${formatLeaveDay(s.slice(0, 10))}, ${clock(s)}${e ? `–${clock(e)}` : ''}`;
}

const truncate = (text: string, max = 200) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// ── Approvals ───────────────────────────────────────────────────────────────

const decideLeaveRequest: ActionDef = {
    name: 'decide_leave_request',
    area: 'team_approvals',
    need: 'write',
    description: 'Approve or decline a PENDING leave request. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: {
            request_id: idParam('leave request'),
            decision: { type: 'string', enum: ['approve', 'decline'] },
            reason: { type: 'string', description: 'Why, when declining. Shown to the employee.' },
        },
        required: ['request_id', 'decision'],
    },
    async propose(ctx, args) {
        const id = validId(args.request_id);
        if (!id) return { ok: false, error: 'I need the leave request id from the approvals list.' };
        if (args.decision !== 'approve' && args.decision !== 'decline') return { ok: false, error: 'Say whether to approve or decline.' };

        const { data: req } = await ctx.admin
            .from('LeaveRequest')
            .select('request_id, employee_id, start_date, end_date, total_hours, status, LeaveType(name)')
            .eq('business_id', ctx.actor.business_id)
            .eq('request_id', id)
            .maybeSingle();
        if (!req) return { ok: false, error: 'That leave request was not found.' };
        if (req.status !== 'pending') return { ok: false, error: `That leave request is already ${req.status}.` };

        const name = await employeeName(ctx, req.employee_id);
        const type = (req as any).LeaveType?.name ?? 'leave';
        const what = `${name}'s ${type}, ${formatLeaveRange(req.start_date, req.end_date)} (${Number(req.total_hours) || 0} h)`;

        if (args.decision === 'decline') {
            const reason = typeof args.reason === 'string' && args.reason.trim() ? truncate(args.reason.trim()) : null;
            return {
                ok: true,
                summary: `Decline ${what}?${reason ? ` Reason sent to them: "${reason}".` : ''}`,
                args: { request_id: id, decision: 'decline', reason },
            };
        }

        // Approving can take shifts off the roster; say so before YES, as the app's dialog does.
        let releases: string[] = [];
        let impact = '';
        try {
            const shifts = await previewLeaveRelease(ctx.admin, ctx.actor.business_id, req);
            releases = shifts.map((s) => s.shift_id).sort();
            if (shifts.length) {
                impact = ` This takes ${shifts.length} rostered shift${shifts.length === 1 ? '' : 's'} on ${describeConflictDates(shifts)} off their roster, leaving ${shifts.length === 1 ? 'it' : 'them'} unassigned.`;
            }
        } catch (err) {
            if (err instanceof LeaveConflictCheckError) return { ok: false, error: ROSTER_CHECK_FAILED_MESSAGE };
            throw err;
        }
        return { ok: true, summary: `Approve ${what}?${impact}`, args: { request_id: id, decision: 'approve', releases } };
    },
    async execute(ctx, args) {
        if (args.decision === 'approve') {
            // The owner agreed to releasing exactly these shifts. If the roster
            // changed since, ask again rather than release a different set.
            const { data: req } = await ctx.admin
                .from('LeaveRequest')
                .select('employee_id, start_date, end_date')
                .eq('business_id', ctx.actor.business_id)
                .eq('request_id', args.request_id)
                .maybeSingle();
            if (req) {
                const now = (await previewLeaveRelease(ctx.admin, ctx.actor.business_id, req)).map((s) => s.shift_id).sort();
                const agreed: string[] = Array.isArray(args.releases) ? args.releases : [];
                if (now.join(',') !== agreed.join(',')) {
                    return { ok: false, status: 409, error: 'The roster changed since you asked, so the shifts this would affect are different. Ask me again to see the new impact.' };
                }
            }
            return decideLeave(ctx.admin, ctx.actor, args.request_id, { status: 'approved', acknowledge_shift_conflicts: true });
        }
        return decideLeave(ctx.admin, ctx.actor, args.request_id, { status: 'rejected', rejection_reason: args.reason ?? null });
    },
};

const decideShiftSwap: ActionDef = {
    name: 'decide_shift_swap',
    area: 'team_approvals',
    need: 'write',
    description: 'Approve or reject a shift swap or transfer that is waiting for manager approval. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: {
            request_id: idParam('swap request'),
            decision: { type: 'string', enum: ['approve', 'reject'] },
            note: { type: 'string', description: 'Optional note, e.g. why it was rejected. Shown to both people.' },
        },
        required: ['request_id', 'decision'],
    },
    async propose(ctx, args) {
        const id = validId(args.request_id);
        if (!id) return { ok: false, error: 'I need the swap request id from the approvals list.' };
        if (args.decision !== 'approve' && args.decision !== 'reject') return { ok: false, error: 'Say whether to approve or reject.' };

        const { data: swap } = await ctx.admin
            .from('ShiftSwapRequest')
            .select('request_id, status, requester_id, target_employee_id, target_shift_id, Shift:shift_id(start_time, end_time)')
            .eq('business_id', ctx.actor.business_id)
            .eq('request_id', id)
            .maybeSingle();
        if (!swap) return { ok: false, error: 'That swap request was not found.' };
        if (swap.status !== 'pending_approval') return { ok: false, error: 'That swap is not waiting for approval any more.' };

        const [from, to] = await Promise.all([employeeName(ctx, swap.requester_id), employeeName(ctx, swap.target_employee_id)]);
        const shift = (swap as any).Shift;
        const kind = swap.target_shift_id ? 'swap' : 'transfer';
        const note = typeof args.note === 'string' && args.note.trim() ? truncate(args.note.trim()) : null;
        const verb = args.decision === 'approve' ? 'Approve' : 'Reject';
        const effect = args.decision === 'approve'
            ? ` ${to} takes ${from}'s ${describeShiftTime(shift?.start_time, shift?.end_time)} shift${swap.target_shift_id ? ` and ${from} takes ${to}'s shift in exchange` : ''}.`
            : '';
        return {
            ok: true,
            summary: `${verb} the shift ${kind} from ${from} to ${to}?${effect}${note ? ` Note: "${note}".` : ''}`,
            args: { request_id: id, decision: args.decision, note },
        };
    },
    async execute(ctx, args) {
        return actOnSwap(
            ctx.actor,
            args.request_id,
            { action: args.decision === 'approve' ? 'approve' : 'reject', manager_note: args.note ?? null },
            { leaveDb: ctx.admin }
        );
    },
};

const decideAttendanceCorrection: ActionDef = {
    name: 'decide_attendance_correction',
    area: 'team_approvals',
    need: 'write',
    description: "Approve or reject a staff member's request to correct their clock-in or clock-out time. Approving changes their attendance record. Proposes the change; the owner must reply YES before anything happens.",
    parameters: {
        type: 'object',
        properties: {
            request_id: idParam('attendance correction request'),
            decision: { type: 'string', enum: ['approve', 'reject'] },
            note: { type: 'string', description: 'Optional note to the employee.' },
        },
        required: ['request_id', 'decision'],
    },
    async propose(ctx, args) {
        const id = validId(args.request_id);
        if (!id) return { ok: false, error: 'I need the correction request id from the approvals list.' };
        if (args.decision !== 'approve' && args.decision !== 'reject') return { ok: false, error: 'Say whether to approve or reject.' };

        const { data: req } = await ctx.admin
            .from('AttendanceEditRequest')
            .select('request_id, status, employee_id, requested_actual_start, requested_actual_end, reason')
            .eq('business_id', ctx.actor.business_id)
            .eq('request_id', id)
            .maybeSingle();
        if (!req) return { ok: false, error: 'That correction request was not found.' };
        if (req.status !== 'pending') return { ok: false, error: `That correction request is already ${req.status}.` };

        const name = await employeeName(ctx, req.employee_id);
        const parts: string[] = [];
        if (req.requested_actual_start) parts.push(`clock-in to ${getTimeInTimezone(req.requested_actual_start, ctx.timezone)}`);
        if (req.requested_actual_end) parts.push(`clock-out to ${getTimeInTimezone(req.requested_actual_end, ctx.timezone)}`);
        const day = req.requested_actual_start || req.requested_actual_end;
        const when = day ? ` on ${formatLeaveDay(String(day).slice(0, 10))}` : '';
        const note = typeof args.note === 'string' && args.note.trim() ? truncate(args.note.trim()) : null;
        const verb = args.decision === 'approve' ? 'Approve' : 'Reject';
        return {
            ok: true,
            summary: `${verb} ${name}'s correction${when}: ${parts.join(' and ') || 'times'}?${req.reason ? ` Their reason: "${truncate(req.reason, 120)}".` : ''}${note ? ` Note: "${note}".` : ''}`,
            args: { request_id: id, decision: args.decision, note },
        };
    },
    async execute(ctx, args) {
        return decideAttendanceEditRequest(ctx.admin, ctx.actor, args.request_id, {
            status: args.decision === 'approve' ? 'approved' : 'rejected',
            manager_note: args.note ?? null,
        });
    },
};

// ── Tasks & compliance ──────────────────────────────────────────────────────

const TASK_STATUS_WORDS: Record<string, string> = { done: 'done', not_done: 'not done', not_applicable: 'not applicable (N/A)' };

/** The task with the shift it sits on, for wording a confirmation. */
async function loadTask(ctx: ActionContext, rawId: unknown) {
    const id = validId(rawId);
    if (!id) return { error: 'I need the task id from the task list.' } as const;
    const { data: item } = await ctx.admin
        .from('ShiftChecklistItem')
        .select('*, Shift:shift_id(employee_id, start_time, end_time)')
        .eq('business_id', ctx.actor.business_id)
        .eq('checklist_item_id', id)
        .maybeSingle();
    if (!item) return { error: 'That task was not found.' } as const;
    const shift = (item as any).Shift;
    const who = shift?.employee_id ? `${await employeeName(ctx, shift.employee_id)}'s` : 'the unassigned';
    return { item, where: `${who} ${describeShiftTime(shift?.start_time, shift?.end_time)} shift` } as const;
}

const setTaskStatus: ActionDef = {
    name: 'set_task_status',
    area: 'team_tasks',
    need: 'write',
    description: 'Mark a task on a shift as done, not done (with a reason) or not applicable. Compliance logs must be filled in on the app and Sales Entry tasks cannot be ticked. A shared check (shared: true in get_task_progress, e.g. a fridge check due at 12:00) is answered once for the whole shop; ticking it more than an hour after it was due needs a late_reason. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: {
            checklist_item_id: idParam('task (checklist item)'),
            status: { type: 'string', enum: ['done', 'not_done', 'not_applicable'] },
            reason: { type: 'string', description: 'Why it was not done or does not apply.' },
            late_reason: { type: 'string', description: 'For a shared timed check answered more than an hour after it was due: why it is late. Ask the owner.' },
        },
        required: ['checklist_item_id', 'status'],
    },
    async propose(ctx, args) {
        const found = await loadTask(ctx, args.checklist_item_id);
        if ('error' in found) return { ok: false, error: found.error as string };
        const { item, where } = found;
        const status = String(args.status);
        if (!TASK_STATUS_WORDS[status]) return { ok: false, error: 'Say done, not done or not applicable.' };
        // The same refusals the app gives, up front, so the owner is not asked to confirm something that cannot happen.
        if (item.item_type === 'sales_entry') return { ok: false, error: 'This is a Sales Entry task. It is completed by submitting the docket figures in the app and cannot be ticked.' };
        if (item.item_type === 'compliance_log' && status === 'done' && !item.compliance_submission_id) {
            return { ok: false, error: 'This is a compliance log. It is completed by filling in the log in the app, not by ticking it.' };
        }
        const reason = typeof args.reason === 'string' && args.reason.trim() ? truncate(args.reason.trim()) : null;
        if (status === 'not_done' && item.is_required && !reason) {
            return { ok: false, error: 'Marking a required task not done needs a reason. Ask the owner for one.' };
        }
        // A shared check (migration 069): the same rules as the app, up front.
        let lateReason: string | null = null;
        let sharedNote = '';
        const sharedId = (item as { shop_task_id?: string | null }).shop_task_id;
        if (sharedId) {
            const shop = await loadShopTask(ctx.actor.business_id, sharedId, ctx.admin);
            if (shop) {
                const now = businessNow(ctx.timezone);
                if (!canTickNow(shop, now)) return { ok: false, error: `This check opens at ${describeDueTime(String(shop.opens_local).slice(11, 16))}, 30 minutes before it is due.` };
                if (shop.status === status) return { ok: false, error: `This check is already ${TASK_STATUS_WORDS[status]} for the shop.` };
                lateReason = typeof args.late_reason === 'string' && args.late_reason.trim() ? truncate(args.late_reason.trim(), LATE_REASON_MAX) : null;
                if (needsLateReason(shop, now) && !lateReason) {
                    return { ok: false, error: `This check was due at ${describeDueTime(String(shop.due_local).slice(11, 16))} and is ${describeLateness(shop.due_local, now)}. Ask the owner for a short reason and pass it as late_reason.` };
                }
                sharedNote = ' This is a shared check: it is answered for everyone on shift.';
            }
        }
        return {
            ok: true,
            summary: `Mark "${truncate(item.task_text, 80)}" on ${where} as ${TASK_STATUS_WORDS[status]}?${reason ? ` Reason: "${reason}".` : ''}${lateReason ? ` Late reason: "${lateReason}".` : ''}${sharedNote}`,
            args: { shift_id: item.shift_id, checklist_item_id: item.checklist_item_id, status, reason, late_reason: lateReason },
        };
    },
    async execute(ctx, args) {
        return updateShiftTask(ctx.admin, ctx.actor, args.shift_id, args.checklist_item_id, {
            status: args.status,
            ...(args.reason ? { reason: args.reason } : {}),
            ...(args.late_reason ? { late_reason: args.late_reason } : {}),
        });
    },
};

const removeTask: ActionDef = {
    name: 'remove_shift_task',
    area: 'team_tasks',
    need: 'delete',
    description: 'Remove a task from a shift. Not possible once a published shift has ended. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: { checklist_item_id: idParam('task (checklist item)') },
        required: ['checklist_item_id'],
    },
    async propose(ctx, args) {
        const found = await loadTask(ctx, args.checklist_item_id);
        if ('error' in found) return { ok: false, error: found.error as string };
        return {
            ok: true,
            summary: `Remove the task "${truncate(found.item.task_text, 80)}" from ${found.where}?`,
            args: { shift_id: found.item.shift_id, checklist_item_id: found.item.checklist_item_id },
        };
    },
    async execute(ctx, args) {
        return removeShiftTask(ctx.admin, ctx.actor, args.shift_id, args.checklist_item_id);
    },
};

// ── Orders ──────────────────────────────────────────────────────────────────

const ORDER_STATUS_WORDS: Record<string, string> = {
    ordered: 'ordered',
    not_required: 'not required',
    issue: 'an issue',
    pending: 'still to order',
};

async function loadOrderLine(ctx: ActionContext, rawId: unknown) {
    const id = validId(rawId);
    if (!id) return { error: 'I need the order line id from the order list.' } as const;
    const { data: line } = await ctx.admin
        .from('DailyOrderTask')
        .select('order_task_id, order_date, order_status, final_qty, suggested_qty, comment_reason, item:OrderGuideItem(product_name, unit), category:OrderCategory(category_name)')
        .eq('business_id', ctx.actor.business_id)
        .eq('order_task_id', id)
        .maybeSingle();
    if (!line) return { error: 'That order line was not found.' } as const;
    const l = line as any;
    const what = `${l.item?.product_name ?? 'that item'} (${l.category?.category_name ?? 'order'}, ${formatLeaveDay(String(l.order_date).slice(0, 10))})`;
    return { line: l, what } as const;
}

const updateOrderLine: ActionDef = {
    name: 'update_order_line',
    area: 'team_orders',
    need: 'write',
    description: 'Change one line of a stock order: mark it ordered, not required, an issue (needs a reason) or back to pending, and/or set the quantity to order. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: {
            order_task_id: idParam('order line'),
            order_status: { type: 'string', enum: ['ordered', 'not_required', 'issue', 'pending'] },
            final_qty: { type: 'number', description: 'Quantity to order.' },
            comment_reason: { type: 'string', description: 'Required when marking an issue.' },
        },
        required: ['order_task_id'],
    },
    async propose(ctx, args) {
        const found = await loadOrderLine(ctx, args.order_task_id);
        if ('error' in found) return { ok: false, error: found.error as string };
        const status = args.order_status === undefined ? undefined : String(args.order_status);
        if (status !== undefined && !ORDER_STATUS_WORDS[status]) return { ok: false, error: 'Say ordered, not required, issue or pending.' };
        const qty = args.final_qty === undefined || args.final_qty === null ? undefined : Number(args.final_qty);
        if (qty !== undefined && (!Number.isFinite(qty) || qty < 0)) return { ok: false, error: 'The quantity must be zero or more.' };
        if (status === undefined && qty === undefined) return { ok: false, error: 'Say what to change: the status, the quantity, or both.' };
        const reason = typeof args.comment_reason === 'string' && args.comment_reason.trim() ? truncate(args.comment_reason.trim()) : null;
        if (status === 'issue' && !reason && !found.line.comment_reason) return { ok: false, error: 'Marking an issue needs a reason. Ask the owner what the issue is.' };

        const changes: string[] = [];
        if (qty !== undefined) changes.push(`set the quantity to ${qty}${found.line.item?.unit ? ` ${found.line.item.unit}` : ''}`);
        if (status !== undefined) changes.push(`mark it ${ORDER_STATUS_WORDS[status]}${status === 'issue' && reason ? ` ("${reason}")` : ''}`);
        return {
            ok: true,
            summary: `For ${found.what}: ${changes.join(' and ')}?`,
            args: {
                order_task_id: found.line.order_task_id,
                order_date: String(found.line.order_date).slice(0, 10),
                ...(status !== undefined ? { order_status: status } : {}),
                ...(qty !== undefined ? { final_qty: qty } : {}),
                ...(reason ? { comment_reason: reason } : {}),
            },
        };
    },
    async execute(ctx, args) {
        const { order_task_id, ...body } = args;
        return updateDailyOrderTask(ctx.admin, ctx.actor, order_task_id, body);
    },
};

const removeOrderLine: ActionDef = {
    name: 'remove_order_line',
    area: 'team_orders',
    need: 'delete',
    description: "Remove one line from a day's stock order. Proposes the change; the owner must reply YES before anything happens.",
    parameters: {
        type: 'object',
        properties: { order_task_id: idParam('order line') },
        required: ['order_task_id'],
    },
    async propose(ctx, args) {
        const found = await loadOrderLine(ctx, args.order_task_id);
        if ('error' in found) return { ok: false, error: found.error as string };
        return { ok: true, summary: `Remove ${found.what} from the order?`, args: { order_task_id: found.line.order_task_id } };
    },
    async execute(ctx, args) {
        return deleteDailyOrderTask(ctx.admin, ctx.actor, args.order_task_id);
    },
};

// ── Roster ──────────────────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** "9:00", "09:00", "21:30" → "HH:mm"; null when not a time. */
export function hhmmArg(raw: unknown): string | null {
    const m = typeof raw === 'string' ? raw.trim().match(TIME_RE) : null;
    return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
}

/** The shift type the roster would show for a start time. */
export function shiftTypeFor(startHHmm: string): 'morning' | 'day' | 'afternoon' | 'evening' | 'night' {
    const h = Number(startHHmm.slice(0, 2));
    if (h >= 5 && h < 11) return 'morning';
    if (h >= 11 && h < 14) return 'day';
    if (h >= 14 && h < 17) return 'afternoon';
    if (h >= 17 && h < 21) return 'evening';
    return 'night';
}

const SHIFT_TYPES = ['morning', 'day', 'afternoon', 'evening', 'night'];

/** The roster helpers answer an overlap with ok + status 'conflict'; over WhatsApp that is a refusal. */
function refuseConflict(result: ActionResult): ActionResult {
    const data = result.ok ? (result.data as any) : null;
    if (data && data.status === 'conflict') {
        const c = data.conflict;
        return {
            ok: false,
            status: 409,
            error: `That overlaps another shift they already have (${describeShiftTime(c?.start_time, c?.end_time)}). Nothing was changed`,
        };
    }
    return result;
}

async function activeEmployee(ctx: ActionContext, rawId: unknown) {
    if (typeof rawId !== 'string' || !rawId.trim()) return null;
    const { data } = await ctx.admin
        .from('Employee')
        .select('employee_id, first_name, last_name, status')
        .eq('business_id', ctx.actor.business_id)
        .eq('employee_id', rawId.trim())
        .maybeSingle();
    if (!data || data.status !== 'active') return null;
    return { id: data.employee_id as string, name: `${data.first_name ?? ''} ${data.last_name ?? ''}`.trim() || 'them' };
}

const addShift: ActionDef = {
    name: 'add_shift',
    area: 'team_roster',
    need: 'write',
    description: 'Add a shift to the roster, assigned to someone (use find_staff for their employee id) or left open. Times are business-local "HH:mm"; an end at or before the start runs past midnight. Saved as a draft unless publish is true, which also tells the person. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: {
            date: { type: 'string', description: 'YYYY-MM-DD' },
            start: { type: 'string', description: 'HH:mm, 24-hour' },
            end: { type: 'string', description: 'HH:mm, 24-hour' },
            employee_id: { type: 'string', description: 'From find_staff. Omit for an unassigned shift.' },
            shift_type: { type: 'string', enum: SHIFT_TYPES, description: 'Defaults from the start time.' },
            publish: { type: 'boolean', description: 'Publish now and notify the person. Default false (draft).' },
        },
        required: ['date', 'start', 'end'],
    },
    async propose(ctx, args) {
        if (typeof args.date !== 'string' || !DATE_RE.test(args.date)) return { ok: false, error: 'I need the date as YYYY-MM-DD.' };
        const start = hhmmArg(args.start);
        const end = hhmmArg(args.end);
        if (!start || !end) return { ok: false, error: 'I need start and end times like 09:00 and 17:30.' };
        let employee: { id: string; name: string } | null = null;
        if (args.employee_id) {
            employee = await activeEmployee(ctx, args.employee_id);
            if (!employee) return { ok: false, error: 'That person was not found among active staff. Use find_staff for their id.' };
        }
        const times = buildShiftTimes(args.date, start, end);
        if (times.start_time < businessNow(ctx.timezone)) {
            return { ok: false, error: 'That time has already passed. A shift that already happened is added as a correction in the app.' };
        }
        const shiftType = SHIFT_TYPES.includes(args.shift_type) ? args.shift_type : shiftTypeFor(start);
        const publish = args.publish === true && !!employee;
        const status = publish ? `published, so ${employee!.name} is notified` : 'as a draft (staff see it once it is published)';
        return {
            ok: true,
            summary: `Add a ${shiftType} shift on ${describeShiftTime(times.start_time, times.end_time)} for ${employee ? employee.name : 'nobody yet (open shift)'}, ${status}?`,
            args: { shift_date: args.date, ...times, shift_type: shiftType, employee_id: employee?.id ?? null, notify: publish },
        };
    },
    async execute(ctx, args) {
        return refuseConflict(await createShift(ctx.admin, ctx.actor, args));
    },
};

async function loadShift(ctx: ActionContext, rawId: unknown) {
    const id = validId(rawId);
    if (!id) return { error: 'I need the shift id from the roster.' } as const;
    const { data: shift } = await ctx.admin
        .from('Shift')
        .select('shift_id, employee_id, shift_date, start_time, end_time, shift_type, shift_status')
        .eq('business_id', ctx.actor.business_id)
        .eq('shift_id', id)
        .maybeSingle();
    if (!shift) return { error: 'That shift was not found.' } as const;
    const who = shift.employee_id ? await employeeName(ctx, shift.employee_id) : 'nobody (open shift)';
    return { shift, who } as const;
}

const changeShift: ActionDef = {
    name: 'change_shift',
    area: 'team_roster',
    need: 'write',
    description: 'Change a shift: move it to another date, change its times, or give it to someone else (employee_id from find_staff) or nobody (unassign: true). For a published shift the people affected are told unless tell_staff is false. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: {
            shift_id: idParam('shift'),
            date: { type: 'string', description: 'New date, YYYY-MM-DD.' },
            start: { type: 'string', description: 'New start, HH:mm.' },
            end: { type: 'string', description: 'New end, HH:mm.' },
            employee_id: { type: 'string', description: 'Give the shift to this person (from find_staff).' },
            unassign: { type: 'boolean', description: 'Take the shift off whoever has it.' },
            tell_staff: { type: 'boolean', description: 'Published shifts only. Default true.' },
        },
        required: ['shift_id'],
    },
    async propose(ctx, args) {
        const found = await loadShift(ctx, args.shift_id);
        if ('error' in found) return { ok: false, error: found.error as string };
        const { shift, who } = found;
        const nowLocal = businessNow(ctx.timezone);
        if (shift.shift_status !== 'draft' && hasShiftEnded(shift, nowLocal)) {
            return { ok: false, error: 'That shift has already finished. Changing a past shift is a correction, done in the app.' };
        }

        const body: Record<string, unknown> = {};
        const changes: string[] = [];
        const curStart = normalizeLocalTimestamp(shift.start_time);
        const curEnd = normalizeLocalTimestamp(shift.end_time);

        if (args.date !== undefined || args.start !== undefined || args.end !== undefined) {
            if (args.date !== undefined && (typeof args.date !== 'string' || !DATE_RE.test(args.date))) {
                return { ok: false, error: 'I need the new date as YYYY-MM-DD.' };
            }
            const date = (args.date as string | undefined) ?? localDateOf(shift.shift_date);
            const start = args.start !== undefined ? hhmmArg(args.start) : curStart.slice(11, 16);
            const end = args.end !== undefined ? hhmmArg(args.end) : curEnd.slice(11, 16);
            if (!start || !end) return { ok: false, error: 'I need times like 09:00 and 17:30.' };
            const times = args.start === undefined && args.end === undefined
                ? moveShiftToDate({ start_time: curStart, end_time: curEnd }, date)
                : { shift_date: date, ...buildShiftTimes(date, start, end) };
            if (times.start_time !== curStart && times.start_time < nowLocal) {
                return { ok: false, error: 'A shift cannot be moved to start in the past.' };
            }
            body.shift_date = times.shift_date;
            body.start_time = times.start_time;
            body.end_time = times.end_time;
            changes.push(`move it to ${describeShiftTime(times.start_time, times.end_time)}`);
        }

        if (args.unassign === true) {
            if (!shift.employee_id) return { ok: false, error: 'That shift has nobody on it already.' };
            body.employee_id = null;
            changes.push('take it off them (open shift)');
        } else if (args.employee_id) {
            const employee = await activeEmployee(ctx, args.employee_id);
            if (!employee) return { ok: false, error: 'That person was not found among active staff. Use find_staff for their id.' };
            if (employee.id !== shift.employee_id) {
                body.employee_id = employee.id;
                changes.push(`give it to ${employee.name}`);
            }
        }

        if (changes.length === 0) return { ok: false, error: 'Say what to change: the date, the times, or who works it.' };

        const published = shift.shift_status === 'published';
        const tell = args.tell_staff !== false;
        // Plain save on a published shift is notify:false; no flag tells them,
        // exactly like the roster screen. A draft keeps no flag: notify:true would publish it.
        if (published && !tell) body.notify = false;
        const telling = published ? (tell ? ' Staff affected are told.' : ' Saved quietly, nobody is told.') : ' It stays a draft.';

        return {
            ok: true,
            summary: `For ${who}'s ${describeShiftTime(curStart, curEnd)} shift: ${changes.join(', ')}?${telling}`,
            args: { shift_id: shift.shift_id, body },
        };
    },
    async execute(ctx, args) {
        return refuseConflict(await updateShift(ctx.admin, ctx.actor, args.shift_id, args.body ?? {}));
    },
};

const publishShiftsAction: ActionDef = {
    name: 'publish_shifts',
    area: 'team_roster',
    need: 'write',
    description: 'Publish draft shifts (ids from get_roster), which tells each person about their shift. Shifts for someone on leave or inactive are refused. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: { shift_ids: { type: 'array', items: { type: 'string' }, description: 'Draft shift ids from get_roster.' } },
        required: ['shift_ids'],
    },
    async propose(ctx, args) {
        const ids = Array.isArray(args.shift_ids) ? args.shift_ids.map(validId).filter((x: string | null): x is string => !!x) : [];
        if (ids.length === 0) return { ok: false, error: 'I need the draft shift ids from the roster.' };
        if (ids.length > 100) return { ok: false, error: 'That is too many at once. Publish up to 100 shifts at a time, or use the app.' };
        const { data } = await ctx.admin
            .from('Shift')
            .select('shift_id, employee_id, start_time, end_time, shift_status')
            .eq('business_id', ctx.actor.business_id)
            .in('shift_id', ids);
        const drafts = (data ?? []).filter((s: any) => s.shift_status !== 'published');
        if (drafts.length === 0) return { ok: false, error: 'Those shifts are already published.' };
        const preview = await Promise.all(
            drafts.slice(0, 5).map(async (s: any) => `${s.employee_id ? await employeeName(ctx, s.employee_id) : 'Open'}: ${describeShiftTime(s.start_time, s.end_time)}`)
        );
        const more = drafts.length > 5 ? `\n…and ${drafts.length - 5} more` : '';
        return {
            ok: true,
            summary: `Publish ${drafts.length} draft shift${drafts.length === 1 ? '' : 's'} and tell the people on them?\n${preview.map((l) => `- ${l}`).join('\n')}${more}`,
            args: { shift_ids: drafts.map((s: any) => s.shift_id) },
        };
    },
    async execute(ctx, args) {
        const result = await publishShifts(ctx.admin, ctx.actor, args.shift_ids ?? []);
        if (result.ok) {
            const refused = ((result.data as any)?.refused ?? []) as Array<{ reason: string }>;
            if (refused.length) {
                return { ...result, message: `${result.message}. Not published: ${[...new Set(refused.map((r) => r.reason))].join('; ')}` };
            }
        }
        return result;
    },
};

/** "Mon 16 Nov" for a plain YYYY-MM-DD date. */
function dayLabel(date: string): string {
    const [y, m, d] = date.split('-').map(Number);
    return new Intl.DateTimeFormat('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
}

/**
 * Copy a period of shifts (typically last week onto next week) as DRAFTS,
 * through lib/roster-copy-actions.ts — the same rules as the Roster screen's
 * copy. One confirmation for the whole copy, instead of one per shift.
 */
const copyShiftsAction: ActionDef = {
    name: 'copy_shifts',
    area: 'team_roster',
    need: 'write',
    description: 'Copy every shift in a date range (e.g. this week) to start on another date (e.g. next Monday), as DRAFTS: nobody is notified until they are published. Each copy keeps its person, times and tasks. Copies that would overlap another shift, fall on approved leave, belong to an inactive employee, start in the past or land in a locked roster are skipped and reported. Use this for "copy this week to next week" instead of adding shifts one by one. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: {
            source_from: { type: 'string', description: 'First day to copy from, YYYY-MM-DD.' },
            source_to: { type: 'string', description: 'Last day to copy from, inclusive, YYYY-MM-DD.' },
            target_start: { type: 'string', description: 'Where source_from lands, YYYY-MM-DD. E.g. the Monday of next week.' },
            keep_assigned: { type: 'boolean', description: 'Keep each shift assigned to the same person. Default true; false copies them as open shifts.' },
        },
        required: ['source_from', 'source_to', 'target_start'],
    },
    async propose(ctx, args) {
        const { source_from, source_to, target_start } = args;
        if (![source_from, source_to, target_start].every((d) => typeof d === 'string' && DATE_RE.test(d))) {
            return { ok: false, error: 'I need the dates as YYYY-MM-DD: the first and last day to copy, and the day the copy starts.' };
        }
        if (source_to < source_from) return { ok: false, error: 'The last day to copy is before the first.' };
        const span = daysBetween(source_from, source_to);
        if (span > 30) return { ok: false, error: 'That is more than a month. Copy up to 31 days at a time.' };
        if (target_start === source_from) return { ok: false, error: 'Pick a different start date to copy the shifts to.' };
        if (target_start < ctx.today) return { ok: false, error: 'The copy would start in the past. Pick a start date from today on.' };

        const { data, error } = await ctx.admin
            .from('Shift')
            .select('shift_id, shift_status')
            .eq('business_id', ctx.actor.business_id)
            .gte('shift_date', source_from)
            .lte('shift_date', source_to);
        if (error) return { ok: false, error: 'I could not read the roster for those dates. Please try again.' };
        const count = data?.length ?? 0;
        if (count === 0) return { ok: false, error: `There are no shifts between ${dayLabel(source_from)} and ${dayLabel(source_to)} to copy.` };

        const keep = args.keep_assigned !== false;
        const targetEnd = addDaysToDate(target_start, span);
        return {
            ok: true,
            summary:
                `Copy ${count} shift${count === 1 ? '' : 's'} from ${dayLabel(source_from)} – ${dayLabel(source_to)} to ${dayLabel(target_start)} – ${dayLabel(targetEnd)} as drafts` +
                `${keep ? ', each with the same person' : ', as open (unassigned) shifts'}? Nobody is notified until you publish. ` +
                'Any that would overlap, fall on approved leave or are in the past are skipped.',
            args: { source_from, source_to, target_start, keep_assigned: keep, copy_tasks: true },
        };
    },
    async execute(ctx, args) {
        const result = await copyShiftsRange(ctx.admin, ctx.actor, {
            source_from: args.source_from,
            source_to: args.source_to,
            target_start: args.target_start,
            keep_assigned: args.keep_assigned !== false,
            copy_tasks: true,
        });
        if (!result.ok) return result;
        const data = result.data as { copiedCount?: number; overlapDetails?: string[] };
        const copied = data?.copiedCount ?? 0;
        const reasons = data?.overlapDetails ?? [];
        const skippedText = reasons.length
            ? ` ${reasons.length} skipped: ${reasons.slice(0, 5).join('; ')}${reasons.length > 5 ? `; and ${reasons.length - 5} more` : ''}`
            : '';
        return { ...result, message: `Copied ${copied} shift${copied === 1 ? '' : 's'} as drafts.${skippedText}` };
    },
};

const deleteShiftAction: ActionDef = {
    name: 'delete_shift',
    area: 'team_roster',
    need: 'delete',
    description: 'Delete a shift from the roster. Refused once a published shift has started or while it is being worked. If it was published, the person is told. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: { shift_id: idParam('shift') },
        required: ['shift_id'],
    },
    async propose(ctx, args) {
        const found = await loadShift(ctx, args.shift_id);
        if ('error' in found) return { ok: false, error: found.error as string };
        const { shift, who } = found;
        if (shift.shift_status === 'published' && hasShiftStarted(shift, businessNow(ctx.timezone))) {
            return { ok: false, error: 'That shift has already started, so it cannot be deleted.' };
        }
        const told = shift.shift_status === 'published' && shift.employee_id ? ` ${who} is told it was removed.` : '';
        return {
            ok: true,
            summary: `Delete ${who}'s ${describeShiftTime(shift.start_time, shift.end_time)} shift?${told}`,
            args: { shift_id: shift.shift_id },
        };
    },
    async execute(ctx, args) {
        return deleteShift(ctx.admin, ctx.actor, args.shift_id);
    },
};

// ── Leave ───────────────────────────────────────────────────────────────────

/** Shift ids approving this leave would release, sorted — what the owner agrees to. */
async function releaseIds(ctx: ActionContext, leave: { employee_id: string; start_date: string; end_date: string }) {
    const shifts = await previewLeaveRelease(ctx.admin, ctx.actor.business_id, leave);
    return { shifts, ids: shifts.map((s) => s.shift_id).sort() };
}

const recordLeave: ActionDef = {
    name: 'record_leave',
    area: 'team_leave',
    need: 'write',
    description: "Record leave for a staff member (employee_id from find_staff, leave_type_id from get_leave_types), approved straight away unless approve is false. Leave types that need a supporting document must be recorded in the app. Proposes the change; the owner must reply YES before anything happens.",
    parameters: {
        type: 'object',
        properties: {
            employee_id: { type: 'string', description: 'From find_staff.' },
            leave_type_id: idParam('leave type'),
            start_date: { type: 'string', description: 'YYYY-MM-DD' },
            end_date: { type: 'string', description: 'YYYY-MM-DD, inclusive.' },
            total_hours: { type: 'number', description: 'Hours of leave in total.' },
            reason: { type: 'string' },
            approve: { type: 'boolean', description: 'Approve it at once. Default true.' },
        },
        required: ['employee_id', 'leave_type_id', 'start_date', 'end_date', 'total_hours'],
    },
    async propose(ctx, args) {
        const employee = await activeEmployee(ctx, args.employee_id);
        if (!employee) return { ok: false, error: 'That person was not found among active staff. Use find_staff for their id.' };
        const typeId = validId(args.leave_type_id);
        if (!typeId) return { ok: false, error: 'I need the leave type id from get_leave_types.' };
        const { data: type } = await ctx.admin
            .from('LeaveType')
            .select('leave_type_id, name, requires_doc')
            .eq('business_id', ctx.actor.business_id)
            .eq('leave_type_id', typeId)
            .maybeSingle();
        if (!type) return { ok: false, error: 'That leave type was not found.' };
        if (type.requires_doc) return { ok: false, error: `${type.name} needs a supporting document, so it has to be recorded in the app.` };
        const { start_date, end_date } = args;
        if (!DATE_RE.test(String(start_date)) || !DATE_RE.test(String(end_date))) return { ok: false, error: 'I need the dates as YYYY-MM-DD.' };
        if (end_date < start_date) return { ok: false, error: 'The end date is before the start date.' };
        const hours = Number(args.total_hours);
        if (!Number.isFinite(hours) || hours <= 0) return { ok: false, error: 'I need the number of hours.' };
        if (hours > maxLeaveHours(start_date, end_date)) return { ok: false, error: 'That is more hours than the days allow.' };
        const reason = typeof args.reason === 'string' && args.reason.trim() ? truncate(args.reason.trim()) : null;
        const approve = args.approve !== false;

        let impact = '';
        let releases: string[] = [];
        if (approve) {
            try {
                const r = await releaseIds(ctx, { employee_id: employee.id, start_date, end_date });
                releases = r.ids;
                if (r.shifts.length) {
                    impact = ` This takes ${r.shifts.length} rostered shift${r.shifts.length === 1 ? '' : 's'} on ${describeConflictDates(r.shifts)} off their roster.`;
                }
            } catch (err) {
                if (err instanceof LeaveConflictCheckError) return { ok: false, error: ROSTER_CHECK_FAILED_MESSAGE };
                throw err;
            }
        }
        return {
            ok: true,
            summary: `Record ${employee.name}'s ${type.name}, ${formatLeaveRange(start_date, end_date)} (${hours} h), ${approve ? 'approved' : 'left pending for approval'}?${impact}${reason ? ` Reason: "${reason}".` : ''}`,
            args: { employee_id: employee.id, leave_type_id: typeId, start_date, end_date, total_hours: hours, reason, approve, releases },
        };
    },
    async execute(ctx, args) {
        if (args.approve) {
            const now = await releaseIds(ctx, args as any);
            if (now.ids.join(',') !== (args.releases ?? []).join(',')) {
                return { ok: false, status: 409, error: 'The roster changed since you asked, so the shifts this would affect are different. Ask me again to see the new impact.' };
            }
        }
        const created = await createLeaveRequest(ctx.admin, ctx.actor, {
            employee_id: args.employee_id,
            leave_type_id: args.leave_type_id,
            start_date: args.start_date,
            end_date: args.end_date,
            total_hours: args.total_hours,
            reason: args.reason,
        });
        if (!created.ok || !args.approve) return created;
        const id = (created.data as any)?.request_id;
        const decided = await decideLeave(ctx.admin, ctx.actor, id, { status: 'approved', acknowledge_shift_conflicts: true });
        if (!decided.ok) {
            return { ok: false, status: decided.status, error: `The leave was recorded but could not be approved: ${decided.error}. It is waiting in Approvals` };
        }
        return { ok: true, data: decided.data, message: `Leave recorded and approved${decided.message.includes('released') ? ` (${decided.message.split('— ')[1] ?? ''})` : ''}` };
    },
};

async function loadLeave(ctx: ActionContext, rawId: unknown) {
    const id = validId(rawId);
    if (!id) return { error: 'I need the leave request id.' } as const;
    const { data: req } = await ctx.admin
        .from('LeaveRequest')
        .select('request_id, employee_id, start_date, end_date, total_hours, status, paid_in_payroll_id, LeaveType(name)')
        .eq('business_id', ctx.actor.business_id)
        .eq('request_id', id)
        .maybeSingle();
    if (!req) return { error: 'That leave request was not found.' } as const;
    const name = await employeeName(ctx, req.employee_id);
    const what = `${name}'s ${(req as any).LeaveType?.name ?? 'leave'}, ${formatLeaveRange(req.start_date, req.end_date)} (${Number(req.total_hours) || 0} h, ${req.status})`;
    return { req, what } as const;
}

const cancelLeave: ActionDef = {
    name: 'cancel_leave_request',
    area: 'team_leave',
    need: 'write',
    description: 'Cancel a pending or approved leave request. The person is told. Proposes the change; the owner must reply YES before anything happens.',
    parameters: { type: 'object', properties: { request_id: idParam('leave request') }, required: ['request_id'] },
    async propose(ctx, args) {
        const found = await loadLeave(ctx, args.request_id);
        if ('error' in found) return { ok: false, error: found.error as string };
        if (!['pending', 'approved'].includes(found.req.status)) return { ok: false, error: `That leave is already ${found.req.status}.` };
        return { ok: true, summary: `Cancel ${found.what}? They are told.`, args: { request_id: found.req.request_id } };
    },
    async execute(ctx, args) {
        return decideLeave(ctx.admin, ctx.actor, args.request_id, { status: 'cancelled' });
    },
};

const deleteLeaveAction: ActionDef = {
    name: 'delete_leave_request',
    area: 'team_leave',
    need: 'delete',
    description: 'Delete a leave request entirely (not possible once paid in a payroll run). Proposes the change; the owner must reply YES before anything happens.',
    parameters: { type: 'object', properties: { request_id: idParam('leave request') }, required: ['request_id'] },
    async propose(ctx, args) {
        const found = await loadLeave(ctx, args.request_id);
        if ('error' in found) return { ok: false, error: found.error as string };
        if (found.req.paid_in_payroll_id) return { ok: false, error: 'That leave has been paid in a payroll run and cannot be deleted.' };
        return { ok: true, summary: `Delete ${found.what}? This removes it completely.`, args: { request_id: found.req.request_id } };
    },
    async execute(ctx, args) {
        return deleteLeave(ctx.admin, ctx.actor, args.request_id);
    },
};

// ── Sales (2026-11-18) ──────────────────────────────────────────────────────

const money = (n: unknown) => `$${(Number(n) || 0).toFixed(2)}`;

interface SaleRow {
    shift_sale_id: string;
    shift_id: string;
    checklist_item_id: string | null;
    trading_date: string;
    operator_label: string | null;
    cash_sales: number | null;
    eftpos_sales: number | null;
    variance_flagged: boolean | null;
    approval_status: string | null;
}

/**
 * One shift's Sales Entry: the task id (carried by clerk 1's row) and the
 * clerk rows in the wanted state. Scoped to the business.
 */
async function loadSalesEntry(ctx: ActionContext, rawShiftId: unknown, status: 'pending' | 'rejected') {
    const shiftId = validId(rawShiftId);
    if (!shiftId) return { error: 'I need the shift id from get_sales_entries.' } as const;
    const { data, error } = await ctx.admin
        .from('ShiftSale')
        .select('shift_sale_id, shift_id, checklist_item_id, trading_date, operator_label, cash_sales, eftpos_sales, variance_flagged, approval_status')
        .eq('business_id', ctx.actor.business_id)
        .eq('shift_id', shiftId);
    if (error) return { error: 'I could not read that sales entry. Please try again.' } as const;
    const rows = (data ?? []) as SaleRow[];
    const itemId = rows.find((r) => r.checklist_item_id)?.checklist_item_id ?? null;
    if (!itemId) return { error: 'That sales entry was not found.' } as const;
    const inState = rows.filter((r) => (r.approval_status ?? 'approved') === status);
    if (inState.length === 0) {
        return { error: status === 'pending' ? 'Nothing on that shift is waiting for approval.' : 'Nothing on that shift has been sent back.' } as const;
    }
    const day = formatLeaveDay(inState[0].trading_date);
    const clerks = inState
        .map((r) => `${r.operator_label || 'Clerk'}: cash ${money(r.cash_sales)}, EFTPOS ${money(r.eftpos_sales)}${r.variance_flagged ? ' (cash mismatch flagged)' : ''}`)
        .join('; ');
    return { shiftId, itemId, rows: inState, day, clerks } as const;
}

const toActionResult = (r: { ok: true; rows?: number } | { ok: false; status: number; error: string }, message: string) =>
    r.ok ? actionOk(null, message) : actionFail(r.status, r.error);

const decideSalesEntryAction: ActionDef = {
    name: 'decide_sales_entry',
    area: 'sales',
    need: 'write',
    description: 'Approve submitted takings for a shift (they then count in the sales totals), or send them back to the person who entered them with a reason so they fix and resubmit. Use get_sales_entries for the shift id. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: {
            shift_id: idParam('shift (from get_sales_entries)'),
            decision: { type: 'string', enum: ['approve', 'reject'] },
            reason: { type: 'string', description: 'Required to reject: what to fix. Shown to the employee.' },
        },
        required: ['shift_id', 'decision'],
    },
    async propose(ctx, args) {
        if (args.decision !== 'approve' && args.decision !== 'reject') return { ok: false, error: 'Say whether to approve or send back the takings.' };
        const found = await loadSalesEntry(ctx, args.shift_id, 'pending');
        if ('error' in found) return { ok: false, error: found.error as string };
        if (args.decision === 'approve') {
            return {
                ok: true,
                summary: `Approve the takings for ${found.day} (${found.clerks})? They will count in your sales totals.`,
                args: { shift_id: found.shiftId, item_id: found.itemId, decision: 'approve', reason: null },
            };
        }
        const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
        if (!reason) return { ok: false, error: 'Say why the takings are being sent back, so the employee knows what to fix.' };
        if (reason.length > SALES_REJECTION_REASON_MAX) return { ok: false, error: `Keep the reason under ${SALES_REJECTION_REASON_MAX} characters.` };
        return {
            ok: true,
            summary: `Send back the takings for ${found.day} (${found.clerks}) with the reason "${reason}"? The employee is told to fix and resubmit.`,
            args: { shift_id: found.shiftId, item_id: found.itemId, decision: 'reject', reason },
        };
    },
    async execute(ctx, args) {
        const r = await decideSalesEntry({ authUser: ctx.actor, shiftId: args.shift_id, itemId: args.item_id, decision: args.decision, reason: args.reason ?? null });
        return r.ok
            ? actionOk(null, r.status === 'approved' ? `Takings approved (${r.rows} clerk${r.rows === 1 ? '' : 's'})` : 'Takings sent back to the employee')
            : actionFail(r.status, r.error);
    },
};

const correctSalesEntryAction: ActionDef = {
    name: 'correct_sales_entry',
    area: 'sales',
    need: 'write',
    description: 'Correct the cash and EFTPOS figures on SENT-BACK takings and approve them in one step, instead of waiting for the employee to resubmit. The original figures are kept as a correction record. Use get_sales_entries (status rejected) for the shift id and each clerk\'s shift_sale_id. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: {
            shift_id: idParam('shift (from get_sales_entries)'),
            clerks: {
                type: 'array',
                description: 'One entry per clerk to correct.',
                items: {
                    type: 'object',
                    properties: {
                        shift_sale_id: { type: 'string' },
                        cash_sales: { type: 'number', description: 'Cash sales in dollars (the safe drop).' },
                        eftpos_sales: { type: 'number', description: 'EFTPOS sales in dollars.' },
                    },
                    required: ['shift_sale_id'],
                },
            },
        },
        required: ['shift_id', 'clerks'],
    },
    async propose(ctx, args) {
        const found = await loadSalesEntry(ctx, args.shift_id, 'rejected');
        if ('error' in found) return { ok: false, error: found.error as string };
        const list = Array.isArray(args.clerks) ? args.clerks : [];
        const byId = new Map(found.rows.map((r) => [r.shift_sale_id, r]));
        const edits: Array<{ shift_sale_id: string; cash_sales: number | null; eftpos_sales: number | null }> = [];
        const lines: string[] = [];
        for (const c of list) {
            const row = byId.get(String(c?.shift_sale_id ?? ''));
            if (!row) return { ok: false, error: 'One of those clerks is not a sent-back entry on that shift. Use get_sales_entries with status rejected.' };
            const num = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));
            const cash = num(c.cash_sales);
            const card = num(c.eftpos_sales);
            if ([cash, card].some((v) => v !== null && (!Number.isFinite(v) || v < 0))) return { ok: false, error: 'Amounts must be $0 or more.' };
            if (cash === null && card === null) return { ok: false, error: `Give cash, EFTPOS or both for ${row.operator_label || 'the clerk'}.` };
            const newCash = cash ?? (Number(row.cash_sales) || 0);
            const newCard = card ?? (Number(row.eftpos_sales) || 0);
            edits.push({ shift_sale_id: row.shift_sale_id, cash_sales: newCash, eftpos_sales: newCard });
            lines.push(`${row.operator_label || 'Clerk'}: cash ${money(row.cash_sales)} → ${money(newCash)}, EFTPOS ${money(row.eftpos_sales)} → ${money(newCard)}`);
        }
        if (edits.length === 0) return { ok: false, error: 'Say which clerk figures to correct.' };
        return {
            ok: true,
            summary: `Correct and approve the sent-back takings for ${found.day}?\n${lines.map((l) => `- ${l}`).join('\n')}\nThe original figures are kept on record and the employee is told.`,
            args: { shift_id: found.shiftId, item_id: found.itemId, clerks: edits },
        };
    },
    async execute(ctx, args) {
        const r = await ownerFixAndApprove({ authUser: ctx.actor, shiftId: args.shift_id, itemId: args.item_id, clerks: args.clerks ?? [] });
        return toActionResult(r, 'Takings corrected and approved');
    },
};

const discardSalesEntryAction: ActionDef = {
    name: 'delete_sales_entry',
    area: 'sales',
    need: 'delete',
    description: 'Delete SENT-BACK takings for a shift entirely (figures and photos), e.g. a duplicate or a test entry. Only sent-back entries can be deleted. Proposes the change; the owner must reply YES before anything happens.',
    parameters: { type: 'object', properties: { shift_id: idParam('shift (from get_sales_entries)') }, required: ['shift_id'] },
    async propose(ctx, args) {
        const found = await loadSalesEntry(ctx, args.shift_id, 'rejected');
        if ('error' in found) return { ok: false, error: found.error as string };
        return {
            ok: true,
            summary: `Delete the sent-back takings for ${found.day} (${found.clerks})? The figures and docket photos are removed and cannot be recovered.`,
            args: { shift_id: found.shiftId, item_id: found.itemId },
        };
    },
    async execute(ctx, args) {
        const r = await ownerDiscardSentBack({ authUser: ctx.actor, shiftId: args.shift_id, itemId: args.item_id });
        return toActionResult(r, 'Sent-back takings deleted');
    },
};

/**
 * Add & edit on Sales: record a day's takings the way the owner does on the
 * Sales page ("Add sales"), one row per clerk, through the same shared insert
 * (lib/sales-shift-create.ts). The owner's own entry is approved at once and
 * counts in the totals. Added 2026-12-16: the owner asked ChatGPT to save a
 * day's takings and there was no tool for it, so it called itself read-only.
 */
const ADD_SALES_MAX_CLERKS = 10;

function salesAmount(raw: unknown): number | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(n) || n < 0 || n > 10_000_000) return 'bad';
    return Math.round(n * 100) / 100;
}

const addSalesEntryAction: ActionDef = {
    name: 'add_sales_entry',
    area: 'sales',
    need: 'write',
    description:
        "Record a day's takings (cash and EFTPOS) for one or more clerks or registers, as the owner does with Add sales on the Sales page. " +
        'Owner-entered takings are approved straight away and count in the sales totals. Use it when the owner gives figures or a docket to save. ' +
        'Check get_sales_summary for that day first so the same takings are not added twice. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: {
            trading_date: { type: 'string', description: 'The trading day, YYYY-MM-DD, in the business timezone.' },
            clerks: {
                type: 'array',
                minItems: 1,
                maxItems: ADD_SALES_MAX_CLERKS,
                description: 'One entry per clerk or register.',
                items: {
                    type: 'object',
                    properties: {
                        clerk: { type: 'string', description: 'Clerk or register name as on the docket, e.g. "Clerk 1" or "Sarah".' },
                        cash_sales: { type: 'number', description: 'Cash sales in dollars (the safe drop).' },
                        eftpos_sales: { type: 'number', description: 'EFTPOS / card sales in dollars.' },
                        notes: { type: 'string', description: 'Optional note.' },
                    },
                    required: ['clerk'],
                },
            },
        },
        required: ['trading_date', 'clerks'],
    },
    async propose(ctx, args) {
        const date = typeof args.trading_date === 'string' ? args.trading_date.trim() : '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(new Date(`${date}T00:00:00Z`).getTime())) {
            return { ok: false, error: 'Give the trading day as YYYY-MM-DD.' };
        }
        if (date > ctx.today) return { ok: false, error: `${formatLeaveDay(date)} has not happened yet. Takings can only be added for today or earlier.` };

        const raw = Array.isArray(args.clerks) ? args.clerks : [];
        if (!raw.length) return { ok: false, error: 'Give at least one clerk with their cash and/or EFTPOS figures.' };
        if (raw.length > ADD_SALES_MAX_CLERKS) return { ok: false, error: `Add at most ${ADD_SALES_MAX_CLERKS} clerks at a time.` };

        const clerks: Array<{ clerk: string; cash_sales: number | null; eftpos_sales: number | null; notes: string | null }> = [];
        for (const [i, c] of raw.entries()) {
            const clerk = typeof c?.clerk === 'string' ? c.clerk.trim() : '';
            if (!clerk || clerk.length > 80) return { ok: false, error: `Clerk ${i + 1} needs a name of up to 80 characters (e.g. "Clerk 1").` };
            const cash = salesAmount(c?.cash_sales);
            const card = salesAmount(c?.eftpos_sales);
            if (cash === 'bad' || card === 'bad') return { ok: false, error: `${clerk}: the figures must be dollar amounts of 0 or more.` };
            if (cash === null && card === null) return { ok: false, error: `${clerk}: give the cash sales, the EFTPOS sales, or both.` };
            const notes = typeof c?.notes === 'string' && c.notes.trim() ? c.notes.trim().slice(0, 500) : null;
            clerks.push({ clerk, cash_sales: cash, eftpos_sales: card, notes });
        }

        // Takings already on that day: named in the question, so a repeat is caught before YES.
        const { data: existing } = await ctx.admin
            .from('ShiftSale')
            .select('operator_label, cash_sales, eftpos_sales')
            .eq('business_id', ctx.actor.business_id)
            .eq('trading_date', date);
        const dupes = clerks.filter((c) => (existing ?? []).some((e) =>
            (e.operator_label || '').trim().toLowerCase() === c.clerk.toLowerCase()
            && Number(e.cash_sales ?? 0) === (c.cash_sales ?? 0)
            && Number(e.eftpos_sales ?? 0) === (c.eftpos_sales ?? 0)));
        if (dupes.length === clerks.length) {
            return { ok: false, error: `These takings are already recorded for ${formatLeaveDay(date)} (${dupes.map((d) => d.clerk).join(', ')}). Nothing to add.` };
        }

        const lines = clerks.map((c) =>
            `${c.clerk}: cash ${c.cash_sales === null ? '—' : money(c.cash_sales)}, EFTPOS ${c.eftpos_sales === null ? '—' : money(c.eftpos_sales)}`).join('; ');
        const total = clerks.reduce((sum, c) => sum + (c.cash_sales ?? 0) + (c.eftpos_sales ?? 0), 0);
        const already = existing?.length
            ? ` That day already has ${existing.length} entr${existing.length === 1 ? 'y' : 'ies'}${dupes.length ? `, and ${dupes.map((d) => d.clerk).join(', ')} with the same figures looks like a repeat` : ''}; these are added alongside.`
            : '';
        return {
            ok: true,
            summary: `Add takings for ${formatLeaveDay(date)}: ${lines} (total ${money(total)})? They are approved and count in your sales totals straight away.${already}`,
            args: { trading_date: date, clerks },
        };
    },
    async execute(ctx, args) {
        const clerks = args.clerks as Array<{ clerk: string; cash_sales: number | null; eftpos_sales: number | null; notes: string | null }>;
        let added = 0;
        for (const c of clerks) {
            const r = await createShiftSale(ctx.admin, {
                businessId: ctx.actor.business_id,
                userId: ctx.actor.user_id,
                body: { trading_date: args.trading_date, operator_label: c.clerk, cash_sales: c.cash_sales, eftpos_sales: c.eftpos_sales, notes: c.notes },
            });
            if (!r.ok) {
                const why = r.status === 409 ? r.error : `${c.clerk} could not be saved. Please try again or add it on the Sales page.`;
                return actionFail(r.status, added ? `${added} of ${clerks.length} clerks were saved. ${why}` : why);
            }
            added += 1;
        }
        return actionOk(null, `Takings saved for ${formatLeaveDay(args.trading_date)} (${added} clerk${added === 1 ? '' : 's'})`);
    },
};

/**
 * Full access on Approvals: take a leave request out of the queue. The same
 * propose/execute as Leave's delete_leave_request (same rules, same refusal
 * once paid), offered under Approvals so that level means something.
 */
const removeLeaveFromQueueAction: ActionDef = {
    ...deleteLeaveAction,
    name: 'remove_leave_request',
    area: 'team_approvals',
    description: 'Remove a leave request from the approvals queue entirely (not possible once paid in a payroll run). Use the request id from get_pending_approvals. Proposes the change; the owner must reply YES before anything happens.',
};

// ── Attendance ──────────────────────────────────────────────────────────────

const EVENT_WORDS: Record<string, string> = { CLOCK_IN: 'clock-in', CLOCK_OUT: 'clock-out', BREAK_START: 'break start', BREAK_END: 'break end' };

async function loadClockEntry(ctx: ActionContext, rawId: unknown) {
    const id = validId(rawId);
    if (!id) return { error: 'I need the clock entry id from get_attendance.' } as const;
    const { data: log } = await ctx.admin
        .from('AttendanceLog')
        .select('log_id, employee_id, event_type, timestamp')
        .eq('business_id', ctx.actor.business_id)
        .eq('log_id', id)
        .maybeSingle();
    if (!log) return { error: 'That clock entry was not found.' } as const;
    const name = await employeeName(ctx, log.employee_id);
    const day = getDateInTimezone(log.timestamp, ctx.timezone);
    const what = `${name}'s ${EVENT_WORDS[log.event_type] ?? 'clock entry'} on ${formatLeaveDay(day)} at ${getTimeInTimezone(log.timestamp, ctx.timezone)}`;
    return { log, day, what } as const;
}

const correctClockTime: ActionDef = {
    name: 'correct_clock_time',
    area: 'team_attendance',
    need: 'write',
    description: 'Correct the time of one clock-in or clock-out (log id from get_attendance) to a new business-local time on the same day. A reason is required and kept on the record. Proposes the change; the owner must reply YES before anything happens.',
    parameters: {
        type: 'object',
        properties: {
            log_id: idParam('clock entry'),
            time: { type: 'string', description: 'The correct time, HH:mm 24-hour.' },
            reason: { type: 'string', description: 'Why it is being corrected.' },
        },
        required: ['log_id', 'time', 'reason'],
    },
    async propose(ctx, args) {
        const found = await loadClockEntry(ctx, args.log_id);
        if ('error' in found) return { ok: false, error: found.error as string };
        const time = hhmmArg(args.time);
        if (!time) return { ok: false, error: 'I need the correct time, like 09:00.' };
        const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
        if (reason.length < 3) return { ok: false, error: 'A correction needs a reason. Ask the owner why.' };
        const timestamp = createBusinessTimestamp(found.day, time, ctx.timezone);
        return {
            ok: true,
            summary: `Change ${found.what} to ${getTimeInTimezone(timestamp, ctx.timezone)}? Reason kept on the record: "${truncate(reason)}".`,
            args: { log_id: found.log.log_id, timestamp, override_reason: truncate(reason) },
        };
    },
    async execute(ctx, args) {
        return updateAttendanceLog(ctx.admin, ctx.actor, args.log_id, { timestamp: args.timestamp, override_reason: args.override_reason });
    },
};

const deleteClockEntry: ActionDef = {
    name: 'delete_clock_entry',
    area: 'team_attendance',
    need: 'delete',
    description: 'Delete one clock entry (log id from get_attendance), e.g. a duplicate clock-in. Proposes the change; the owner must reply YES before anything happens.',
    parameters: { type: 'object', properties: { log_id: idParam('clock entry') }, required: ['log_id'] },
    async propose(ctx, args) {
        const found = await loadClockEntry(ctx, args.log_id);
        if ('error' in found) return { ok: false, error: found.error as string };
        return { ok: true, summary: `Delete ${found.what}? This removes it from their attendance.`, args: { log_id: found.log.log_id } };
    },
    async execute(ctx, args) {
        return deleteAttendanceLog(ctx.admin, ctx.actor, args.log_id);
    },
};

export const ACTIONS: ActionDef[] = [
    decideLeaveRequest,
    decideShiftSwap,
    decideAttendanceCorrection,
    setTaskStatus,
    removeTask,
    updateOrderLine,
    removeOrderLine,
    addShift,
    changeShift,
    publishShiftsAction,
    copyShiftsAction,
    deleteShiftAction,
    recordLeave,
    cancelLeave,
    deleteLeaveAction,
    removeLeaveFromQueueAction,
    addSalesEntryAction,
    decideSalesEntryAction,
    correctSalesEntryAction,
    discardSalesEntryAction,
    correctClockTime,
    deleteClockEntry,
];

export function findAction(name: string): ActionDef | undefined {
    return ACTIONS.find((a) => a.name === name);
}
