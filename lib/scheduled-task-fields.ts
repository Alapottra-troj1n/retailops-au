import { validateDueTimes, validateMonthlyWindow, validateRemindEvery } from '@/lib/scheduled-tasks';

/**
 * The due-time fields of a template task from a create/update body
 * (migration 069). Only the keys present are returned, so an update that
 * does not mention them leaves them alone.
 *
 * Due times go on plain tasks and compliance logs. Not on a Sales Entry (each
 * person's own end-of-shift job) and not on an ordering template (its rows are
 * order categories).
 */
export function readScheduleFields(
    body: Record<string, unknown>,
    ctx: { itemType: string | null | undefined; templateCategory: string | null | undefined },
): { fields: { due_times?: unknown; remind_every_minutes?: number } } | { error: string } {
    const fields: { due_times?: unknown; remind_every_minutes?: number } = {};
    if ('due_times' in body) {
        const v = validateDueTimes(body.due_times);
        if ('error' in v) return v;
        if (v.value && ctx.itemType === 'sales_entry') return { error: 'A Sales Entry task cannot have due times.' };
        if (v.value && ctx.templateCategory === 'ordering') return { error: 'Order templates cannot have due times.' };
        fields.due_times = v.value;
    }
    if ('remind_every_minutes' in body && body.remind_every_minutes !== null && body.remind_every_minutes !== undefined) {
        const r = validateRemindEvery(body.remind_every_minutes);
        if ('error' in r) return r;
        fields.remind_every_minutes = r.value;
    }
    return { fields };
}

const WINDOW_KEYS = ['window_start_day', 'window_due_day', 'window_due_time'] as const;
type WindowFields = { window_start_day?: number | null; window_due_day?: number | null; window_due_time?: string | null };

/**
 * A Monthly template's deadline window from a create/update body (migration
 * 069). Only Monthly templates have one: any other category clears it. A
 * Monthly update that does not mention the window leaves it alone.
 */
export function readWindowFields(
    body: Record<string, unknown>,
    category: string | null | undefined,
): { fields: WindowFields } | { error: string } {
    if (category !== 'monthly') return { fields: { window_start_day: null, window_due_day: null, window_due_time: null } };
    if (!WINDOW_KEYS.some((k) => k in body)) return { fields: {} };
    const v = validateMonthlyWindow(body);
    if ('error' in v) return v;
    return {
        fields: v.value
            ? { window_start_day: v.value.start_day, window_due_day: v.value.due_day, window_due_time: v.value.due_time }
            : { window_start_day: null, window_due_day: null, window_due_time: null },
    };
}
