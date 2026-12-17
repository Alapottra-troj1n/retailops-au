import { SupabaseClient } from '@supabase/supabase-js';
import { ChecklistTemplateItem, ShiftChecklistItem, ShiftChecklistItemInsert, ShiftChecklistItemStatus, ShiftTaskAttachSource, ShopTask } from '@/types/database';
import { createNotification } from '@/lib/notifications';
import { validateOrderCompletion, fetchOrderReports, categoryOrdersOnDate } from './order-guide-engine';
import { getBusinessTimezone } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';
import { businessNow, hasShiftStarted, normalizeLocalTimestamp } from '@/lib/business-time';
import {
    blocksClockOut,
    carriesOverOnto,
    describeDueTime,
    monthlyOccurrence,
    monthlyOccurrenceForShift,
    parseDueTimes,
    parseMonthlyWindow,
    REMIND_EVERY_DEFAULT_MINUTES,
    shiftCopyKey,
    timedOccurrencesForShift,
    type ShiftSpan,
    type TaskOccurrence,
} from '@/lib/scheduled-tasks';

/**
 * Core engine for the Shift Checklist System
 */

function getWeekNumber(d: Date) {
    const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const dayNum = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((date.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
    return weekNo;
}

function isTargetDayOfMonth(date: Date, targetDayStr: string): boolean {
    const targetDay = parseInt(targetDayStr, 10);
    const actualDay = date.getUTCDate();
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const totalDaysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    
    if (targetDay >= totalDaysInMonth) {
        return actualDay === totalDaysInMonth;
    }
    return actualDay === targetDay;
}

function getWeekNumberSundayStart(d: Date) {
    const shifted = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
    return getWeekNumber(shifted);
}

export function extractScheduleDay(template: { selected_categories?: string[] | null; description?: string | null } | null | undefined): string {
    if (!template) return "1";
    if (template.selected_categories && template.selected_categories.length > 0) {
        const first = template.selected_categories[0];
        if (first && !first.includes('-')) {
            return first;
        }
    }
    if (template.description) {
        const match = template.description.match(/\[schedule:([0-9]+)\]/);
        if (match) return match[1];
    }
    return "1";
}

// ============================================================================
// Which template tasks a shift should have
// ============================================================================
//
// One set of rules, used by shift creation (copyTemplateTasksToShift) and by
// re-sync after the shift changes (resyncShiftTasks), so the two can never
// disagree. A shift's template tasks depend on three things:
//   - its TYPE      -> the templates mapped to it in ShiftTypeTemplateDefault
//   - its DATE      -> weekly / fortnightly / monthly templates run on set days
//   - its EMPLOYEE  -> order categories restricted to manager / owner roles

/** Does a template's schedule include this date? Daily-style categories always do. */
export function templateRunsOnDate(
    template: { category?: string | null; selected_categories?: string[] | null; description?: string | null },
    shiftDate: string
): boolean {
    const dateStr = shiftDate.includes('T') ? shiftDate.split('T')[0] : shiftDate;
    const date = new Date(dateStr);
    const dayOfWeek = date.getUTCDay(); // 0 = Sunday
    const scheduleDay = extractScheduleDay(template);

    if (template.category === 'weekly') {
        return dayOfWeek === parseInt(scheduleDay, 10);
    }
    if (template.category === 'fortnightly') {
        const targetDayOfWeek = parseInt(scheduleDay, 10);
        const weekNo = (targetDayOfWeek === 0) ? getWeekNumberSundayStart(date) : getWeekNumber(date);
        return dayOfWeek === targetDayOfWeek && weekNo % 2 === 1;
    }
    if (template.category === 'monthly') {
        return isTargetDayOfMonth(date, scheduleDay);
    }
    return true;
}

/** May someone with this role do an order category's task? */
export function roleMayOrderCategory(empRole: string | null | undefined, responsibleRole: string | null | undefined): boolean {
    const role = empRole || 'employee';
    const needed = responsibleRole ?? 'employee';
    if (needed === 'owner') return role === 'owner';
    if (needed === 'manager') return role === 'owner' || role === 'manager';
    return true;
}

/**
 * How re-sync reads a task's origin. NULL is a legacy row (see migration 040).
 *
 * A NULL row with a template is read as 'manual' — the same value migration
 * 040's backfill gave such rows — and never as 'type_default'. Code that
 * predates attach_source keeps writing NULL until it is replaced, and those
 * rows include templates applied by hand; reading them as type defaults would
 * let re-sync delete them the moment the shift's type no longer maps to that
 * template. 'manual' tasks are never removed by re-sync, so this errs on the
 * side of keeping work.
 */
export function effectiveAttachSource(item: { attach_source?: ShiftTaskAttachSource | null; source_template_id?: string | null }): ShiftTaskAttachSource {
    if (item.attach_source) return item.attach_source;
    return item.source_template_id ? 'manual' : 'adhoc';
}

/**
 * Identity of a template task on a shift, so "already there" and "no longer
 * wanted" can be decided without comparing text. Order tasks are one per
 * category; other template tasks are one per template item.
 */
export function shiftTaskKey(item: { order_category_id?: string | null; source_item_id?: string | null; occurrence_key?: string | null }): string | null {
    if (item.order_category_id) return `cat:${item.order_category_id}`;
    // A timed or monthly task is one copy per occurrence (migration 069):
    // the start-of-day and the 12:00 fridge check are two tasks on one shift.
    if (item.source_item_id) return item.occurrence_key ? `item:${item.source_item_id}@${item.occurrence_key}` : `item:${item.source_item_id}`;
    return null;
}

/** The ChecklistTemplateItem fields the task rules read. */
export type TemplateItemRow = Pick<ChecklistTemplateItem, 'item_id' | 'template_id' | 'task_text' | 'instructions' | 'is_required' | 'sort_order'>
    & Partial<Pick<ChecklistTemplateItem, 'is_active' | 'proof_image_required' | 'item_type' | 'compliance_template_id' | 'due_times' | 'remind_every_minutes'>>;

/** A Monthly template's deadline window (migration 069). All null = an old-style Monthly template. */
type WindowFields = { window_start_day?: number | null; window_due_day?: number | null; window_due_time?: string | null };
type TemplateRow = { template_id: string; category?: string | null; description?: string | null; selected_categories?: string[] | null; is_active?: boolean | null } & WindowFields;
type CategoryRow = { category_id: string; category_name: string; responsible_role?: string | null; order_days?: string[] | null };

/** Switched-off templates (ChecklistTemplate.is_active = false) give no tasks. */
function isTemplateActive(t: { is_active?: boolean | null } | null | undefined): boolean {
    return !!t && t.is_active !== false;
}

/** The default wording of an order category's task (the ordering templates' own default). */
export function defaultOrderTaskText(categoryName: string): string {
    return `Order ${categoryName}`;
}
export function defaultOrderTaskInstructions(categoryName: string, categoryId: string): string {
    return `Complete product order checklist tasks for ${categoryName}. [category_id:${categoryId}]`;
}
type ExistingTaskRow = Pick<ShiftChecklistItem, 'checklist_item_id' | 'shift_id' | 'status' | 'task_text' | 'sort_order' | 'source_template_id' | 'source_item_id' | 'proof_image_url'>
    & Pick<ShiftChecklistItem, 'order_category_id' | 'attach_source' | 'compliance_submission_id' | 'occurrence_key'>;
type ShiftRow = {
    shift_id: string;
    shift_type: string | null;
    shift_date: string;
    start_time: string | null;
    end_time?: string | null;
    employee_id: string | null;
    Employee: { role?: string | null; user_id?: string | null } | null;
};

export interface TaskTemplateInput extends WindowFields {
    template_id: string;
    category?: string | null;
    description?: string | null;
    selected_categories?: string[] | null;
    /** type_default templates obey their schedule; manual ones were chosen for this shift. */
    source: 'type_default' | 'manual';
}

/** A pending monthly ShopTask from an earlier period that is carried over (migration 069). */
export interface CarryOverTask {
    source_item_id: string;
    source_template_id: string | null;
    kind: 'timed' | 'monthly';
    period_key: string;
    occurrence_key: string;
    opens_local: string;
    due_local: string;
    overdue_local: string;
    status: string;
}

/**
 * What a shift needs to receive timed and monthly-window tasks (migration 069):
 * its own times, the same-date shifts that carry each template (to find the
 * day's opening), and unfinished monthly tasks that carry over.
 */
export interface ScheduleContext {
    shift: ShiftSpan;
    dayShiftsForTemplate: Record<string, ShiftSpan[]>;
    carryOver: CarryOverTask[];
}

/**
 * A task the builder wants on a shift. `occurrence` is set on timed and
 * monthly-window tasks: linkShopTasks turns it into the shared ShopTask and
 * drops it before the row is written.
 */
export type PlannedTask = ShiftChecklistItemInsert & { occurrence?: TaskOccurrence };

/**
 * The template tasks a shift should carry, in display order. Pure: callers load
 * the rows. `sort_order` starts at 0 and is re-based by the caller.
 */
export function buildTemplateTasks(input: {
    shiftId: string;
    businessId: string;
    shiftDate: string;
    empRole: string | null;
    templates: TaskTemplateInput[];
    templateItems: TemplateItemRow[];
    categories: CategoryRow[];
    /**
     * Needed for timed tasks and monthly-window templates (migration 069).
     * Without it those are left out; every other task is built as before.
     */
    schedule?: ScheduleContext | null;
}): PlannedTask[] {
    const { shiftId, businessId, shiftDate, empRole, templates, templateItems, categories, schedule } = input;
    const order = templates.map(t => t.template_id);
    const out: PlannedTask[] = [];
    let sort = 0;

    const windowOf = (t: TaskTemplateInput) => (t.category === 'monthly' ? parseMonthlyWindow(t) : null);

    // 1. General templates: copy their active items. A Monthly template with a
    //    window runs on every shift in the window instead of on one day.
    const general = templates.filter(t => t.category !== 'ordering')
        .filter(t => {
            if (t.source === 'manual') return true;
            const w = windowOf(t);
            if (w) return !!schedule && !!monthlyOccurrenceForShift(w, schedule.shift);
            return templateRunsOnDate(t, shiftDate);
        });
    const generalById = new Map(general.map(t => [t.template_id, t]));
    const items = templateItems
        .filter(i => generalById.has(i.template_id) && i.is_active !== false)
        .sort((a, b) => {
            const byTemplate = order.indexOf(a.template_id) - order.indexOf(b.template_id);
            return byTemplate !== 0 ? byTemplate : (a.sort_order ?? 0) - (b.sort_order ?? 0);
        });
    const rowFor = (item: TemplateItemRow, source: 'type_default' | 'manual'): ShiftChecklistItemInsert => ({
        shift_id: shiftId,
        business_id: businessId,
        task_text: item.task_text,
        instructions: item.instructions,
        is_required: item.is_required,
        proof_image_required: item.proof_image_required || false,
        sort_order: sort++,
        status: 'pending',
        reason: null,
        completed_by: null,
        completed_at: null,
        source_template_id: item.template_id,
        source_item_id: item.item_id,
        item_type: item.item_type || 'task',
        compliance_template_id: item.compliance_template_id || null,
        attach_source: source,
    });
    const withOccurrence = (row: ShiftChecklistItemInsert, occ: TaskOccurrence): PlannedTask =>
        ({ ...row, occurrence_key: shiftCopyKey(occ), occurrence: occ });

    for (const item of items) {
        const t = generalById.get(item.template_id)!;
        const w = windowOf(t);
        const dueTimes = parseDueTimes(item.due_times);
        if (w) {
            // Monthly deadline task: one shared task for the month.
            if (!schedule) continue;
            const occ = t.source === 'manual' ? monthlyOccurrence(w, shiftDate.slice(0, 10)) : monthlyOccurrenceForShift(w, schedule.shift);
            if (occ) out.push(withOccurrence(rowFor(item, t.source), occ));
        } else if (dueTimes.length > 0) {
            // Timed task: one copy per due time the shift is working at.
            if (!schedule) continue;
            for (const occ of timedOccurrencesForShift(dueTimes, schedule.shift, schedule.dayShiftsForTemplate[item.template_id] ?? [])) {
                out.push(withOccurrence(rowFor(item, t.source), occ));
            }
        } else {
            out.push(rowFor(item, t.source));
        }
    }

    // 1b. Unfinished monthly tasks carried over from an earlier window, onto
    //     shifts whose type (or a manual attachment) still brings the template.
    if (schedule) {
        const sourceOf = new Map(templates.map(t => [t.template_id, t.source]));
        for (const c of schedule.carryOver) {
            const source = c.source_template_id ? sourceOf.get(c.source_template_id) : undefined;
            const item = templateItems.find(i => i.item_id === c.source_item_id && i.is_active !== false);
            if (!source || !item || !carriesOverOnto(c, schedule.shift)) continue;
            const occ: TaskOccurrence = { kind: c.kind, occurrence_key: c.occurrence_key, period_key: c.period_key, opens_local: c.opens_local, due_local: c.due_local, overdue_local: c.overdue_local };
            if (out.some(o => o.source_item_id === item.item_id && o.occurrence_key === shiftCopyKey(occ))) continue;
            out.push(withOccurrence(rowFor(item, source), occ));
        }
    }

    // 2. Ordering templates: one task per order category the employee may do,
    //    on the category's order days only (the order guide's own rule).
    const seenCategories = new Set<string>();
    for (const t of templates.filter(t => t.category === 'ordering')) {
        const selected = t.selected_categories || [];
        const cats = selected.length > 0 ? categories.filter(c => selected.includes(c.category_id)) : categories;
        for (const cat of cats) {
            if (seenCategories.has(cat.category_id)) continue;
            if (!roleMayOrderCategory(empRole, cat.responsible_role)) continue;
            if (!categoryOrdersOnDate(cat, shiftDate)) continue;
            seenCategories.add(cat.category_id);

            const customItem = templateItems.find(i =>
                i.template_id === t.template_id &&
                i.is_active !== false &&
                i.instructions?.includes(`[category_id:${cat.category_id}]`)
            );
            // Keep exactly one clean category tag: it is what the "Go to Orders"
            // link and migration backfills read.
            const baseInstructions = customItem
                ? String(customItem.instructions || '').replace(/\s*\[category_id:[^\]]+\]\s*/g, ' ').trim()
                : `Complete product order checklist tasks for ${cat.category_name}.`;

            out.push({
                shift_id: shiftId,
                business_id: businessId,
                task_text: customItem ? customItem.task_text : `Order ${cat.category_name}`,
                instructions: `${baseInstructions} [category_id:${cat.category_id}]`,
                is_required: customItem ? customItem.is_required : true,
                proof_image_required: customItem ? !!customItem.proof_image_required : false,
                sort_order: sort++,
                status: 'pending',
                reason: null,
                completed_by: null,
                completed_at: null,
                source_template_id: t.template_id,
                source_item_id: customItem ? customItem.item_id : null,
                // The durable task -> category link (migration 002).
                order_category_id: cat.category_id,
                attach_source: t.source,
            });
        }
    }

    return out;
}

// ============================================================================
// Shared tasks: timed checks and monthly deadline tasks (migration 069)
// ============================================================================

type ScheduleShift = ShiftSpan & { shift_type: string | null };

/** Do these templates need a ScheduleContext at all? Only when one has due times or a monthly window. */
function needsSchedule(templates: TaskTemplateInput[] | TemplateRow[], templateItems: TemplateItemRow[]): boolean {
    return templateItems.some(i => parseDueTimes(i.due_times).length > 0)
        || (templates as TemplateRow[]).some(t => t.category === 'monthly' && !!parseMonthlyWindow(t));
}

/**
 * Loads what timed and monthly-window tasks need for each shift: the
 * same-date shifts carrying each template (for the day's opening) and the
 * unfinished monthly tasks that carry over. Returns null — and reads nothing —
 * when no template uses either, so every other shift is built as before.
 */
export async function loadScheduleContexts(input: {
    supabase: SupabaseClient;
    businessId: string;
    shifts: ScheduleShift[];
    templates: TemplateRow[];
    templateItems: TemplateItemRow[];
    /** shift type → mapped template ids. Read here when not given. */
    mappedByType?: Map<string, string[]> | null;
    /** Templates attached by hand per shift, which also count as "carrying" them. */
    manualByShift?: Record<string, string[]>;
}): Promise<Map<string, ScheduleContext> | null> {
    const { supabase, businessId, shifts, templates, templateItems } = input;
    if (shifts.length === 0 || !needsSchedule(templates, templateItems)) return null;

    const startOfDayTemplates = new Set(
        templateItems.filter(i => parseDueTimes(i.due_times).some(d => d.type === 'shift_start')).map(i => i.template_id)
    );
    const windowed = templates.filter(t => t.category === 'monthly' && !!parseMonthlyWindow(t)).map(t => t.template_id);

    let mappedByType = input.mappedByType ?? null;
    if (!mappedByType && startOfDayTemplates.size > 0) {
        const { data, error } = await supabase
            .from('ShiftTypeTemplateDefault')
            .select('shift_type, template_id')
            .eq('business_id', businessId);
        if (error) throw error;
        mappedByType = new Map();
        for (const m of data || []) {
            const type = String(m.shift_type).toLowerCase();
            mappedByType.set(type, [...(mappedByType.get(type) || []), m.template_id]);
        }
    }

    // Same-date shifts, for the day's opening. Only when a task is due at the start of the day.
    let sameDates: ScheduleShift[] = [];
    if (startOfDayTemplates.size > 0) {
        const dates = Array.from(new Set(shifts.map(s => s.shift_date.slice(0, 10))));
        const { data, error } = await supabase
            .from('Shift')
            .select('shift_id, shift_type, shift_date, start_time, end_time')
            .eq('business_id', businessId)
            .in('shift_date', dates);
        if (error) throw error;
        sameDates = (data || []) as ScheduleShift[];
    }

    // Unfinished monthly tasks, read with the admin client (ShopTask has no write
    // policies, and reads are the same business either way).
    let carry: CarryOverTask[] = [];
    if (windowed.length > 0) {
        const { data, error } = await createAdminClient()
            .from('ShopTask')
            .select('source_item_id, source_template_id, kind, period_key, occurrence_key, opens_local, due_local, overdue_local, status')
            .eq('business_id', businessId)
            .eq('kind', 'monthly')
            .eq('status', 'pending')
            .in('source_template_id', windowed);
        if (error) throw error;
        carry = (data || []) as CarryOverTask[];
    }

    const carries = (s: ScheduleShift, templateId: string) =>
        (mappedByType?.get(String(s.shift_type || '').toLowerCase()) || []).includes(templateId)
        || (input.manualByShift?.[s.shift_id] || []).includes(templateId);

    const out = new Map<string, ScheduleContext>();
    for (const shift of shifts) {
        const date = shift.shift_date.slice(0, 10);
        const dayShiftsForTemplate: Record<string, ShiftSpan[]> = {};
        for (const tid of startOfDayTemplates) {
            // The shift's own current values win over what the database had.
            const others = sameDates.filter(o => o.shift_id !== shift.shift_id && o.shift_date.slice(0, 10) === date && carries(o, tid));
            dayShiftsForTemplate[tid] = [shift, ...others];
        }
        out.set(shift.shift_id, { shift, dayShiftsForTemplate, carryOver: carry });
    }
    return out;
}

const shopKey = (itemId: string, o: { period_key: string; occurrence_key: string }) => `${itemId}|${o.period_key}|${o.occurrence_key}`;

/**
 * Turns planned rows into rows ready to insert. Timed and monthly-window
 * tasks get their shared ShopTask — created if this is the first shift to
 * need it, otherwise reused — and take its current status, so a shift added
 * after Alex ticked the 12:00 check shows it done. Every other row passes
 * through unchanged. Pending shared tasks follow template edits and a moved
 * opening time.
 */
export async function linkShopTasks(
    businessId: string,
    planned: PlannedTask[],
    templateItems: TemplateItemRow[],
    /**
     * Wanted tasks the shifts already have: not inserted again, but their
     * pending shared task still follows the template and a moved opening.
     */
    alreadyThere: PlannedTask[] = [],
): Promise<ShiftChecklistItemInsert[]> {
    const strip = (p: PlannedTask): ShiftChecklistItemInsert => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { occurrence, ...row } = p;
        return row;
    };
    const scheduled = [...planned, ...alreadyThere].filter(p => p.occurrence && p.source_item_id);
    if (scheduled.length === 0) return planned.map(strip);

    const admin = createAdminClient();
    const wanted = new Map<string, Record<string, unknown>>();
    for (const p of scheduled) {
        const o = p.occurrence!;
        const key = shopKey(p.source_item_id!, o);
        if (wanted.has(key)) continue;
        const item = templateItems.find(i => i.item_id === p.source_item_id);
        wanted.set(key, {
            business_id: businessId,
            source_item_id: p.source_item_id,
            source_template_id: p.source_template_id ?? null,
            task_text: p.task_text,
            kind: o.kind,
            period_key: o.period_key,
            occurrence_key: o.occurrence_key,
            opens_local: o.opens_local,
            due_local: o.due_local,
            overdue_local: o.overdue_local,
            is_required: !!p.is_required,
            remind_every_minutes: item?.remind_every_minutes ?? REMIND_EVERY_DEFAULT_MINUTES,
        });
    }

    const itemIds = Array.from(new Set(scheduled.map(p => p.source_item_id!)));
    const periods = Array.from(new Set(scheduled.map(p => p.occurrence!.period_key)));
    const load = async () => {
        const { data, error } = await admin
            .from('ShopTask')
            .select('*')
            .eq('business_id', businessId)
            .in('source_item_id', itemIds)
            .in('period_key', periods);
        if (error) throw error;
        return new Map(((data || []) as ShopTask[]).map(r => [shopKey(r.source_item_id, r), r]));
    };

    let have = await load();
    const missing = Array.from(wanted.entries()).filter(([k]) => !have.has(k)).map(([, v]) => v);
    if (missing.length > 0) {
        // Two shifts saved at once both see "missing": the unique key keeps one.
        const { error } = await admin
            .from('ShopTask')
            .upsert(missing, { onConflict: 'business_id,source_item_id,period_key,occurrence_key', ignoreDuplicates: true });
        if (error) throw error;
        have = await load();
    }

    // A pending shared task follows its template and the day's opening.
    const FOLLOW = ['task_text', 'is_required', 'remind_every_minutes', 'opens_local', 'due_local', 'overdue_local'] as const;
    const same = (a: unknown, b: unknown, f: string) =>
        f.endsWith('_local') ? normalizeLocalTimestamp(String(a)) === normalizeLocalTimestamp(String(b)) : a === b;
    for (const [key, w] of wanted) {
        const r = have.get(key);
        if (!r || r.status !== 'pending') continue;
        const patch: Record<string, unknown> = {};
        for (const f of FOLLOW) if (!same(r[f], w[f], f)) patch[f] = w[f];
        if (Object.keys(patch).length === 0) continue;
        const { error } = await admin
            .from('ShopTask')
            .update({ ...patch, updated_at: new Date().toISOString() })
            .eq('shop_task_id', r.shop_task_id)
            .eq('status', 'pending');
        if (error) throw error;
        Object.assign(r, patch);
    }

    return planned.map(p => {
        const row = strip(p);
        if (!p.occurrence || !p.source_item_id) return row;
        const r = have.get(shopKey(p.source_item_id, p.occurrence));
        if (!r) throw new Error(`[ChecklistEngine] Shared task missing for ${p.source_item_id} ${p.occurrence.period_key} ${p.occurrence.occurrence_key}`);
        return {
            ...row,
            shop_task_id: r.shop_task_id,
            status: r.status,
            reason: r.reason ?? null,
            completed_by: r.completed_by ?? null,
            completed_at: r.completed_at ?? null,
        };
    });
}

/**
 * Copies the default template tasks for a shift's type onto a new shift.
 * The tasks are a snapshot; resyncShiftTasks brings them back in line when the
 * shift or the type's templates change later.
 */
export async function copyTemplateTasksToShift(
    shiftId: string,
    shiftType: string,
    businessId: string,
    supabase: SupabaseClient
) {
    try {
        const { data: mappings, error: mapError } = await supabase
            .from('ShiftTypeTemplateDefault')
            .select('template_id')
            .eq('business_id', businessId)
            .eq('shift_type', shiftType.toLowerCase());

        if (mapError) throw mapError;
        if (!mappings || mappings.length === 0) return;

        const templateIds = mappings.map(m => m.template_id);

        // '*': also the monthly window (migration 069) where it exists.
        const { data: templates, error: templatesError } = await supabase
            .from('ChecklistTemplate')
            .select('*')
            .eq('business_id', businessId)
            .in('template_id', templateIds);

        if (templatesError || !templates) {
            console.error(`[ChecklistEngine] Failed to fetch templates:`, templatesError);
            return;
        }
        if (!(templates as TemplateRow[]).some(isTemplateActive)) return;

        const { data: shift, error: shiftError } = await supabase
            .from('Shift')
            .select(`
                shift_date, start_time, end_time, employee_id,
                Employee:employee_id(
                    employee_id, first_name, last_name, role, user_id
                )
            `)
            .eq('shift_id', shiftId)
            .single();

        if (shiftError || !shift) {
            console.error(`[ChecklistEngine] Shift ${shiftId} not found:`, shiftError);
            return;
        }

        let employee = (shift as unknown as { Employee?: { role?: string | null; user_id?: string | null } | null }).Employee;
        // Employee rows are hidden from custom-role / supervisor sessions by RLS.
        // Without this, their shifts would be built as for a plain employee and
        // miss manager-only order tasks.
        if (!employee && shift.employee_id) {
            const { data } = await createAdminClient()
                .from('Employee')
                .select('role, user_id')
                .eq('business_id', businessId)
                .eq('employee_id', shift.employee_id)
                .maybeSingle();
            employee = data;
        }
        let userRole: string | null = null;
        if (employee?.user_id) {
            const { data: userData } = await supabase
                .from('User')
                .select('role')
                .eq('user_id', employee.user_id)
                .maybeSingle();
            userRole = userData?.role ?? null;
        }

        const { data: templateItems, error: itemsError } = await supabase
            .from('ChecklistTemplateItem')
            .select('*')
            .in('template_id', (templates as TemplateRow[]).map(t => t.template_id))
            .eq('is_active', true);
        if (itemsError) throw itemsError;

        let categories: CategoryRow[] = [];
        if (templates.some((t: TemplateRow) => t.category === 'ordering')) {
            const { data, error: categoriesError } = await supabase
                .from('OrderCategory')
                .select('category_id, category_name, responsible_role, order_days')
                .eq('business_id', businessId)
                .eq('is_active', true)
                .eq('is_archived', false);
            if (categoriesError) throw categoriesError;
            categories = data || [];
        }

        // Keep mapping order: it is the order the owner set the templates in.
        const ordered = templateIds
            .map(id => (templates as TemplateRow[]).find(t => t.template_id === id))
            .filter((t): t is TemplateRow => isTemplateActive(t))
            .map(t => ({ ...t, source: 'type_default' as const }));

        // Timed and monthly-window tasks need the shift's times (migration 069).
        const timed = shift as unknown as { start_time?: string | null; end_time?: string | null };
        const contexts = await loadScheduleContexts({
            supabase,
            businessId,
            shifts: [{ shift_id: shiftId, shift_type: shiftType, shift_date: String(shift.shift_date), start_time: timed.start_time ?? null, end_time: timed.end_time ?? null }],
            templates: ordered,
            templateItems: templateItems || [],
        });

        const wanted = buildTemplateTasks({
            shiftId,
            businessId,
            shiftDate: shift.shift_date,
            empRole: userRole || employee?.role || 'employee',
            templates: ordered,
            templateItems: templateItems || [],
            categories,
            schedule: contexts?.get(shiftId) ?? null,
        });
        if (wanted.length === 0) return;

        // Never add a task the shift already has (a retried create, or a task
        // someone attached in between). '*' includes occurrence_key where it exists.
        const { data: existing } = await supabase
            .from('ShiftChecklistItem')
            .select('*')
            .eq('shift_id', shiftId);
        const existingKeys = new Set((existing || []).map(e => shiftTaskKey(e)).filter(Boolean));
        const existingTexts = new Set((existing || []).map(e => e.task_text));
        const base = (existing || []).reduce((max, e) => Math.max(max, e.sort_order ?? 0), -1) + 1;
        const newItems = wanted
            .filter(w => {
                const key = shiftTaskKey(w);
                if (key && existingKeys.has(key)) return false;
                return !(w.order_category_id && existingTexts.has(w.task_text));
            })
            .map((w, index) => ({ ...w, sort_order: base + index }));
        if (newItems.length === 0) return;

        const rows = await linkShopTasks(businessId, newItems, templateItems || []);
        const { error: insertError } = await supabase
            .from('ShiftChecklistItem')
            .insert(rows)
            .select();

        if (insertError) throw insertError;
    } catch (err) {
        console.error('[ChecklistEngine] Failed to copy template tasks:', err);
        throw err;
    }
}

export interface ShiftTaskSyncResult {
    added: number;
    removed: number;
    /** Shifts left alone because they have already started. */
    skippedStarted: string[];
    perShift: Record<string, { added: number; removed: number }>;
}

export interface ShiftTaskSyncOptions {
    /** Default true: leave shifts that have started alone. */
    skipStarted?: boolean;
    /** Extra templates to treat as attached by hand, per shift (used by copy). */
    manualTemplateIds?: Record<string, string[]>;
    /**
     * Client for reading the assignee's role. Defaults to the admin client:
     * Employee rows are only visible to owners/managers under RLS, so a
     * custom-role or supervisor session would otherwise see every assignee as
     * a plain employee and strip their manager-only order tasks.
     */
    lookupClient?: SupabaseClient;
    /**
     * Only add / remove tasks that come from these templates. Used when one
     * template (or order category) changed: the shifts it reaches are brought
     * in line for THAT template only, and nothing else on them moves — e.g. a
     * type mapping the owner chose not to apply yet stays unapplied.
     */
    onlyTemplateIds?: string[];
}

// ── Per-shift decisions a manager made by hand (ShiftTaskOverride, migration 040) ──

type TaskKeySource = {
    shift_id: string;
    attach_source?: ShiftTaskAttachSource | null;
    source_template_id?: string | null;
    source_item_id?: string | null;
    order_category_id?: string | null;
};

/**
 * A manager deleted template tasks from a shift: remember it, so a later
 * re-sync (new day, new person, "Update upcoming shifts", copy) does not put
 * them back. Hand-typed tasks need no record — re-sync never adds those.
 */
export async function rememberRemovedTasks(
    supabase: SupabaseClient,
    businessId: string,
    items: TaskKeySource[],
    userId?: string | null
) {
    const rows = items
        .filter(i => effectiveAttachSource(i) !== 'adhoc')
        .map(i => ({ shift_id: i.shift_id, key: shiftTaskKey(i) }))
        .filter((r): r is { shift_id: string; key: string } => Boolean(r.key))
        .map(r => ({ shift_id: r.shift_id, business_id: businessId, kind: 'removed_task', ref: r.key, created_by: userId ?? null }));
    if (rows.length === 0) return;
    const { error } = await supabase
        .from('ShiftTaskOverride')
        .upsert(rows, { onConflict: 'shift_id,kind,ref', ignoreDuplicates: true });
    if (error) console.error('[ChecklistEngine] Could not record removed tasks:', error);
}

/** A manager attached templates to one shift: keep them through re-syncs. */
export async function rememberAttachedTemplates(
    supabase: SupabaseClient,
    businessId: string,
    shiftId: string,
    templateIds: string[],
    restoredTaskKeys: string[] = [],
    userId?: string | null
) {
    if (templateIds.length > 0) {
        const { error } = await supabase
            .from('ShiftTaskOverride')
            .upsert(
                templateIds.map(ref => ({ shift_id: shiftId, business_id: businessId, kind: 'attached_template', ref, created_by: userId ?? null })),
                { onConflict: 'shift_id,kind,ref', ignoreDuplicates: true }
            );
        if (error) console.error('[ChecklistEngine] Could not record attached templates:', error);
    }
    // Attaching a template again brings back tasks removed from it earlier.
    if (restoredTaskKeys.length > 0) {
        await supabase
            .from('ShiftTaskOverride')
            .delete()
            .eq('business_id', businessId)
            .eq('shift_id', shiftId)
            .eq('kind', 'removed_task')
            .in('ref', restoredTaskKeys);
    }
}

/** A manager removed a whole template from one shift. */
export async function forgetAttachedTemplate(
    supabase: SupabaseClient,
    businessId: string,
    shiftId: string,
    templateId: string
) {
    await supabase
        .from('ShiftTaskOverride')
        .delete()
        .eq('business_id', businessId)
        .eq('shift_id', shiftId)
        .eq('kind', 'attached_template')
        .eq('ref', templateId);
}

/**
 * Inserts template tasks, tolerating ones that already exist. Two re-syncs of
 * the same shift can overlap (a quick second drag, "Update" pressed twice);
 * the unique indexes from migration 040 reject the second copy, and this
 * turns that into "already there" instead of failing the whole batch.
 * Returns how many rows were actually inserted.
 */
async function insertTasksIgnoringDuplicates(supabase: SupabaseClient, rows: ShiftChecklistItemInsert[]): Promise<number> {
    let inserted = 0;
    for (let n = 0; n < rows.length; n += 200) {
        const batch = rows.slice(n, n + 200);
        const { error } = await supabase.from('ShiftChecklistItem').insert(batch);
        if (!error) { inserted += batch.length; continue; }
        if (error.code !== '23505') throw error;
        for (const row of batch) {
            const { error: oneError } = await supabase.from('ShiftChecklistItem').insert(row);
            if (!oneError) inserted++;
            else if (oneError.code !== '23505') throw oneError;
        }
    }
    return inserted;
}

/**
 * Brings the template tasks on one or more shifts back in line with the
 * shift's current type, date and employee, and the type's current templates.
 *
 *   - adds template tasks the shift should have but doesn't;
 *   - removes PENDING template tasks it should no longer have;
 *   - never touches tasks that are done / not done / N/A, have proof or a
 *     compliance form attached, or were typed in by hand (adhoc);
 *   - keeps templates a manager attached to the shift by hand (manual), only
 *     re-applying their role rules, and never re-adds a task a manager
 *     deleted from the shift (ShiftTaskOverride);
 *   - leaves shifts that have already started alone, so nobody's list changes
 *     mid-shift.
 */
export async function resyncShiftTasks(
    shiftIds: string[],
    businessId: string,
    supabase: SupabaseClient,
    opts: ShiftTaskSyncOptions = {}
): Promise<ShiftTaskSyncResult> {
    const result: ShiftTaskSyncResult = { added: 0, removed: 0, skippedStarted: [], perShift: {} };
    const ids = Array.from(new Set(shiftIds.filter(Boolean)));
    if (ids.length === 0) return result;
    const skipStarted = opts.skipStarted !== false;
    const lookup = opts.lookupClient ?? createAdminClient();
    const only = opts.onlyTemplateIds ? new Set(opts.onlyTemplateIds) : null;
    const inScopeTemplate = (id: string | null | undefined) => !only || (!!id && only.has(id));

    let nowTs: string | null = null;
    if (skipStarted) {
        nowTs = businessNow(await getBusinessTimezone(businessId));
    }

    const { data: mappingRows, error: mapError } = await supabase
        .from('ShiftTypeTemplateDefault')
        .select('shift_type, template_id')
        .eq('business_id', businessId);
    if (mapError) throw mapError;
    const mappedByType = new Map<string, string[]>();
    for (const m of mappingRows || []) {
        const type = String(m.shift_type).toLowerCase();
        mappedByType.set(type, [...(mappedByType.get(type) || []), m.template_id]);
    }

    // Chunked: PostgREST caps a response at 1000 rows. 25 shifts keeps even a
    // task-heavy shift list well under it.
    const CHUNK = 25;
    for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);

        const { data: shifts, error: shiftError } = await supabase
            .from('Shift')
            .select('shift_id, shift_type, shift_date, start_time, end_time, employee_id')
            .eq('business_id', businessId)
            .in('shift_id', chunk);
        if (shiftError) throw shiftError;

        const live = ((shifts || []) as unknown as ShiftRow[]).filter(s => {
            if (nowTs && s.start_time && s.start_time <= nowTs) {
                result.skippedStarted.push(s.shift_id);
                return false;
            }
            return true;
        });
        if (live.length === 0) continue;
        const liveIds = live.map(s => s.shift_id);

        const [existingRes, overrideRes] = await Promise.all([
            supabase
                .from('ShiftChecklistItem')
                // '*': also occurrence_key (migration 069) where it exists.
                .select('*')
                .eq('business_id', businessId)
                .in('shift_id', liveIds),
            supabase
                .from('ShiftTaskOverride')
                .select('shift_id, kind, ref')
                .eq('business_id', businessId)
                .in('shift_id', liveIds),
        ]);
        if (existingRes.error) throw existingRes.error;
        if (overrideRes.error) throw overrideRes.error;

        const existingByShift = new Map<string, ExistingTaskRow[]>();
        for (const row of (existingRes.data || []) as ExistingTaskRow[]) {
            existingByShift.set(row.shift_id, [...(existingByShift.get(row.shift_id) || []), row]);
        }
        const removedKeysByShift = new Map<string, Set<string>>();
        const attachedByShift = new Map<string, string[]>();
        for (const o of (overrideRes.data || []) as { shift_id: string; kind: string; ref: string }[]) {
            if (o.kind === 'removed_task') {
                const set = removedKeysByShift.get(o.shift_id) || new Set<string>();
                set.add(o.ref);
                removedKeysByShift.set(o.shift_id, set);
            } else if (o.kind === 'attached_template') {
                attachedByShift.set(o.shift_id, [...(attachedByShift.get(o.shift_id) || []), o.ref]);
            }
        }

        // The assignee's role: login role (User.role) first, as at creation.
        // Read with the lookup client — see ShiftTaskSyncOptions.lookupClient.
        const employeeIds = live.map(s => s.employee_id).filter((id): id is string => Boolean(id));
        const roleByEmployee = new Map<string, string>();
        if (employeeIds.length > 0) {
            const { data: emps, error: empError } = await lookup
                .from('Employee')
                .select('employee_id, role, user_id')
                .eq('business_id', businessId)
                .in('employee_id', employeeIds);
            if (empError) throw empError; // never guess a role: a wrong guess deletes tasks
            const userIds = (emps || []).map(e => e.user_id).filter(Boolean);
            const roleByUser = new Map<string, string>();
            if (userIds.length > 0) {
                const { data: users, error: userError } = await lookup
                    .from('User')
                    .select('user_id, role')
                    .eq('business_id', businessId)
                    .in('user_id', userIds);
                if (userError) throw userError;
                for (const u of users || []) roleByUser.set(u.user_id, u.role);
            }
            for (const e of emps || []) {
                roleByEmployee.set(e.employee_id, (e.user_id && roleByUser.get(e.user_id)) || e.role || 'employee');
            }
        }

        // Templates each shift should carry: its type's defaults + its manual
        // ones. A template the manager attached by hand stays manual even when
        // it is also a default, so it is not dropped on an off-schedule day.
        const plan = live.map(s => {
            const existing = existingByShift.get(s.shift_id) || [];
            const manual = new Set<string>([
                ...existing.filter(e => effectiveAttachSource(e) === 'manual' && e.source_template_id).map(e => e.source_template_id as string),
                ...(attachedByShift.get(s.shift_id) || []),
                ...(opts.manualTemplateIds?.[s.shift_id] || []),
            ]);
            const defaults = (mappedByType.get(String(s.shift_type || '').toLowerCase()) || []).filter(d => !manual.has(d));
            return { shift: s, existing, defaults, manual: Array.from(manual) };
        });

        const allTemplateIds = Array.from(new Set(plan.flatMap(p => [...p.defaults, ...p.manual])));
        let templates: TemplateRow[] = [];
        let templateItems: TemplateItemRow[] = [];
        let categories: CategoryRow[] = [];
        if (allTemplateIds.length > 0) {
            // Template ids come from task rows, overrides and caller options,
            // so only this business's templates are read; items are then read
            // through those templates (not by their own business_id, which
            // older writers may not set).
            const tplRes = await supabase.from('ChecklistTemplate')
                .select('*') // also the monthly window (migration 069) where it exists
                .eq('business_id', businessId)
                .in('template_id', allTemplateIds);
            if (tplRes.error) throw tplRes.error;
            // A switched-off template contributes nothing, so its pending
            // tasks are removed like those of an unassigned one.
            templates = ((tplRes.data || []) as TemplateRow[]).filter(isTemplateActive);
            const ownTemplateIds = templates.map(t => t.template_id);
            if (ownTemplateIds.length > 0) {
                const itemRes = await supabase.from('ChecklistTemplateItem')
                    .select('*')
                    .in('template_id', ownTemplateIds)
                    .eq('is_active', true);
                if (itemRes.error) throw itemRes.error;
                templateItems = itemRes.data || [];
            }
            if (templates.some(t => t.category === 'ordering')) {
                const { data, error } = await supabase
                    .from('OrderCategory')
                    .select('category_id, category_name, responsible_role, order_days')
                    .eq('business_id', businessId)
                    .eq('is_active', true)
                    .eq('is_archived', false);
                if (error) throw error;
                categories = data || [];
            }
        }
        const templateById = new Map(templates.map(t => [t.template_id, t]));

        // Timed and monthly-window tasks (migration 069). Null when no template uses them.
        const contexts = await loadScheduleContexts({
            supabase,
            businessId,
            shifts: live.map(s => ({ shift_id: s.shift_id, shift_type: s.shift_type, shift_date: String(s.shift_date), start_time: s.start_time, end_time: s.end_time ?? null })),
            templates,
            templateItems,
            mappedByType,
            manualByShift: Object.fromEntries(plan.map(p => [p.shift.shift_id, p.manual])),
        });

        const toDelete: string[] = [];
        const toInsert: PlannedTask[] = [];
        const keptScheduled: PlannedTask[] = [];

        for (const { shift, existing, defaults, manual } of plan) {
            const inputs: TaskTemplateInput[] = [
                ...defaults.map(id => templateById.get(id) && { ...templateById.get(id), source: 'type_default' as const }),
                ...manual.map(id => templateById.get(id) && { ...templateById.get(id), source: 'manual' as const }),
            ].filter(Boolean) as TaskTemplateInput[];

            const empRole = shift.employee_id ? (roleByEmployee.get(shift.employee_id) || 'employee') : 'employee';
            const wanted = buildTemplateTasks({
                shiftId: shift.shift_id,
                businessId,
                shiftDate: shift.shift_date,
                empRole,
                templates: inputs,
                templateItems,
                categories,
                schedule: contexts?.get(shift.shift_id) ?? null,
            });

            // "Still wanted" looks at every template, so a task another
            // template also asks for is never removed by a scoped re-sync.
            const wantedKeys = new Set(wanted.map(w => shiftTaskKey(w)));
            const inScope = new Set(inputs.map(t => t.template_id));
            const removedByManager = removedKeysByShift.get(shift.shift_id) || new Set<string>();

            // Remove: pending template tasks that no longer apply.
            let removed = 0;
            const kept: ExistingTaskRow[] = [];
            for (const e of existing) {
                const removable =
                    inScopeTemplate(e.source_template_id) &&
                    effectiveAttachSource(e) !== 'adhoc' &&
                    e.status === 'pending' &&
                    !e.proof_image_url &&
                    !e.compliance_submission_id;
                const key = shiftTaskKey(e);
                const stillWanted = key ? wantedKeys.has(key) : inScope.has(e.source_template_id ?? '');
                if (removable && !stillWanted) {
                    toDelete.push(e.checklist_item_id);
                    removed++;
                } else {
                    kept.push(e);
                }
            }

            // Add: wanted tasks the shift doesn't have in any state, and that
            // a manager has not deliberately removed from it.
            const haveKeys = new Set(kept.map(e => shiftTaskKey(e)).filter(Boolean));
            const haveTexts = new Set(kept.map(e => e.task_text));
            let nextSort = kept.reduce((max, e) => Math.max(max, e.sort_order ?? 0), -1) + 1;
            let added = 0;
            for (const w of wanted) {
                if (!inScopeTemplate(w.source_template_id)) continue;
                const key = shiftTaskKey(w);
                if (key && haveKeys.has(key) && w.occurrence) keptScheduled.push(w);
                if (key && (haveKeys.has(key) || removedByManager.has(key))) continue;
                if (w.order_category_id && haveTexts.has(w.task_text)) continue; // legacy unlinked twin
                toInsert.push({ ...w, sort_order: nextSort++ });
                added++;
            }

            result.perShift[shift.shift_id] = { added, removed };
            result.added += added;
            result.removed += removed;
        }

        for (let d = 0; d < toDelete.length; d += 200) {
            const { error } = await supabase
                .from('ShiftChecklistItem')
                .delete()
                .eq('business_id', businessId)
                // Re-checked at write time: never delete a task someone
                // ticked, photographed or filled a form for in the meantime.
                .eq('status', 'pending')
                .is('proof_image_url', null)
                .is('compliance_submission_id', null)
                .in('checklist_item_id', toDelete.slice(d, d + 200));
            if (error) throw error;
        }
        await insertTasksIgnoringDuplicates(supabase, await linkShopTasks(businessId, toInsert, templateItems, keptScheduled));
    }

    return result;
}

/**
 * Runs resyncShiftTasks for a route that has already saved its main change.
 * A failed task re-sync must not turn a saved shift edit into an error, so it
 * is logged and reported as null instead of thrown.
 */
export async function resyncShiftTasksSafely(
    shiftIds: string[],
    businessId: string,
    supabase: SupabaseClient,
    opts?: ShiftTaskSyncOptions
): Promise<ShiftTaskSyncResult | null> {
    try {
        return await resyncShiftTasks(shiftIds, businessId, supabase, opts);
    } catch (err) {
        console.error('[ChecklistEngine] Task re-sync failed for shifts', shiftIds, err);
        return null;
    }
}

/**
 * Returns task progress for a shift
 */
export async function getShiftChecklistProgress(shiftId: string, supabase: SupabaseClient) {
    const { data: items, error } = await supabase
        .from('ShiftChecklistItem')
        .select('status, is_required')
        .eq('shift_id', shiftId);

    if (error) throw error;
    if (!items) return { total: 0, done: 0, pending: 0, not_done: 0, not_applicable: 0, required_pending: 0 };

    const stats = items.reduce((acc, item) => {
        acc.total++;
        // Guarded: an unexpected status value used to increment a non-existent
        // key, turning that counter into NaN and poisoning the whole response.
        const COUNTED: ShiftChecklistItemStatus[] = ['done', 'pending', 'not_done', 'not_applicable'];
        const status = item.status as ShiftChecklistItemStatus;
        if (COUNTED.includes(status)) {
            acc[status]++;
        } else {
            console.warn(`[ChecklistEngine] Unknown checklist status "${item.status}" on shift ${shiftId}; counting as pending.`);
            acc.pending++;
        }
        if (item.is_required && item.status === 'pending') {
            acc.required_pending++;
        }
        return acc;
    }, { total: 0, done: 0, pending: 0, not_done: 0, not_applicable: 0, required_pending: 0 } as Record<string, number>);

    return stats;
}

/**
 * Validates if an employee can clock out.
 * Blocks only if required tasks are incomplete:
 * - Status is 'pending'
 * - Status is 'not_done' and reason is empty/missing
 */
export async function validateClockOutChecklist(shiftId: string, supabase: SupabaseClient) {
    // '*': also shop_task_id (migration 069) where it exists.
    const { data, error } = await supabase
        .from('ShiftChecklistItem')
        .select('*')
        .eq('shift_id', shiftId)
        .eq('is_required', true);

    if (error) throw error;
    const items = (data || []) as ShiftChecklistItem[];

    // Shared tasks (migration 069) follow their own rule: a monthly task never
    // blocks; a timed check blocks only once it is overdue (15 min after it was
    // due) and nobody has answered it. One not yet due never holds anyone.
    const sharedIds = Array.from(new Set(items.map(i => i.shop_task_id).filter((id): id is string => !!id)));
    const shopById = new Map<string, ShopTask>();
    let nowLocal = '';
    if (sharedIds.length > 0) {
        const { data: shops } = await createAdminClient().from('ShopTask').select('*').in('shop_task_id', sharedIds);
        for (const t of (shops || []) as ShopTask[]) shopById.set(t.shop_task_id, t);
        nowLocal = businessNow(await getBusinessTimezone(items[0].business_id));
    }

    const incompleteRequiredTasks = items.filter(item => {
        // Sales Entry has its own gate (validateClockOutSales): it is 'pending'
        // while the owner has still to approve, which must not keep anyone at the kiosk.
        if (item.item_type === 'sales_entry') return false;
        const shop = item.shop_task_id ? shopById.get(item.shop_task_id) : undefined;
        if (shop) return blocksClockOut({ ...shop, is_required: item.is_required }, nowLocal);
        return item.status === 'pending' ||
            (item.status === 'not_done' && (!item.reason || item.reason.trim() === ''));
    });

    const pendingCount = incompleteRequiredTasks.length;

    return {
        blocked: pendingCount > 0,
        pendingCount,
        // An overdue check says which one: "Fridge check (12:00 pm, overdue)".
        pendingTasks: incompleteRequiredTasks.map(i => {
            const shop = i.shop_task_id ? shopById.get(i.shop_task_id) : undefined;
            return shop ? `${i.task_text} (${describeDueTime(shop.occurrence_key)}, overdue)` : i.task_text;
        }),
    };
}

/**
 * "Remove Expired Special Tickets", "A, B and 2 more": the tasks still to do,
 * by name, so a blocked clock-out says WHAT is left, not just how many
 * (2026-11-26: a count alone let someone walk away with one task undone).
 */
export function pendingTaskList(tasks: string[], max = 3): string {
    const names = tasks.map((t) => (t || '').trim()).filter(Boolean);
    if (names.length === 0) return '';
    const shown = names.slice(0, max);
    const more = names.length - shown.length;
    if (more > 0) return `${shown.join(', ')} and ${more} more`;
    return shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/**
 * The 422 message for a clock-out blocked by required tasks. Starts with
 * "Incomplete Checklist" (the kiosk looks for it) and names the tasks, since
 * the API client passes on only the message text and a `details` array.
 */
export function checklistBlockedMessage(tasks: string[], pendingCount: number): string {
    const list = pendingTaskList(tasks);
    const it = pendingCount === 1 ? 'it' : 'them';
    return list
        ? `Incomplete Checklist: Still to do: ${list}. Finish ${it} in My Shifts (or mark ${it} N/A), then clock out.`
        : `Incomplete Checklist: You have ${pendingCount} required task${pendingCount === 1 ? '' : 's'} still to do. Finish ${it} in My Shifts, then clock out.`;
}

/**
 * Triggers an in-app + push notification to the employee about their shift checklist.
 * - CLOCK_IN_REMINDER: sent when they clock in and have pending checklist tasks
 * - CLOCK_OUT_BLOCKED: sent when they try to clock out with incomplete required tasks
 */
export async function notifyChecklistStatus(
    userId: string,
    businessId: string,
    type: 'CLOCK_IN_REMINDER' | 'CLOCK_OUT_BLOCKED',
    shiftType: string,
    pendingCount: number,
    shiftId?: string,
    /** The tasks still to do, named in the CLOCK_OUT_BLOCKED message. */
    pendingTasks: string[] = []
) {
    const title = type === 'CLOCK_IN_REMINDER' ? '📋 Shift Checklist' : '⚠️ Clock-Out Blocked';
    const message = type === 'CLOCK_IN_REMINDER'
        ? `You've clocked in for your ${shiftType} shift. You have ${pendingCount} task${pendingCount !== 1 ? 's' : ''} to complete — open the app to get started.`
        : pendingTaskList(pendingTasks)
            ? `Clock-out blocked. Still to do: ${pendingTaskList(pendingTasks)}. Finish ${pendingCount === 1 ? 'it' : 'them'}, then clock out again.`
            : `Clock-out blocked — you have ${pendingCount} required task${pendingCount !== 1 ? 's' : ''} to complete. Finish your checklist, then try again.`;

    await createNotification({
        business_id: businessId,
        user_ids: [userId],
        type: 'CHECKLIST_REMINDER',
        title,
        message,
        entity_id: shiftId || null,
        entity_type: 'shift',
        link_url: shiftId ? `/shifts?shiftId=${shiftId}` : '/shifts'
    });
}

/**
 * Gives copied shifts their tasks (roster duplicate, copy week, copy selected).
 *
 * A copy is a new shift on a new date, possibly for a different person, so its
 * template tasks are worked out fresh for the copy (resyncShiftTasks) rather
 * than cloned: a Monday-only task must not follow a shift copied to Thursday.
 * What the manager did by hand on the source travels with it:
 *   - hand-typed (adhoc) tasks are cloned, reset to pending;
 *   - templates attached to the source by hand stay attached on the copy.
 */
export async function copyShiftTasks(
    mappings: { sourceShiftId: string; targetShiftId: string }[],
    businessId: string,
    supabase: SupabaseClient
): Promise<ShiftTaskSyncResult | null> {
    if (!mappings || mappings.length === 0) return null;

    const targetsBySource = new Map<string, string[]>();
    for (const m of mappings) {
        targetsBySource.set(m.sourceShiftId, [...(targetsBySource.get(m.sourceShiftId) || []), m.targetShiftId]);
    }
    const sourceIds = Array.from(targetsBySource.keys());

    const sourceItems: ShiftChecklistItem[] = [];
    for (let i = 0; i < sourceIds.length; i += 40) {
        const { data, error } = await supabase
            .from('ShiftChecklistItem')
            .select('*')
            .eq('business_id', businessId)
            .in('shift_id', sourceIds.slice(i, i + 40))
            .order('sort_order', { ascending: true });
        if (error) throw error;
        sourceItems.push(...(data || []));
    }

    const manualTemplateIds: Record<string, string[]> = {};
    const clones: ShiftChecklistItemInsert[] = [];
    for (const item of sourceItems) {
        const source = effectiveAttachSource(item);
        for (const targetShiftId of targetsBySource.get(item.shift_id) || []) {
            if (source === 'manual' && item.source_template_id) {
                const list = manualTemplateIds[targetShiftId] || (manualTemplateIds[targetShiftId] = []);
                if (!list.includes(item.source_template_id)) list.push(item.source_template_id);
            } else if (source === 'adhoc') {
                clones.push({
                    shift_id: targetShiftId,
                    business_id: businessId,
                    task_text: item.task_text,
                    instructions: item.instructions,
                    is_required: item.is_required,
                    proof_image_required: item.proof_image_required || false,
                    // After the template tasks, which re-sync numbers from 0.
                    sort_order: 1000 + (item.sort_order ?? 0),
                    status: 'pending',
                    reason: null,
                    completed_by: null,
                    completed_at: null,
                    source_template_id: null,
                    source_item_id: null,
                    item_type: item.item_type || 'task',
                    compliance_template_id: item.compliance_template_id || null,
                    order_category_id: item.order_category_id ?? null,
                    attach_source: 'adhoc',
                });
            }
        }
    }

    // The manager's per-shift decisions travel with the copy: templates
    // attached by hand, and default tasks deliberately removed.
    const { data: overrides, error: overrideError } = await supabase
        .from('ShiftTaskOverride')
        .select('shift_id, kind, ref')
        .eq('business_id', businessId)
        .in('shift_id', sourceIds);
    if (overrideError) throw overrideError;
    const copiedOverrides = (overrides || []).flatMap((o: { shift_id: string; kind: string; ref: string }) =>
        (targetsBySource.get(o.shift_id) || []).map(targetShiftId => ({ shift_id: targetShiftId, business_id: businessId, kind: o.kind, ref: o.ref })));
    for (const o of copiedOverrides) {
        if (o.kind !== 'attached_template') continue;
        const list = manualTemplateIds[o.shift_id] || (manualTemplateIds[o.shift_id] = []);
        if (!list.includes(o.ref)) list.push(o.ref);
    }
    if (copiedOverrides.length > 0) {
        const { error } = await supabase
            .from('ShiftTaskOverride')
            .upsert(copiedOverrides, { onConflict: 'shift_id,kind,ref', ignoreDuplicates: true });
        if (error) throw error;
    }

    // Template tasks first (new shifts: fill them even if the copy lands on
    // today), then the hand-typed ones after them.
    const synced = await resyncShiftTasks(
        mappings.map(m => m.targetShiftId),
        businessId,
        supabase,
        { skipStarted: false, manualTemplateIds }
    );

    await insertTasksIgnoringDuplicates(supabase, clones);

    return synced;
}


/**
 * Validates if an employee can clock out based on daily ordering requirements.
 * Delegated to the order guide engine.
 */
export async function validateClockOutOrdering(
    shiftId: string,
    businessId: string,
    date: string,
    supabase: SupabaseClient
) {
    return validateOrderCompletion(businessId, date, shiftId, supabase);
}

// ============================================================================
// Template and order-category changes reaching upcoming shifts
// ============================================================================
//
// Same scope as re-sync (ROSTER_AUDIT.md 9.17): only shifts that have NOT
// started by the business clock — a draft dated in the past is left alone too —
// and only PENDING tasks. A ticked task keeps the wording it was ticked under.
// Which templates a shift carries by hand is read from attach_source and
// ShiftTaskOverride (resyncShiftTasks), never guessed from "the shift has some
// task of this template".

type UpcomingShift = { shift_id: string; shift_type: string | null };

function chunk<T>(list: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
}

const EMPTY_SYNC: ShiftTaskSyncResult = { added: 0, removed: 0, skippedStarted: [], perShift: {} };

/** Shifts of a business that have not started yet, by the business clock. */
export async function findUpcomingShifts(businessId: string, supabase: SupabaseClient): Promise<UpcomingShift[]> {
    const nowTs = businessNow(await getBusinessTimezone(businessId));
    const out: UpcomingShift[] = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase
            .from('Shift')
            .select('shift_id, shift_type')
            .eq('business_id', businessId)
            .gt('start_time', nowTs)
            .order('start_time', { ascending: true })
            .range(from, from + PAGE - 1);
        if (error) throw error;
        out.push(...((data || []) as UpcomingShift[]));
        if (!data || data.length < PAGE) break;
    }
    return out;
}

/**
 * Upcoming shifts a change to these templates can reach: shifts whose type
 * maps to one of them, shifts one was attached to by hand (ShiftTaskOverride),
 * and shifts already carrying one of their tasks (so removals reach them).
 */
export async function findUpcomingShiftIdsForTemplates(
    templateIds: string[],
    businessId: string,
    supabase: SupabaseClient,
    upcoming?: UpcomingShift[]
): Promise<string[]> {
    const ids = Array.from(new Set(templateIds.filter(Boolean)));
    if (ids.length === 0) return [];
    const shifts = upcoming ?? await findUpcomingShifts(businessId, supabase);
    if (shifts.length === 0) return [];

    const [mapRes, overrideRes] = await Promise.all([
        supabase
            .from('ShiftTypeTemplateDefault')
            .select('shift_type, template_id')
            .eq('business_id', businessId)
            .in('template_id', ids),
        supabase
            .from('ShiftTaskOverride')
            .select('shift_id, ref')
            .eq('business_id', businessId)
            .eq('kind', 'attached_template')
            .in('ref', ids),
    ]);
    if (mapRes.error) throw mapRes.error;
    if (overrideRes.error) throw overrideRes.error;

    const mappedTypes = new Set((mapRes.data || []).map((m: { shift_type: string }) => String(m.shift_type).toLowerCase()));
    const reached = new Set<string>((overrideRes.data || []).map((o: { shift_id: string }) => o.shift_id));

    // 50 shifts a query keeps the carried-task rows well under PostgREST's cap.
    for (const part of chunk(shifts.map(s => s.shift_id), 50)) {
        const { data, error } = await supabase
            .from('ShiftChecklistItem')
            .select('shift_id')
            .eq('business_id', businessId)
            .in('source_template_id', ids)
            .in('shift_id', part);
        if (error) throw error;
        for (const row of data || []) reached.add((row as { shift_id: string }).shift_id);
    }

    return shifts
        .filter(s => mappedTypes.has(String(s.shift_type || '').toLowerCase()) || reached.has(s.shift_id))
        .map(s => s.shift_id);
}

/**
 * Brings the upcoming shifts a template change reaches back in line — for
 * those templates only. Throws; routes that already saved the template catch
 * it and warn.
 */
export async function resyncTemplateShifts(
    templateIds: string[],
    businessId: string,
    supabase: SupabaseClient,
    upcoming?: UpcomingShift[]
): Promise<ShiftTaskSyncResult> {
    const ids = Array.from(new Set(templateIds.filter(Boolean)));
    if (ids.length === 0) return { ...EMPTY_SYNC, skippedStarted: [], perShift: {} };
    const shiftIds = await findUpcomingShiftIdsForTemplates(ids, businessId, supabase, upcoming);
    return resyncShiftTasks(shiftIds, businessId, supabase, { onlyTemplateIds: ids });
}

/** Shifts of a business in progress right now: started, not yet ended. */
export async function findOngoingShifts(businessId: string, supabase: SupabaseClient): Promise<UpcomingShift[]> {
    const nowTs = businessNow(await getBusinessTimezone(businessId));
    const { data, error } = await supabase
        .from('Shift')
        .select('shift_id, shift_type')
        .eq('business_id', businessId)
        .lte('start_time', nowTs)
        .gt('end_time', nowTs);
    if (error) throw error;
    return (data || []) as UpcomingShift[];
}

/** In-progress shifts a change to this template can reach (same rules as upcoming ones). */
export async function findOngoingShiftIdsForTemplate(
    templateId: string,
    businessId: string,
    supabase: SupabaseClient
): Promise<string[]> {
    const ongoing = await findOngoingShifts(businessId, supabase);
    return findUpcomingShiftIdsForTemplates([templateId], businessId, supabase, ongoing);
}

/**
 * Template edits normally stop at shifts that have started, so nobody's list
 * changes mid-shift. When the manager chooses to, this brings the shifts in
 * progress in line with the template as it is now:
 *   - pending copies of its tasks get the new wording and settings;
 *   - pending copies of tasks deleted from it are removed;
 *   - re-sync adds new tasks and removes switched-off ones.
 * Ticked tasks, tasks with a proof photo and filled compliance forms are never
 * changed or removed.
 */
export async function applyTemplateChangesToOngoingShifts(
    templateId: string,
    businessId: string,
    supabase: SupabaseClient
): Promise<{ shifts: number; added: number; removed: number }> {
    const shiftIds = await findOngoingShiftIdsForTemplate(templateId, businessId, supabase);
    if (shiftIds.length === 0) return { shifts: 0, added: 0, removed: 0 };

    const [tplRes, itemsRes] = await Promise.all([
        supabase.from('ChecklistTemplate').select('category').eq('template_id', templateId).eq('business_id', businessId).maybeSingle(),
        supabase.from('ChecklistTemplateItem').select('*').eq('template_id', templateId),
    ]);
    if (tplRes.error) throw tplRes.error;
    if (itemsRes.error) throw itemsRes.error;
    const category = tplRes.data?.category ?? null;
    const items = (itemsRes.data || []) as ChecklistTemplateItem[];

    for (const item of items) {
        await updatePendingCopiesOfItem(item, category, shiftIds, businessId, supabase);
    }

    // A deleted item's copies were unlinked from it (source_item_id cleared),
    // so re-sync cannot tell them apart. Remove the untouched ones whose text
    // is no longer a task of the template. Order tasks are keyed by category
    // and left to re-sync.
    let removedDeleted = 0;
    if (category !== 'ordering') {
        const currentTexts = new Set(items.filter(i => i.is_active !== false).map(i => i.task_text));
        const { data: orphans, error } = await supabase
            .from('ShiftChecklistItem')
            .select('checklist_item_id, task_text')
            .eq('business_id', businessId)
            .eq('source_template_id', templateId)
            .is('source_item_id', null)
            .is('order_category_id', null)
            .or('attach_source.is.null,attach_source.neq.adhoc')
            .eq('status', 'pending')
            .is('proof_image_url', null)
            .is('compliance_submission_id', null)
            .in('shift_id', shiftIds);
        if (error) throw error;
        const ids = (orphans || [])
            .filter((o: { task_text: string }) => !currentTexts.has(o.task_text))
            .map((o: { checklist_item_id: string }) => o.checklist_item_id);
        if (ids.length > 0) {
            const { count, error: delError } = await supabase
                .from('ShiftChecklistItem')
                .delete({ count: 'exact' })
                .eq('business_id', businessId)
                .eq('status', 'pending')
                .is('proof_image_url', null)
                .is('compliance_submission_id', null)
                .in('checklist_item_id', ids);
            if (delError) throw delError;
            removedDeleted = count ?? 0;
        }
    }

    const synced = await resyncShiftTasks(shiftIds, businessId, supabase, { onlyTemplateIds: [templateId], skipStarted: false });
    return { shifts: shiftIds.length, added: synced.added, removed: synced.removed + removedDeleted };
}

type TemplateScope = {
    category?: string | null;
    description?: string | null;
    selected_categories?: string[] | null;
    is_active?: boolean | null;
} & WindowFields;

/** Did a template edit change which tasks the template gives which shifts? */
export function templateScopeChanged(before: TemplateScope, after: TemplateScope): boolean {
    const sameList = (a?: string[] | null, b?: string[] | null) =>
        JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());
    return (before.category ?? null) !== (after.category ?? null)
        // The schedule day of weekly / fortnightly / monthly templates lives in the description.
        || (before.description ?? null) !== (after.description ?? null)
        || !sameList(before.selected_categories, after.selected_categories)
        || (before.is_active !== false) !== (after.is_active !== false)
        // The monthly deadline window (migration 069).
        || (before.window_start_day ?? null) !== (after.window_start_day ?? null)
        || (before.window_due_day ?? null) !== (after.window_due_day ?? null)
        || String(before.window_due_time ?? '').slice(0, 5) !== String(after.window_due_time ?? '').slice(0, 5);
}

type CategoryScope = {
    responsible_role?: string | null;
    order_days?: string[] | null;
    is_active?: boolean | null;
    is_archived?: boolean | null;
};

/** Did an order-category edit change which shifts get its order task? */
export function orderTaskScopeChanged(before: CategoryScope, after: CategoryScope): boolean {
    const days = (d?: string[] | null) => JSON.stringify([...(d || [])].sort());
    return (before.responsible_role ?? 'employee') !== (after.responsible_role ?? 'employee')
        || days(before.order_days) !== days(after.order_days)
        || (before.is_active !== false) !== (after.is_active !== false)
        || (before.is_archived === true) !== (after.is_archived === true);
}

/** Ordering templates that include a category. An empty selection means every category. */
export async function findOrderingTemplateIdsForCategory(
    categoryId: string,
    businessId: string,
    supabase: SupabaseClient
): Promise<string[]> {
    const { data, error } = await supabase
        .from('ChecklistTemplate')
        .select('template_id, selected_categories')
        .eq('business_id', businessId)
        .eq('category', 'ordering');
    if (error) throw error;
    return ((data || []) as { template_id: string; selected_categories: string[] | null }[])
        .filter(t => !t.selected_categories || t.selected_categories.length === 0 || t.selected_categories.includes(categoryId))
        .map(t => t.template_id);
}

/**
 * An order category's role, order days, active or archived flag changed:
 * bring the order tasks of upcoming shifts in line (the ordering templates
 * that include it are re-synced, for those templates only).
 */
export async function resyncOrderCategoryShifts(
    categoryId: string,
    businessId: string,
    supabase: SupabaseClient
): Promise<ShiftTaskSyncResult> {
    const templateIds = await findOrderingTemplateIdsForCategory(categoryId, businessId, supabase);
    return resyncTemplateShifts(templateIds, businessId, supabase);
}

/**
 * Removes PENDING, untouched tasks for an order category from upcoming shifts,
 * whatever put them there. Used when the category is archived or switched
 * off: nobody can order it any more, so a pending task for it could only hold
 * the employee up at clock-out. Ticked tasks and order history are kept.
 */
export async function removePendingOrderCategoryTasks(
    categoryId: string,
    businessId: string,
    supabase: SupabaseClient
): Promise<number> {
    const upcomingIds = (await findUpcomingShifts(businessId, supabase)).map(s => s.shift_id);
    let removed = 0;
    for (const part of chunk(upcomingIds, 200)) {
        const { count, error } = await supabase
            .from('ShiftChecklistItem')
            .delete({ count: 'exact' })
            .eq('business_id', businessId)
            .eq('order_category_id', categoryId)
            .eq('status', 'pending')
            .is('proof_image_url', null)
            .is('compliance_submission_id', null)
            .in('shift_id', part);
        if (error) throw error;
        removed += count ?? 0;
    }
    return removed;
}

/**
 * In-progress shifts an order-category change can reach: those carrying an
 * ordering template that includes it, and those already holding its task.
 */
export async function findOngoingShiftIdsForOrderCategory(
    categoryId: string,
    businessId: string,
    supabase: SupabaseClient
): Promise<{ shiftIds: string[]; templateIds: string[] }> {
    const ongoing = await findOngoingShifts(businessId, supabase);
    if (ongoing.length === 0) return { shiftIds: [], templateIds: [] };
    const templateIds = await findOrderingTemplateIdsForCategory(categoryId, businessId, supabase);
    const reached = new Set(await findUpcomingShiftIdsForTemplates(templateIds, businessId, supabase, ongoing));
    const { data, error } = await supabase
        .from('ShiftChecklistItem')
        .select('shift_id')
        .eq('business_id', businessId)
        .eq('order_category_id', categoryId)
        .in('shift_id', ongoing.map(s => s.shift_id));
    if (error) throw error;
    for (const row of data || []) reached.add((row as { shift_id: string }).shift_id);
    return { shiftIds: Array.from(reached), templateIds };
}

/**
 * The order-category counterpart of applyTemplateChangesToOngoingShifts: brings
 * the shifts in progress in line with the category as it is now — its name
 * (default-worded tasks only), order days, responsible role and active flag.
 * Ticked, photographed or form-linked tasks are never changed or removed.
 */
export async function applyOrderCategoryChangesToOngoingShifts(
    categoryId: string,
    businessId: string,
    supabase: SupabaseClient
): Promise<{ shifts: number; added: number; removed: number }> {
    const { data: cat, error: catError } = await supabase
        .from('OrderCategory')
        .select('category_name, is_active, is_archived')
        .eq('category_id', categoryId)
        .eq('business_id', businessId)
        .maybeSingle();
    if (catError) throw catError;
    if (!cat) return { shifts: 0, added: 0, removed: 0 };

    const { shiftIds, templateIds } = await findOngoingShiftIdsForOrderCategory(categoryId, businessId, supabase);
    if (shiftIds.length === 0) return { shifts: 0, added: 0, removed: 0 };

    let removed = 0;
    const untouched = (q: any) => q
        .eq('business_id', businessId)
        .eq('order_category_id', categoryId)
        .eq('status', 'pending')
        .is('compliance_submission_id', null)
        .in('shift_id', shiftIds);

    if (cat.is_active === false || cat.is_archived === true) {
        // Nobody can order it any more, whichever template gave the task.
        const { count, error } = await untouched(supabase.from('ShiftChecklistItem').delete({ count: 'exact' }))
            .is('proof_image_url', null);
        if (error) throw error;
        removed += count ?? 0;
    } else {
        // Tasks with no template item behind them carry the default wording,
        // which follows the category's name.
        const { error } = await untouched(supabase.from('ShiftChecklistItem').update({
            task_text: defaultOrderTaskText(cat.category_name),
            instructions: defaultOrderTaskInstructions(cat.category_name, categoryId),
        })).is('source_item_id', null);
        if (error) throw error;
    }

    let added = 0;
    if (templateIds.length > 0) {
        const synced = await resyncShiftTasks(shiftIds, businessId, supabase, { onlyTemplateIds: templateIds, skipStarted: false });
        added = synced.added;
        removed += synced.removed;
    }
    return { shifts: shiftIds.length, added, removed };
}

/**
 * Removes the "Order <category>" task from shifts on one day (or, with a null
 * date, from every upcoming shift) after that day's order list was cleared.
 *
 * Same guards as re-sync: only shifts that have NOT started by the business
 * clock, and only PENDING tasks with no proof photo and no compliance form —
 * a task someone ticked or worked on is history and stays. Tasks are matched
 * on order_category_id first; the "Order <name>" text is used only for legacy
 * rows that carry no category link.
 */
export async function removePendingOrderTasksOnDay(
    categories: { category_id: string; category_name: string }[],
    date: string | null,
    businessId: string,
    supabase: SupabaseClient
): Promise<number> {
    if (categories.length === 0) return 0;

    let shiftIds: string[];
    if (date) {
        const nowTs = businessNow(await getBusinessTimezone(businessId));
        const { data, error } = await supabase
            .from('Shift')
            .select('shift_id, start_time')
            .eq('business_id', businessId)
            .or(`shift_date.eq.${date},shift_date.eq.${date}T00:00:00`);
        if (error) throw error;
        shiftIds = ((data || []) as { shift_id: string; start_time: string | null }[])
            .filter(s => !hasShiftStarted(s, nowTs))
            .map(s => s.shift_id);
    } else {
        shiftIds = (await findUpcomingShifts(businessId, supabase)).map(s => s.shift_id);
    }
    if (shiftIds.length === 0) return 0;

    const categoryIds = categories.map(c => c.category_id);
    const legacyTexts = categories.map(c => defaultOrderTaskText(c.category_name));
    let removed = 0;
    for (const part of chunk(shiftIds, 200)) {
        const linked = await supabase
            .from('ShiftChecklistItem')
            .delete({ count: 'exact' })
            .eq('business_id', businessId)
            .in('shift_id', part)
            .in('order_category_id', categoryIds)
            .eq('status', 'pending')
            .is('proof_image_url', null)
            .is('compliance_submission_id', null);
        if (linked.error) throw linked.error;
        removed += linked.count ?? 0;

        const legacy = await supabase
            .from('ShiftChecklistItem')
            .delete({ count: 'exact' })
            .eq('business_id', businessId)
            .in('shift_id', part)
            .is('order_category_id', null)
            .in('task_text', legacyTexts)
            .eq('status', 'pending')
            .is('proof_image_url', null)
            .is('compliance_submission_id', null);
        if (legacy.error) throw legacy.error;
        removed += legacy.count ?? 0;
    }
    return removed;
}

/**
 * An order category was renamed (ROSTER_AUDIT.md 9.16). Tasks and ordering
 * template items still carrying the DEFAULT wording ("Order <old name>" and
 * its default instructions) take the new name. Custom wording is never
 * overwritten, and on shifts only PENDING tasks of upcoming shifts change —
 * a ticked task keeps the name it was done under. Tasks are matched on
 * order_category_id / the category tag, not on text.
 */
export async function renameOrderCategoryTasks(
    categoryId: string,
    oldName: string,
    newName: string,
    businessId: string,
    supabase: SupabaseClient
): Promise<{ templateItems: number; shiftTasks: number }> {
    const oldText = defaultOrderTaskText(oldName);
    const newText = defaultOrderTaskText(newName);
    const oldInstructions = defaultOrderTaskInstructions(oldName, categoryId);
    const newInstructions = defaultOrderTaskInstructions(newName, categoryId);
    const result = { templateItems: 0, shiftTasks: 0 };

    // 1. The ordering templates' own items (tagged with the category).
    const tagFilter = `%[category_id:${categoryId}]%`;
    const itemText = await supabase
        .from('ChecklistTemplateItem')
        .update({ task_text: newText }, { count: 'exact' })
        .eq('business_id', businessId)
        .like('instructions', tagFilter)
        .eq('task_text', oldText);
    if (itemText.error) throw itemText.error;
    result.templateItems = itemText.count ?? 0;
    const itemInstructions = await supabase
        .from('ChecklistTemplateItem')
        .update({ instructions: newInstructions })
        .eq('business_id', businessId)
        .eq('instructions', oldInstructions);
    if (itemInstructions.error) throw itemInstructions.error;

    // 2. Pending tasks on upcoming shifts.
    const upcomingIds = (await findUpcomingShifts(businessId, supabase)).map(s => s.shift_id);
    for (const part of chunk(upcomingIds, 200)) {
        const text = await supabase
            .from('ShiftChecklistItem')
            .update({ task_text: newText }, { count: 'exact' })
            .eq('business_id', businessId)
            .eq('order_category_id', categoryId)
            .eq('status', 'pending')
            .eq('task_text', oldText)
            .in('shift_id', part);
        if (text.error) throw text.error;
        result.shiftTasks += text.count ?? 0;
        const instructions = await supabase
            .from('ShiftChecklistItem')
            .update({ instructions: newInstructions })
            .eq('business_id', businessId)
            .eq('order_category_id', categoryId)
            .eq('status', 'pending')
            .eq('instructions', oldInstructions)
            .in('shift_id', part);
        if (instructions.error) throw instructions.error;
    }
    return result;
}

/**
 * A checklist template is about to be deleted (ROSTER_AUDIT.md 9.13). Its
 * tasks are history — ticks, proof photos and compliance links must survive.
 *   - PENDING, untouched tasks on shifts that have NOT started are removed;
 *   - every other task is detached: the template / item links are cleared
 *     (the foreign keys require it) and it is kept as a task with no
 *     template, which re-sync and copy leave alone;
 *   - hand attachments of the template (ShiftTaskOverride) are forgotten.
 * Call before deleting the template's items and the template itself.
 */
export async function detachTemplateTasks(
    templateId: string,
    businessId: string,
    supabase: SupabaseClient
): Promise<{ removed: number; detached: number }> {
    const { data: items, error: itemsError } = await supabase
        .from('ChecklistTemplateItem')
        .select('item_id')
        .eq('template_id', templateId);
    if (itemsError) throw itemsError;
    const itemIds = (items || []).map((i: { item_id: string }) => i.item_id);

    let removed = 0;
    const upcomingIds = (await findUpcomingShifts(businessId, supabase)).map(s => s.shift_id);
    for (const part of chunk(upcomingIds, 200)) {
        const { count, error } = await supabase
            .from('ShiftChecklistItem')
            .delete({ count: 'exact' })
            .eq('business_id', businessId)
            .eq('source_template_id', templateId)
            .eq('status', 'pending')
            .is('proof_image_url', null)
            .is('compliance_submission_id', null)
            .in('shift_id', part);
        if (error) throw error;
        removed += count ?? 0;
    }

    // 'manual' with no template: re-sync never adds to it or treats it as
    // a default, and copy does not clone it forward.
    const detach = { source_template_id: null, source_item_id: null, attach_source: 'manual' as const };
    const { count: detached, error: detachError } = await supabase
        .from('ShiftChecklistItem')
        .update(detach, { count: 'exact' })
        .eq('business_id', businessId)
        .eq('source_template_id', templateId);
    if (detachError) throw detachError;
    // Rows linked to one of its items under another template id (older sync
    // paths) would still block the item delete.
    for (const part of chunk(itemIds, 200)) {
        const { error } = await supabase
            .from('ShiftChecklistItem')
            .update({ source_item_id: null })
            .in('source_item_id', part);
        if (error) throw error;
    }

    const { error: overrideError } = await supabase
        .from('ShiftTaskOverride')
        .delete()
        .eq('business_id', businessId)
        .eq('kind', 'attached_template')
        .eq('ref', templateId);
    if (overrideError) throw overrideError;
    if (itemIds.length > 0) {
        const { error } = await supabase
            .from('ShiftTaskOverride')
            .delete()
            .eq('business_id', businessId)
            .eq('kind', 'removed_task')
            .in('ref', itemIds.map((id: string) => `item:${id}`));
        if (error) throw error;
    }

    return { removed, detached: detached ?? 0 };
}

// ── Template item edits ─────────────────────────────────────────────────────

type SyncItem = Pick<ChecklistTemplateItem, 'item_id' | 'template_id' | 'task_text' | 'instructions' | 'is_required' | 'is_active' | 'sort_order'>
    & Partial<Pick<ChecklistTemplateItem, 'proof_image_required' | 'item_type' | 'compliance_template_id'>>;

const CATEGORY_TAG = /\[category_id:([0-9a-f-]+)\]/i;

async function loadTemplateItem(itemId: string, supabase: SupabaseClient): Promise<SyncItem | null> {
    const { data, error } = await supabase
        .from('ChecklistTemplateItem')
        .select('*')
        .eq('item_id', itemId)
        .maybeSingle();
    if (error || !data) {
        console.error('[ChecklistEngine] Template item not found for sync:', itemId, error);
        return null;
    }
    return data as SyncItem;
}

/**
 * Brings the PENDING copies of one template item on upcoming shifts in line
 * with the item. Adding and removing copies is re-sync's job; this only
 * rewrites wording and settings of copies that nobody has acted on.
 */
async function updatePendingCopiesOfItem(
    item: SyncItem,
    templateCategory: string | null | undefined,
    upcomingIds: string[],
    businessId: string,
    supabase: SupabaseClient
) {
    if (upcomingIds.length === 0) return;
    let patch: Record<string, unknown>;

    if (templateCategory === 'ordering') {
        // Ordering templates only use items tagged with a category; their
        // tasks are built per category by buildTemplateTasks.
        const tag = CATEGORY_TAG.exec(String(item.instructions ?? ''));
        if (!tag) return;
        if (item.is_active === false) {
            // Switched off: the category falls back to its default task.
            const { data: cat } = await supabase
                .from('OrderCategory')
                .select('category_name')
                .eq('category_id', tag[1])
                .maybeSingle();
            if (!cat) return;
            patch = {
                task_text: defaultOrderTaskText(cat.category_name),
                instructions: defaultOrderTaskInstructions(cat.category_name, tag[1]),
                is_required: true,
                proof_image_required: false,
                source_item_id: null,
            };
        } else {
            const base = String(item.instructions || '').replace(/\s*\[category_id:[^\]]+\]\s*/g, ' ').trim();
            patch = {
                task_text: item.task_text,
                instructions: `${base} [category_id:${tag[1]}]`,
                is_required: item.is_required,
                proof_image_required: !!item.proof_image_required,
            };
        }
    } else {
        if (item.is_active === false) return; // re-sync removes the pending copies
        patch = {
            task_text: item.task_text,
            instructions: item.instructions,
            is_required: item.is_required,
            proof_image_required: item.proof_image_required || false,
            sort_order: item.sort_order,
            item_type: item.item_type || 'task',
            compliance_template_id: item.compliance_template_id || null,
        };
    }

    for (const part of chunk(upcomingIds, 200)) {
        const { error } = await supabase
            .from('ShiftChecklistItem')
            .update(patch)
            .eq('business_id', businessId)
            .eq('source_item_id', item.item_id)
            .eq('status', 'pending')
            .is('compliance_submission_id', null)
            .in('shift_id', part);
        if (error) throw error;
    }
}

/** A template item was added: upcoming shifts that carry the template get it. */
export async function syncTemplateItemInsert(
    itemId: string,
    businessId: string,
    supabase: SupabaseClient,
    itemData?: ChecklistTemplateItem
) {
    try {
        const item = itemData ?? await loadTemplateItem(itemId, supabase);
        if (!item || item.is_active === false) return;
        // Through re-sync, so schedule, role and order-category rules apply
        // exactly as at shift creation.
        await resyncTemplateShifts([item.template_id], businessId, supabase);
    } catch (err) {
        console.error('[ChecklistEngine] Error syncing template item insert:', err);
        throw err;
    }
}

/** A template item was edited, switched off or switched back on. */
export async function syncTemplateItemUpdate(
    itemId: string,
    businessId: string,
    supabase: SupabaseClient,
    itemData?: ChecklistTemplateItem
) {
    try {
        const item = itemData ?? await loadTemplateItem(itemId, supabase);
        if (!item) return;
        await syncTemplateItemsBulk([item as ChecklistTemplateItem], businessId, supabase);
    } catch (err) {
        console.error('[ChecklistEngine] Error syncing template item update:', err);
        throw err;
    }
}

/**
 * A template item is about to be deleted: its pending, untouched copies on
 * upcoming shifts go; every other copy stays as history, unlinked from the
 * item (the foreign key requires it). Re-sync the template after the delete.
 */
export async function syncTemplateItemDelete(
    itemId: string,
    businessId: string,
    supabase: SupabaseClient
) {
    try {
        const upcomingIds = (await findUpcomingShifts(businessId, supabase)).map(s => s.shift_id);
        for (const part of chunk(upcomingIds, 200)) {
            const { error } = await supabase
                .from('ShiftChecklistItem')
                .delete()
                .eq('business_id', businessId)
                .eq('source_item_id', itemId)
                .eq('status', 'pending')
                .is('proof_image_url', null)
                .is('compliance_submission_id', null)
                .in('shift_id', part);
            if (error) throw error;
        }

        const { error: unlinkError } = await supabase
            .from('ShiftChecklistItem')
            .update({ source_item_id: null })
            .eq('source_item_id', itemId);
        if (unlinkError) throw unlinkError;

        await supabase
            .from('ShiftTaskOverride')
            .delete()
            .eq('business_id', businessId)
            .eq('kind', 'removed_task')
            .eq('ref', `item:${itemId}`);
    } catch (err) {
        console.error('[ChecklistEngine] Error syncing template item delete:', err);
        throw err;
    }
}

/**
 * Template items were edited in bulk (reorder, several edits): update their
 * pending copies, then re-sync the templates once.
 */
export async function syncTemplateItemsBulk(
    items: ChecklistTemplateItem[],
    businessId: string,
    supabase: SupabaseClient
) {
    if (!items || items.length === 0) return;
    const upcoming = await findUpcomingShifts(businessId, supabase);
    const templateIds = Array.from(new Set(items.map(i => i.template_id).filter(Boolean)));

    const { data: templates, error } = await supabase
        .from('ChecklistTemplate')
        .select('template_id, category')
        .in('template_id', templateIds);
    if (error) throw error;
    const categoryOf = new Map((templates || []).map((t: { template_id: string; category: string | null }) => [t.template_id, t.category]));

    const upcomingIds = upcoming.map(s => s.shift_id);
    for (const item of items) {
        await updatePendingCopiesOfItem(item, categoryOf.get(item.template_id), upcomingIds, businessId, supabase);
    }

    // Adds copies where missing (new or switched back on), removes pending
    // copies of switched-off items.
    await resyncTemplateShifts(templateIds, businessId, supabase, upcoming);
}

/**
 * Checks if a specific checklist item is an ordering task.
 * If yes, verifies if all today's ordering tasks are completed.
 * Returns { allowed: true } or { allowed: false, message: string }.
 */
export async function verifyOrderingTaskCompleteness(
    checklistitem: {
        task_text: string;
        source_template_id: string | null;
        business_id: string;
        shift_id: string;
        current_status?: string;
        /** Migration 002. Null only on rows created before it. */
        order_category_id?: string | null;
        /** Carries the `[category_id:…]` tag every order template writes. */
        instructions?: string | null;
    },
    supabase: SupabaseClient
): Promise<{ allowed: boolean; message?: string }> {
    // 1. Already confirmed done — nothing to re-check.
    if (checklistitem.current_status === 'done') {
        return { allowed: true };
    }

    // 2. Resolve the category.
    //
    //    Preferred: the foreign key (migration 002). Its presence also proves
    //    this IS an ordering task, so no text sniffing is needed.
    let categoryId: string | null = checklistitem.order_category_id ?? null;

    //    Next: the category tag in the instructions — the same source the
    //    "Go to Orders" link uses (lib/orders/shift-link.ts), so the link and
    //    this gate agree even after a category is renamed.
    if (!categoryId) {
        const tagged = /\[category_id:([0-9a-f-]{36})\]/i.exec(String(checklistitem.instructions ?? ''));
        if (tagged) categoryId = tagged[1];
    }

    if (!categoryId) {
        // Legacy path for rows predating migration 002. Measured at 21 rows,
        // all on shifts that have already ended.
        let isOrdering =
            checklistitem.task_text?.toLowerCase().includes('ordering') ||
            checklistitem.task_text?.toLowerCase().includes('order guide') ||
            checklistitem.task_text?.startsWith('Order ');

        if (!isOrdering && checklistitem.source_template_id) {
            const { data: template } = await supabase
                .from('ChecklistTemplate')
                .select('category')
                .eq('template_id', checklistitem.source_template_id)
                .maybeSingle();
            if (template?.category?.toLowerCase() === 'ordering') {
                isOrdering = true;
            }
        }

        // Genuinely not an ordering task — nothing for this gate to say.
        if (!isOrdering) return { allowed: true };

        const categoryName = checklistitem.task_text?.startsWith('Order ')
            ? checklistitem.task_text.substring(6).trim()
            : '';

        if (categoryName) {
            const { data: category } = await supabase
                .from('OrderCategory')
                .select('category_id')
                .eq('business_id', checklistitem.business_id)
                .eq('category_name', categoryName)
                .eq('is_active', true)
                .eq('is_archived', false)
                .maybeSingle();
            categoryId = category?.category_id ?? null;
        }
    }

    // 3. An ordering task whose category cannot be resolved.
    //
    //    FAIL CLOSED. This used to `return { allowed: true }`, which is how a
    //    renamed category or a freely-named task silently switched the gate off.
    //    The message names the real problem so it is actionable — a manager can
    //    reassign the category, mark the task N/A, or record clock-out manually.
    if (!categoryId) {
        console.warn(
            `[verifyOrderingTaskCompleteness] Unresolvable category for task "${checklistitem.task_text}" ` +
            `on shift ${checklistitem.shift_id} — blocking.`
        );
        return {
            allowed: false,
            message:
                `This ordering task is not linked to an order category, so its orders cannot be verified. ` +
                `Ask a manager to relink or clear the task.`,
        };
    }

    // 4. Fetch the shift to get its date.
    const { data: shift } = await supabase
        .from('Shift')
        .select('shift_date')
        .eq('shift_id', checklistitem.shift_id)
        .single();

    if (!shift) {
        // Also fail closed: a task cannot be verified against a shift that will
        // not load. Previously waved through.
        return {
            allowed: false,
            message: 'Could not load this shift to verify its orders. Please try again or ask a manager.',
        };
    }

    // 5. Query if there is a finalized report for this category and shift date
    // The query already filters business, date and category, so only the shift
    // still has to match. Semantics preserved exactly: a report with no shift_id
    // matches no shift, so a confirmation made outside a shift does not clear a
    // shift's task.
    const reports = await fetchOrderReports(
        supabase,
        checklistitem.business_id,
        shift.shift_date,
        categoryId
    );

    const targetShiftId = checklistitem.shift_id || null;
    const hasReport = reports.some(r => (r.shift_id || null) === targetShiftId);

    if (!hasReport) {
        return {
            allowed: false,
            message: `Cannot mark ordering checklist task as done. You still have pending items in Today's Orders for "${checklistitem.task_text.replace(/^Order /, '')}". Please confirm the order on the ordering page.`
        };
    }

    return { allowed: true };
}

/**
 * Automatically checks if all daily order tasks for a given shift and category
 * are completed, and if so, marks the corresponding checklist task as 'done'.
 * If they are not all completed, sets the status back to 'pending'.
 */
export interface ChecklistStatusResult {
    /** False when the sync failed. Callers should surface this, not ignore it. */
    ok: boolean;
    /** True when the checklist item's status actually changed. */
    changed: boolean;
    status?: string;
    /** True when a demotion was deliberately skipped because a person completed the task. */
    skippedManualDemotion?: boolean;
    error?: string;
}

export async function autoUpdateChecklistStatus(
    shiftId: string,
    categoryId: string,
    supabase: SupabaseClient
): Promise<ChecklistStatusResult> {
    try {
        // 1. Get the category name
        const { data: category } = await supabase
            .from('OrderCategory')
            .select('category_name')
            .eq('category_id', categoryId)
            .single();

        if (!category) return { ok: true, changed: false };

        // 2. Fetch the shift details to get the date
        const { data: shift } = await supabase
            .from('Shift')
            .select('shift_date, business_id')
            .eq('shift_id', shiftId)
            .single();

        if (!shift) return { ok: true, changed: false };

        // 3. Query if there is a finalized report for this category and shift date
        const reports = await fetchOrderReports(
            supabase,
            shift.business_id,
            shift.shift_date,
            categoryId
        );

        const targetShiftId = shiftId || null;
        const allCompleted = reports.some(r => (r.shift_id || null) === targetShiftId);

        // 4. Find the matching ShiftChecklistItem.
        //
        // Preferred: the order_category_id foreign key (migration 002). The old
        // approach rebuilt `Order ${category_name}` and matched on text, which
        // broke the moment a category was renamed or a task was named freely.
        //
        // NOTE: no `is_active` filter — ShiftChecklistItem has no such column
        // (it belongs to ChecklistTemplateItem). Filtering on it made this query
        // error on every call, and the catch below swallowed it, so this function
        // never once updated a checklist item.
        let { data: checklistItem, error: itemError } = await supabase
            .from('ShiftChecklistItem')
            .select('checklist_item_id, status, completed_by')
            .eq('shift_id', shiftId)
            .eq('order_category_id', categoryId)
            .maybeSingle();

        if (itemError) throw itemError;

        // Legacy fallback for rows predating migration 002.
        if (!checklistItem) {
            const legacy = await supabase
                .from('ShiftChecklistItem')
                .select('checklist_item_id, status, completed_by')
                .eq('shift_id', shiftId)
                .eq('task_text', `Order ${category.category_name}`)
                .maybeSingle();

            if (legacy.error) throw legacy.error;
            checklistItem = legacy.data;
        }

        if (!checklistItem) return { ok: true, changed: false };

        const desired = allCompleted ? 'done' : 'pending';

        if (checklistItem.status === desired) {
            return { ok: true, changed: false, status: desired };
        }

        // Never demote a task a person completed by hand. Manual completion always
        // stamps `completed_by` (see app/api/shift/[id]/checklist/[itemId]/route.ts),
        // and clearing a task back to pending nulls it — so a non-null value means
        // a human marked this done and only a human should undo it.
        if (desired === 'pending' && checklistItem.completed_by !== null) {
            console.warn(
                `[autoUpdateChecklistStatus] Skipping demotion of manually-completed item ` +
                `${checklistItem.checklist_item_id} (shift=${shiftId}, category=${categoryId}).`
            );
            return {
                ok: true,
                changed: false,
                status: checklistItem.status,
                skippedManualDemotion: true,
            };
        }

        const { error: updateError } = await supabase
            .from('ShiftChecklistItem')
            .update(
                desired === 'done'
                    ? { status: 'done', completed_at: new Date().toISOString() }
                    : { status: 'pending', completed_at: null }
            )
            .eq('checklist_item_id', checklistItem.checklist_item_id);

        if (updateError) throw updateError;

        return { ok: true, changed: true, status: desired };
    } catch (err: any) {
        // Returned rather than swallowed: callers must surface this. A silent
        // failure here is what hid the bug above for the lifetime of the feature.
        console.error(
            `[autoUpdateChecklistStatus] Failed for shift=${shiftId} category=${categoryId}:`,
            err?.message ?? err
        );
        return { ok: false, changed: false, error: err?.message ?? String(err) };
    }
}





/**
 * Shifts of a type that have not started yet — the ones a change to that
 * type's templates can still be applied to.
 */
export async function findUpcomingShiftIdsOfType(
    businessId: string,
    shiftType: string,
    supabase: SupabaseClient
): Promise<string[]> {
    const tz = await getBusinessTimezone(businessId);
    const nowStr = new Date().toISOString();
    const nowTs = `${getDateInTimezone(nowStr, tz)}T${getTimeInTimezone(nowStr, tz)}:00`;

    const ids: string[] = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase
            .from('Shift')
            .select('shift_id')
            .eq('business_id', businessId)
            // Escaped: ilike treats % and _ as wildcards.
            .ilike('shift_type', shiftType.replace(/[\\%_]/g, c => '\\' + c))
            .gt('start_time', nowTs)
            .order('start_time', { ascending: true })
            .range(from, from + PAGE - 1);
        if (error) throw error;
        ids.push(...(data || []).map((s: { shift_id: string }) => s.shift_id));
        if (!data || data.length < PAGE) break;
    }
    return ids;
}
