import { approvedSalesQuery } from '@/lib/sales-approval';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/lib/auth';
import { addDaysToDate, businessNow, localDateOf, normalizeLocalTimestamp } from '@/lib/business-time';
import { createBusinessTimestamp, getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';
import { describeDueTime, describeLateness, shopTaskState } from '@/lib/scheduled-tasks';
import type { ShopTask } from '@/types/database';
import { canUseArea, normaliseAssistantModules, type AssistantArea, type AssistantModules } from './access';
import { ACTIONS, findAction } from './actions';
import { createPending } from './pending';

/**
 * The assistant's tools: READ-ONLY lookups, each scoped to the asking person.
 *
 * HOW SCOPE IS ENFORCED
 *   1. A tool is offered to the model only when canUseArea() allows its area
 *      (the person's access AND the owner's module switch),
 *      so a staff member's model never even sees get_roster.
 *   2. run() checks the area again before touching the database — the model
 *      could name a tool it was not offered.
 *   3. Every query filters on the actor's business_id, and the 'own_*' tools on
 *      the actor's employee_id. The admin client bypasses RLS, so these filters
 *      are the isolation; never take a business or employee id from the model.
 *
 * WHAT THE TOOLS RETURN
 *   Names, dates, times, statuses and counts — plus the record ids the
 *   change actions (./actions.ts) take, so the model can name exactly the
 *   request or shift the owner means. Ids are re-checked against the
 *   business before anything is proposed. Never pay rates, contact details,
 *   TFN, bank details, leave reasons or supplier credentials.
 */

export interface ToolContext {
    admin: SupabaseClient;
    actor: AuthUser;
    timezone: string;
    /** Business-local today, YYYY-MM-DD. */
    today: string;
    /** The owner's level per module (migrations 059, 060). */
    modules: AssistantModules;
    /** The sender's number — where a proposed change waits for YES. */
    phone?: string;
    /**
     * What this conversation turn did. A change proposed here is reported back
     * to handle-message, which replies with the exact confirmation text.
     */
    turn?: { proposal?: { action_id: string; summary: string } };
}

interface ToolDef {
    name: string;
    description: string;
    area: AssistantArea;
    parameters: Record<string, unknown>;
    run: (ctx: ToolContext, args: Record<string, any>) => Promise<unknown>;
}

const MAX_RANGE_DAYS = 31;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const dateParam = (description: string) => ({ type: 'string', description: `${description} YYYY-MM-DD.` });

function argDate(raw: unknown, fallback: string): string {
    return typeof raw === 'string' && DATE_RE.test(raw) ? raw : fallback;
}

/** A from/to pair, ordered, defaulted and capped. */
function argRange(args: Record<string, any>, today: string, defaultDays: number): { from: string; to: string } {
    let from = argDate(args.from, today);
    let to = argDate(args.to, addDaysToDate(from, defaultDays - 1));
    if (to < from) [from, to] = [to, from];
    const cap = addDaysToDate(from, MAX_RANGE_DAYS - 1);
    if (to > cap) to = cap;
    return { from, to };
}

/** "2026-11-01T09:00:00" → "09:00". Shift times are business-local already. */
function hhmm(localTs: string | null | undefined): string | null {
    const ts = normalizeLocalTimestamp(localTs);
    return ts ? ts.slice(11, 16) : null;
}

function fullName(e: { first_name?: string | null; last_name?: string | null } | null | undefined): string {
    return `${e?.first_name ?? ''} ${e?.last_name ?? ''}`.trim() || 'Unknown';
}

/** Employee names for a set of ids, business-scoped. */
async function namesFor(ctx: ToolContext, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
    const unique = Array.from(new Set(ids.filter((x): x is string => !!x)));
    if (unique.length === 0) return new Map();
    const { data } = await ctx.admin
        .from('Employee')
        .select('employee_id, first_name, last_name')
        .eq('business_id', ctx.actor.business_id)
        .in('employee_id', unique);
    return new Map((data ?? []).map((e: any) => [e.employee_id, fullName(e)]));
}

function fail(what: string, error: { message?: string } | null): never {
    console.error(`[whatsapp-tools] ${what}:`, error?.message);
    throw new Error(`Could not load ${what}.`);
}

/** Published shifts on one date, for the shift-scoped tools. */
async function publishedShiftsOn(ctx: ToolContext, date: string, employeeId?: string) {
    let q = ctx.admin
        .from('Shift')
        .select('shift_id, employee_id, shift_date, start_time, end_time, shift_type')
        .eq('business_id', ctx.actor.business_id)
        .eq('shift_status', 'published')
        .eq('shift_date', date)
        .order('start_time', { ascending: true });
    if (employeeId) q = q.eq('employee_id', employeeId);
    const { data, error } = await q;
    if (error) fail('shifts', error);
    return data ?? [];
}


/** First and last names by login (user) id: staff from Employee, owners without one from User. */
async function namesForUsers(ctx: ToolContext, userIds: string[]): Promise<Map<string, string>> {
    const ids = Array.from(new Set(userIds));
    const out = new Map<string, string>();
    if (ids.length === 0) return out;
    const { data: emps } = await ctx.admin.from('Employee').select('user_id, first_name, last_name').eq('business_id', ctx.actor.business_id).in('user_id', ids);
    for (const e of emps ?? []) if (e.user_id) out.set(e.user_id, `${e.first_name ?? ''} ${e.last_name ?? ''}`.trim());
    const missing = ids.filter((id) => !out.has(id));
    if (missing.length) {
        const { data: users } = await ctx.admin.from('User').select('user_id, first_name, last_name').eq('business_id', ctx.actor.business_id).in('user_id', missing);
        for (const u of users ?? []) out.set(u.user_id, `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim());
    }
    return out;
}

/**
 * The shared checks (migration 069) relevant to a day: that day's timed
 * checks, and monthly deadline tasks that are open or still undone — each
 * done once for the shop. "state": upcoming / open / overdue / done / answered.
 */
async function sharedChecksFor(ctx: ToolContext, date: string) {
    const nowLocal = businessNow(ctx.timezone);
    const [timedRes, monthlyRes] = await Promise.all([
        ctx.admin.from('ShopTask').select('*').eq('business_id', ctx.actor.business_id).eq('kind', 'timed').eq('period_key', date),
        ctx.admin.from('ShopTask').select('*').eq('business_id', ctx.actor.business_id).eq('kind', 'monthly')
            .lte('opens_local', `${date}T23:59:59`).or(`status.eq.pending,period_key.eq.${date.slice(0, 7)}`),
    ]);
    const rows = [...(timedRes.data ?? []), ...(monthlyRes.data ?? [])] as ShopTask[];
    const doers = await namesForUsers(ctx, rows.map((r) => r.completed_by).filter((id): id is string => !!id));
    const list = rows
        .sort((a, b) => String(a.due_local).localeCompare(String(b.due_local)))
        .map((r) => {
            const doneLocal = r.completed_at ? `${getDateInTimezone(r.completed_at, ctx.timezone)}T${getTimeInTimezone(r.completed_at, ctx.timezone)}:00` : null;
            const dueClock = describeDueTime(String(r.due_local).slice(11, 16));
            return {
                shop_task_id: r.shop_task_id,
                task: r.task_text,
                kind: r.kind,
                due: r.kind === 'monthly' ? `${String(r.due_local).slice(0, 10)} ${dueClock}` : (r.occurrence_key === 'start' ? `start of day (${dueClock})` : dueClock),
                required: r.is_required,
                state: shopTaskState(r, nowLocal),
                done_by: r.completed_by ? doers.get(r.completed_by) ?? 'someone' : null,
                done_at: doneLocal ? describeDueTime(doneLocal.slice(11, 16)) : null,
                lateness: r.status === 'done' && doneLocal ? describeLateness(r.due_local, doneLocal) : null,
                late_reason: r.late_reason ?? null,
                reason: r.reason ?? null,
            };
        });
    return { list, byId: new Map(list.map((c) => [c.shop_task_id, c])) };
}

const TOOLS: ToolDef[] = [
    {
        name: 'get_my_shifts',
        area: 'own_shifts',
        description: "The asking person's own published shifts in a date range. Default: the next 14 days.",
        parameters: {
            type: 'object',
            properties: { from: dateParam('First day.'), to: dateParam('Last day, inclusive.') },
        },
        async run(ctx, args) {
            const { from, to } = argRange(args, ctx.today, 14);
            const { data, error } = await ctx.admin
                .from('Shift')
                .select('shift_date, start_time, end_time, shift_type')
                .eq('business_id', ctx.actor.business_id)
                .eq('employee_id', ctx.actor.employee_id!)
                .eq('shift_status', 'published')
                .gte('shift_date', from)
                .lte('shift_date', to)
                .order('start_time', { ascending: true });
            if (error) fail('your shifts', error);
            return {
                from,
                to,
                shifts: (data ?? []).map((s: any) => ({
                    date: localDateOf(s.shift_date),
                    start: hhmm(s.start_time),
                    end: hhmm(s.end_time),
                    type: s.shift_type,
                })),
            };
        },
    },
    {
        name: 'get_shift_coworkers',
        area: 'own_shifts',
        description: 'Who else is working on a day the asking person works. Names and shift times only.',
        parameters: {
            type: 'object',
            properties: { date: dateParam('The day.') },
            required: ['date'],
        },
        async run(ctx, args) {
            const date = argDate(args.date, ctx.today);
            const mine = await publishedShiftsOn(ctx, date, ctx.actor.employee_id);
            // Staff see the people on THEIR day, not the whole roster on demand.
            if (mine.length === 0) return { date, note: 'You are not rostered on this day.' };
            const all = await publishedShiftsOn(ctx, date);
            const others = all.filter((s: any) => s.employee_id && s.employee_id !== ctx.actor.employee_id);
            const names = await namesFor(ctx, others.map((s: any) => s.employee_id));
            return {
                date,
                coworkers: others.map((s: any) => ({
                    name: names.get(s.employee_id) ?? 'Unknown',
                    start: hhmm(s.start_time),
                    end: hhmm(s.end_time),
                })),
            };
        },
    },
    {
        name: 'get_roster',
        area: 'team_roster',
        description: 'The business roster for a date range: every shift with who is on it, including drafts and unassigned shifts. Optionally filter by a person\'s name. Default: the next 7 days.',
        parameters: {
            type: 'object',
            properties: {
                from: dateParam('First day.'),
                to: dateParam('Last day, inclusive. At most 31 days after from.'),
                employee_name: { type: 'string', description: 'Part of a first or last name to filter by.' },
            },
        },
        async run(ctx, args) {
            const { from, to } = argRange(args, ctx.today, 7);
            const { data, error } = await ctx.admin
                .from('Shift')
                .select('shift_id, employee_id, shift_date, start_time, end_time, shift_type, shift_status')
                .eq('business_id', ctx.actor.business_id)
                .gte('shift_date', from)
                .lte('shift_date', to)
                .order('start_time', { ascending: true })
                .limit(400);
            if (error) fail('the roster', error);
            const names = await namesFor(ctx, (data ?? []).map((s: any) => s.employee_id));
            const filter = typeof args.employee_name === 'string' ? args.employee_name.trim().toLowerCase() : '';
            const shifts = (data ?? [])
                .map((s: any) => ({
                    shift_id: s.shift_id,
                    date: localDateOf(s.shift_date),
                    name: s.employee_id ? names.get(s.employee_id) ?? 'Unknown' : 'Unassigned',
                    start: hhmm(s.start_time),
                    end: hhmm(s.end_time),
                    type: s.shift_type,
                    status: s.shift_status,
                }))
                .filter((s) => !filter || s.name.toLowerCase().includes(filter));
            return { from, to, shifts };
        },
    },
    {
        name: 'find_staff',
        area: 'team_roster',
        description: 'Active staff, optionally filtered by part of a name: their employee id, name and job title. For finding the right person before a roster change.',
        parameters: {
            type: 'object',
            properties: { name: { type: 'string', description: 'Part of a first or last name.' } },
        },
        async run(ctx, args) {
            const { data, error } = await ctx.admin
                .from('Employee')
                .select('employee_id, first_name, last_name, role_title')
                .eq('business_id', ctx.actor.business_id)
                .eq('status', 'active')
                .order('first_name', { ascending: true })
                .limit(200);
            if (error) fail('staff', error);
            const filter = typeof args.name === 'string' ? args.name.trim().toLowerCase() : '';
            // Name and title only: no contact, pay or tax details ever leave here.
            return {
                staff: (data ?? [])
                    .map((e: any) => ({ employee_id: e.employee_id, name: fullName(e), title: e.role_title ?? null }))
                    .filter((e) => !filter || e.name.toLowerCase().includes(filter)),
            };
        },
    },
    {
        name: 'get_attendance',
        area: 'team_attendance',
        description: 'Who is rostered on a day and whether they have clocked in or out. Default: today.',
        parameters: { type: 'object', properties: { date: dateParam('The day.') } },
        async run(ctx, args) {
            const date = argDate(args.date, ctx.today);
            const shifts = (await publishedShiftsOn(ctx, date)).filter((s: any) => s.employee_id);
            const { data: logs, error } = await ctx.admin
                .from('AttendanceLog')
                .select('log_id, employee_id, event_type, timestamp')
                .eq('business_id', ctx.actor.business_id)
                .in('event_type', ['CLOCK_IN', 'CLOCK_OUT'])
                .gte('timestamp', createBusinessTimestamp(date, '00:00', ctx.timezone))
                .lt('timestamp', createBusinessTimestamp(addDaysToDate(date, 1), '00:00', ctx.timezone))
                .order('timestamp', { ascending: true });
            if (error) fail('attendance', error);

            const byEmployee = new Map<string, { in?: string; out?: string; inId?: string; outId?: string }>();
            for (const l of logs ?? []) {
                const row = byEmployee.get(l.employee_id) ?? {};
                if (l.event_type === 'CLOCK_IN' && !row.in) { row.in = l.timestamp; row.inId = l.log_id; }
                if (l.event_type === 'CLOCK_OUT') { row.out = l.timestamp; row.outId = l.log_id; }
                byEmployee.set(l.employee_id, row);
            }
            const ids = [...shifts.map((s: any) => s.employee_id), ...byEmployee.keys()];
            const names = await namesFor(ctx, ids);
            const rostered = new Set(shifts.map((s: any) => s.employee_id));

            const people = shifts.map((s: any) => {
                const a = byEmployee.get(s.employee_id) ?? {};
                return {
                    name: names.get(s.employee_id) ?? 'Unknown',
                    rostered: `${hhmm(s.start_time)}–${hhmm(s.end_time)}`,
                    clocked_in: a.in ? getTimeInTimezone(a.in, ctx.timezone) : null,
                    clock_in_log_id: a.inId ?? null,
                    clocked_out: a.out ? getTimeInTimezone(a.out, ctx.timezone) : null,
                    clock_out_log_id: a.outId ?? null,
                    status: !a.in ? 'not clocked in' : a.out && a.out > a.in ? 'finished' : 'on shift',
                };
            });
            const unrostered = [...byEmployee.keys()]
                .filter((id) => !rostered.has(id))
                .map((id) => ({
                    name: names.get(id) ?? 'Unknown',
                    note: 'clocked in without a rostered shift',
                    clock_in_log_id: byEmployee.get(id)?.inId ?? null,
                    clock_out_log_id: byEmployee.get(id)?.outId ?? null,
                }));
            return { date, people, unrostered };
        },
    },
    {
        name: 'get_my_leave',
        area: 'own_leave',
        description: "The asking person's leave balances for this year and their recent and upcoming leave requests.",
        parameters: { type: 'object', properties: {} },
        async run(ctx) {
            const year = Number(ctx.today.slice(0, 4));
            const [balRes, reqRes] = await Promise.all([
                ctx.admin
                    .from('LeaveBalance')
                    .select('accrued_hours, taken_hours, pending_hours, LeaveType(name)')
                    .eq('business_id', ctx.actor.business_id)
                    .eq('employee_id', ctx.actor.employee_id!)
                    .eq('year', year),
                ctx.admin
                    .from('LeaveRequest')
                    .select('start_date, end_date, total_hours, status, LeaveType(name)')
                    .eq('business_id', ctx.actor.business_id)
                    .eq('employee_id', ctx.actor.employee_id!)
                    .gte('end_date', addDaysToDate(ctx.today, -60))
                    .order('start_date', { ascending: true })
                    .limit(20),
            ]);
            if (balRes.error) fail('your leave balances', balRes.error);
            if (reqRes.error) fail('your leave requests', reqRes.error);
            return {
                year,
                balances: (balRes.data ?? []).map((b: any) => ({
                    type: b.LeaveType?.name ?? 'Leave',
                    remaining_hours: Math.max(0, (b.accrued_hours || 0) - (b.taken_hours || 0)),
                    pending_hours: b.pending_hours || 0,
                })),
                requests: (reqRes.data ?? []).map((r: any) => ({
                    type: r.LeaveType?.name ?? 'Leave',
                    from: r.start_date,
                    to: r.end_date,
                    hours: r.total_hours,
                    status: r.status,
                })),
            };
        },
    },
    {
        name: 'get_leave_types',
        area: 'team_leave',
        description: 'The leave types this business uses (annual, personal, ...), with their ids and whether a supporting document is required.',
        parameters: { type: 'object', properties: {} },
        async run(ctx) {
            const { data, error } = await ctx.admin
                .from('LeaveType')
                .select('leave_type_id, name, is_paid, requires_doc')
                .eq('business_id', ctx.actor.business_id)
                .order('name', { ascending: true });
            if (error) fail('leave types', error);
            return { leave_types: data ?? [] };
        },
    },
    {
        name: 'get_team_leave',
        area: 'team_leave',
        description: 'Leave requests across the team that overlap a date range, optionally by status. Default: the next 30 days, any status.',
        parameters: {
            type: 'object',
            properties: {
                from: dateParam('First day.'),
                to: dateParam('Last day, inclusive.'),
                status: { type: 'string', enum: ['pending', 'approved', 'rejected', 'cancelled'] },
            },
        },
        async run(ctx, args) {
            const { from, to } = argRange(args, ctx.today, 30);
            let q = ctx.admin
                .from('LeaveRequest')
                .select('request_id, employee_id, start_date, end_date, total_hours, status, LeaveType(name)')
                .eq('business_id', ctx.actor.business_id)
                .lte('start_date', to)
                .gte('end_date', from)
                .order('start_date', { ascending: true })
                .limit(100);
            if (typeof args.status === 'string') q = q.eq('status', args.status);
            const { data, error } = await q;
            if (error) fail('team leave', error);
            const names = await namesFor(ctx, (data ?? []).map((r: any) => r.employee_id));
            // No reason field: it can carry medical detail, and the app shows
            // it only on the request itself.
            return {
                from,
                to,
                requests: (data ?? []).map((r: any) => ({
                    request_id: r.request_id,
                    name: names.get(r.employee_id) ?? 'Unknown',
                    type: r.LeaveType?.name ?? 'Leave',
                    from: r.start_date,
                    to: r.end_date,
                    hours: r.total_hours,
                    status: r.status,
                })),
            };
        },
    },
    {
        name: 'get_pending_approvals',
        area: 'team_approvals',
        description: 'Everything waiting for a manager or owner decision: leave requests, shift swaps and attendance corrections.',
        parameters: { type: 'object', properties: {} },
        async run(ctx) {
            const biz = ctx.actor.business_id;
            const [leaveRes, swapRes, editRes] = await Promise.all([
                ctx.admin
                    .from('LeaveRequest')
                    .select('request_id, employee_id, start_date, end_date, total_hours, LeaveType(name)')
                    .eq('business_id', biz)
                    .eq('status', 'pending')
                    .order('start_date', { ascending: true })
                    .limit(30),
                ctx.admin
                    .from('ShiftSwapRequest')
                    .select('request_id, requester_id, target_employee_id, target_shift_id, Shift:shift_id(start_time, end_time)')
                    .eq('business_id', biz)
                    .eq('status', 'pending_approval')
                    .limit(30),
                ctx.admin
                    .from('AttendanceEditRequest')
                    .select('request_id, employee_id, requested_actual_start, requested_actual_end, reason, created_at')
                    .eq('business_id', biz)
                    .eq('status', 'pending')
                    .limit(30),
            ]);
            if (leaveRes.error) fail('pending leave', leaveRes.error);
            if (swapRes.error) fail('pending swaps', swapRes.error);
            // Attendance corrections are optional on older databases.
            const edits = editRes.error ? [] : editRes.data ?? [];

            const names = await namesFor(ctx, [
                ...(leaveRes.data ?? []).map((r: any) => r.employee_id),
                ...(swapRes.data ?? []).flatMap((s: any) => [s.requester_id, s.target_employee_id]),
                ...edits.map((e: any) => e.employee_id),
            ]);
            return {
                leave: (leaveRes.data ?? []).map((r: any) => ({
                    request_id: r.request_id,
                    name: names.get(r.employee_id) ?? 'Unknown',
                    type: r.LeaveType?.name ?? 'Leave',
                    from: r.start_date,
                    to: r.end_date,
                    hours: r.total_hours,
                })),
                shift_swaps: (swapRes.data ?? []).map((s: any) => ({
                    request_id: s.request_id,
                    kind: s.target_shift_id ? 'swap' : 'transfer',
                    from_person: names.get(s.requester_id) ?? 'Unknown',
                    to_person: s.target_employee_id ? names.get(s.target_employee_id) ?? 'Unknown' : 'Open offer',
                    shift_date: localDateOf(s.Shift?.start_time),
                    shift: `${hhmm(s.Shift?.start_time)}–${hhmm(s.Shift?.end_time)}`,
                })),
                attendance_corrections: edits.map((e: any) => ({
                    request_id: e.request_id,
                    name: names.get(e.employee_id) ?? 'Unknown',
                    reason: e.reason ?? null,
                    requested_start: e.requested_actual_start ? getTimeInTimezone(e.requested_actual_start, ctx.timezone) : null,
                    requested_end: e.requested_actual_end ? getTimeInTimezone(e.requested_actual_end, ctx.timezone) : null,
                })),
            };
        },
    },
    {
        name: 'get_my_tasks',
        area: 'own_tasks',
        description: "The tasks, order checks, compliance logs and sales entries on the asking person's own shift(s) for a day. Default: today.",
        parameters: { type: 'object', properties: { date: dateParam('The day.') } },
        async run(ctx, args) {
            const date = argDate(args.date, ctx.today);
            const shifts = await publishedShiftsOn(ctx, date, ctx.actor.employee_id);
            if (shifts.length === 0) return { date, note: 'You are not rostered on this day.' };
            const { data, error } = await ctx.admin
                .from('ShiftChecklistItem')
                .select('checklist_item_id, shift_id, task_text, status, is_required, item_type, sort_order')
                .eq('business_id', ctx.actor.business_id)
                .in('shift_id', shifts.map((s: any) => s.shift_id))
                .order('sort_order', { ascending: true });
            if (error) fail('your tasks', error);
            return {
                date,
                shifts: shifts.map((s: any) => ({
                    shift: `${hhmm(s.start_time)}–${hhmm(s.end_time)}`,
                    tasks: (data ?? [])
                        .filter((t: any) => t.shift_id === s.shift_id)
                        .map((t: any) => ({
                            checklist_item_id: t.checklist_item_id,
                            task: t.task_text,
                            kind: t.item_type ?? 'task',
                            status: t.status,
                            required: t.is_required,
                        })),
                })),
            };
        },
    },
    {
        name: 'get_task_progress',
        area: 'team_tasks',
        description: "Task, compliance log and sales entry progress on every published shift for a day, with what is still pending. Also shared_checks: the day's timed checks (e.g. a fridge check at 12:00) and monthly deadline tasks, each done ONCE for the shop, with when it is due, whether it is overdue, who did it and whether it was late. Default: today.",
        parameters: { type: 'object', properties: { date: dateParam('The day.') } },
        async run(ctx, args) {
            const date = argDate(args.date, ctx.today);
            const shifts = await publishedShiftsOn(ctx, date);
            const shared = await sharedChecksFor(ctx, date);
            if (shifts.length === 0) return { date, shifts: [], shared_checks: shared.list };
            const { data, error } = await ctx.admin
                .from('ShiftChecklistItem')
                .select('checklist_item_id, shift_id, task_text, status, item_type, is_required, shop_task_id')
                .eq('business_id', ctx.actor.business_id)
                .in('shift_id', shifts.map((s: any) => s.shift_id));
            if (error) fail('task progress', error);
            const names = await namesFor(ctx, shifts.map((s: any) => s.employee_id));
            return {
                date,
                shared_checks: shared.list,
                shifts: shifts.map((s: any) => {
                    const items = (data ?? []).filter((t: any) => t.shift_id === s.shift_id);
                    const pending = items.filter((t: any) => t.status === 'pending');
                    return {
                        name: s.employee_id ? names.get(s.employee_id) ?? 'Unknown' : 'Unassigned',
                        shift: `${hhmm(s.start_time)}–${hhmm(s.end_time)}`,
                        total: items.length,
                        done: items.filter((t: any) => t.status === 'done').length,
                        not_done: items.filter((t: any) => t.status === 'not_done').length,
                        pending: pending.length,
                        shift_id: s.shift_id,
                        pending_items: pending.slice(0, 10).map((t: any) => {
                            const check = t.shop_task_id ? shared.byId.get(t.shop_task_id) : undefined;
                            return {
                                checklist_item_id: t.checklist_item_id,
                                task: t.task_text,
                                kind: t.item_type ?? 'task',
                                required: t.is_required,
                                ...(check ? { shared: true, due: check.due, state: check.state } : {}),
                            };
                        }),
                    };
                }),
            };
        },
    },
    {
        name: 'get_orders',
        area: 'team_orders',
        description: "The day's stock order by category: what is to order, what has been ordered, and any issues. Default: today.",
        parameters: { type: 'object', properties: { date: dateParam('The order day.') } },
        async run(ctx, args) {
            const date = argDate(args.date, ctx.today);
            const { data, error } = await ctx.admin
                .from('DailyOrderTask')
                .select('order_task_id, item_id, stock_status, order_status, suggested_qty, final_qty, comment_reason, item:OrderGuideItem(product_name, unit), category:OrderCategory(category_name)')
                .eq('business_id', ctx.actor.business_id)
                .eq('order_date', date)
                .limit(500);
            if (error) fail('orders', error);

            const byCategory = new Map<string, any[]>();
            for (const row of data ?? []) {
                const name = (row as any).category?.category_name ?? 'Uncategorised';
                byCategory.set(name, [...(byCategory.get(name) ?? []), row]);
            }
            return {
                date,
                categories: [...byCategory.entries()].map(([category, rows]) => ({
                    category,
                    items: rows.length,
                    pending: rows.filter((r) => r.order_status === 'pending').length,
                    ordered: rows.filter((r) => r.order_status === 'ordered').length,
                    not_required: rows.filter((r) => r.order_status === 'not_required').length,
                    issues: rows
                        .filter((r) => r.order_status === 'issue')
                        .map((r) => ({ order_task_id: r.order_task_id, product: r.item?.product_name ?? 'Item', note: r.comment_reason })),
                    to_order: rows
                        .filter((r) => r.order_status === 'pending' && (r.stock_status === 'low' || r.stock_status === 'out_of_stock'))
                        .slice(0, 25)
                        .map((r) => ({
                            order_task_id: r.order_task_id,
                            product: r.item?.product_name ?? 'Item',
                            qty: r.final_qty ?? r.suggested_qty,
                            unit: r.item?.unit ?? null,
                            stock: r.stock_status,
                        })),
                })),
            };
        },
    },
    {
        name: 'get_sales_entries',
        area: 'sales',
        description: "Sales Entries staff submitted from their shift docket, by status: 'pending' (waiting for the owner's approval, the default) or 'rejected' (sent back for correction). Gives each entry's shift_id and each clerk's shift_sale_id, cash, EFTPOS and whether the cash was flagged as not matching the safe drop — the ids the sales change tools take.",
        parameters: {
            type: 'object',
            properties: { status: { type: 'string', enum: ['pending', 'rejected'], description: 'Default pending.' } },
        },
        async run(ctx, args) {
            const status = args.status === 'rejected' ? 'rejected' : 'pending';
            const { data, error } = await ctx.admin
                .from('ShiftSale')
                .select('shift_sale_id, shift_id, trading_date, operator_label, cash_sales, eftpos_sales, variance_flagged, drawer_variance, rejection_reason, submitted_at')
                .eq('business_id', ctx.actor.business_id)
                .not('shift_id', 'is', null)
                .eq('approval_status', status)
                .order('trading_date', { ascending: false })
                .limit(200);
            if (error) fail('sales entries', error);
            const byShift = new Map<string, any[]>();
            for (const r of data ?? []) byShift.set(r.shift_id, [...(byShift.get(r.shift_id) ?? []), r]);
            return {
                status,
                currency: 'AUD',
                entries: [...byShift.entries()].map(([shift_id, rows]) => ({
                    shift_id,
                    trading_date: rows[0].trading_date,
                    reason_sent_back: status === 'rejected' ? rows[0].rejection_reason ?? null : undefined,
                    clerks: rows.map((r) => ({
                        shift_sale_id: r.shift_sale_id,
                        clerk: r.operator_label ?? 'Clerk',
                        cash_sales: Number(r.cash_sales) || 0,
                        eftpos_sales: Number(r.eftpos_sales) || 0,
                        cash_mismatch_flagged: !!r.variance_flagged,
                        drawer_difference: r.drawer_variance == null ? null : Number(r.drawer_variance),
                    })),
                })),
            };
        },
    },
    {
        name: 'get_sales_summary',
        area: 'sales',
        description: 'Takings per trading day from saved shift dockets: nett, cash and EFTPOS sales, and any flagged cash variances. Default: the last 7 days.',
        parameters: {
            type: 'object',
            properties: { from: dateParam('First trading day.'), to: dateParam('Last trading day, inclusive.') },
        },
        async run(ctx, args) {
            const { from, to } = argRange(
                { from: args.from ?? addDaysToDate(ctx.today, -6), to: args.to ?? ctx.today },
                ctx.today,
                7
            );
            const { data, error } = await approvedSalesQuery(() => ctx.admin
                .from('ShiftSale')
                .select('trading_date, nett_sales, cash_sales, eftpos_sales, variance_flagged')
                .eq('business_id', ctx.actor.business_id)
                .gte('trading_date', from)
                .lte('trading_date', to)
                .order('trading_date', { ascending: true }));
            if (error) fail('sales', error);

            const days = new Map<string, { shifts: number; nett: number; cash: number; eftpos: number; flagged: number }>();
            for (const s of data ?? []) {
                const d = days.get(s.trading_date) ?? { shifts: 0, nett: 0, cash: 0, eftpos: 0, flagged: 0 };
                d.shifts += 1;
                d.nett += Number(s.nett_sales) || 0;
                d.cash += Number(s.cash_sales) || 0;
                d.eftpos += Number(s.eftpos_sales) || 0;
                if (s.variance_flagged) d.flagged += 1;
                days.set(s.trading_date, d);
            }
            const round = (n: number) => Math.round(n * 100) / 100;
            const list = [...days.entries()].map(([date, d]) => ({
                date,
                shifts: d.shifts,
                nett_sales: round(d.nett),
                cash_sales: round(d.cash),
                eftpos_sales: round(d.eftpos),
                flagged_variances: d.flagged,
            }));
            return {
                from,
                to,
                currency: 'AUD',
                days: list,
                total_nett_sales: round(list.reduce((sum, d) => sum + d.nett_sales, 0)),
            };
        },
    },
];

const ALL_MODULES_ON = normaliseAssistantModules({});

/** The tools this person may use, in OpenAI/OpenRouter function format: look-ups, then changes. */
export function toolsFor(actor: AuthUser, modules: AssistantModules = ALL_MODULES_ON) {
    const lookups = TOOLS.filter((t) => canUseArea(actor, t.area, modules));
    const changes = ACTIONS.filter((a) => canUseArea(actor, a.area, modules, a.need));
    return [...lookups, ...changes].map((t) => ({
        type: 'function' as const,
        function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
}

/**
 * Look-up tools only, for the ChatGPT connector (lib/mcp, Phase 1). Same
 * checks as toolsFor; change actions are never included, whatever the level.
 */
export function lookupToolsFor(actor: AuthUser, modules: AssistantModules = ALL_MODULES_ON) {
    return TOOLS.filter((t) => canUseArea(actor, t.area, modules)).map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
    }));
}

/** Is `name` one of the read-only look-ups (not a change action)? */
export function isLookupTool(name: string): boolean {
    return TOOLS.some((t) => t.name === name);
}

/** The area a look-up reads, so a refusal can name it. Null for anything else. */
export function lookupToolArea(name: string): AssistantArea | null {
    return TOOLS.find((t) => t.name === name)?.area ?? null;
}

/** Names only, for tests and the system prompt. */
export function toolNamesFor(actor: AuthUser, modules: AssistantModules = ALL_MODULES_ON): string[] {
    return toolsFor(actor, modules).map((t) => t.function.name);
}

const NOT_ON_WHATSAPP = 'This is not available on WhatsApp. The owner can change that in Settings → WhatsApp Assistant.';

/**
 * Run one tool call. Re-checks the area and the owner's level: the model may
 * name a tool it was not offered, and that must be refused here, not trusted.
 *
 * A change tool never changes anything here. It is PROPOSED: checked, stored
 * as the one change waiting for YES, and reported back so the reply asks the
 * owner to confirm. lib/whatsapp/handle-message runs it on YES.
 */
export async function runTool(ctx: ToolContext, name: string, args: Record<string, any>): Promise<unknown> {
    const action = findAction(name);
    if (action) {
        if (!canUseArea(ctx.actor, action.area, ctx.modules, action.need)) return { error: NOT_ON_WHATSAPP };
        if (!ctx.phone || !ctx.turn) return { error: 'Changes cannot be made from here.' };
        if (ctx.turn.proposal) {
            return { error: 'One change at a time. Ask the owner to confirm the change already proposed first.' };
        }
        try {
            const proposal = await action.propose(ctx, args ?? {});
            if (!proposal.ok) return { error: proposal.error };
            const stored = await createPending(ctx.admin, {
                business_id: ctx.actor.business_id,
                user_id: ctx.actor.user_id,
                phone: ctx.phone,
                action: action.name,
                args: proposal.args,
                summary: proposal.summary,
            });
            if (!stored) return { error: 'Could not prepare that change. Please try again.' };
            ctx.turn.proposal = { action_id: stored.action_id, summary: proposal.summary };
            return {
                status: 'awaiting_confirmation',
                confirmation: proposal.summary,
                note: 'Nothing has changed yet. The owner will be asked to reply YES to confirm.',
            };
        } catch (err: any) {
            console.error(`[whatsapp-tools] propose ${name}:`, err?.message ?? err);
            return { error: 'Could not prepare that change. Please try again.' };
        }
    }

    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) return { error: `Unknown tool ${name}.` };
    if (!canUseArea(ctx.actor, tool.area, ctx.modules)) return { error: NOT_ON_WHATSAPP };
    try {
        return await tool.run(ctx, args ?? {});
    } catch (err: any) {
        return { error: err?.message || 'That lookup failed.' };
    }
}
