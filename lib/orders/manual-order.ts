/**
 * Manual orders: ordering a category that is NOT one of the tasks on your
 * shift today — you noticed the milk is low, the person rostered for it is
 * off sick, a delivery came short.
 *
 * The rules, all checked by the server (GET /api/daily-orders?manual=1,
 * POST /api/order-reports with `manual: true`):
 *
 *   - today only, by the business clock, and clocked in — the same as any
 *     order placed by staff;
 *   - against the person's OWN published shift today. The report needs a
 *     shift (the unique key is business, category, date, shift), and binding
 *     it to theirs keeps it out of everyone else's view of the category;
 *   - only a category NOT already a task on that shift. A category that is a
 *     task is ordered the normal way, which ticks the task. A manual order
 *     ticks nothing, creates no task and removes none — the task system never
 *     sees it;
 *   - the category's own limits still apply: responsible role and liquor.
 *
 * Owners are not shift-bound (requiresOrderShift) and already see every
 * category, so manual mode is not for them.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { requiresOrderShift } from '@/lib/order-guide-engine';

/** The `[category_id:<uuid>]` tag the order templates write into instructions. */
const CATEGORY_TAG = /\[category_id:([a-f0-9-]+)\]/i;

export interface OrderingUser {
    role: string;
    can_order_liquor?: boolean | null;
}

export interface OrderableCategory {
    category_id: string;
    category_name: string;
    responsible_role?: string | null;
}

/**
 * May this person order this category at all? The same two limits the
 * Orders list applies (daily-orders GET): liquor needs the owner or the
 * can_order_liquor flag, and a category's responsible role is a floor.
 */
export function canOrderCategory(user: OrderingUser, category: OrderableCategory): boolean {
    const name = category.category_name.toLowerCase().trim();
    if (name.includes('liquor') && user.role !== 'owner' && !user.can_order_liquor) return false;

    const respRole = category.responsible_role ?? 'employee';
    if (respRole === 'owner' && user.role !== 'owner') return false;
    if (respRole === 'manager' && user.role !== 'owner' && user.role !== 'manager') return false;
    return true;
}

/** Is manual ordering something this role does? Everyone shift-bound. */
export function canPlaceManualOrders(role: string | null | undefined): boolean {
    return requiresOrderShift(role);
}

/**
 * The order categories that are tasks on this shift, matched the three ways
 * the daily-orders GET and the clock-out gate match them: the category foreign
 * key, the `[category_id:…]` tag on the template item, and the legacy
 * "Order <name>" task text.
 */
export async function orderCategoryIdsOnShift(
    supabase: SupabaseClient,
    businessId: string,
    shiftId: string,
    categories: OrderableCategory[]
): Promise<Set<string>> {
    const onShift = new Set<string>();

    const { data, error } = await supabase
        .from('ShiftChecklistItem')
        .select('task_text, order_category_id, source_item_id')
        .eq('business_id', businessId)
        .eq('shift_id', shiftId);
    if (error) throw error;
    const items = (data ?? []) as Array<{ task_text: string | null; order_category_id: string | null; source_item_id: string | null }>;
    if (items.length === 0) return onShift;

    const sourceIds = [...new Set(items.map((i) => i.source_item_id).filter((id): id is string => !!id))];
    const tagBySource = new Map<string, string>();
    if (sourceIds.length > 0) {
        const { data: templateItems } = await supabase
            .from('ChecklistTemplateItem')
            .select('item_id, instructions')
            .in('item_id', sourceIds);
        for (const t of (templateItems ?? []) as Array<{ item_id: string; instructions: string | null }>) {
            const match = CATEGORY_TAG.exec(String(t.instructions ?? ''));
            if (match) tagBySource.set(t.item_id, match[1]);
        }
    }

    const byName = new Map(categories.map((c) => [c.category_name.toLowerCase().trim(), c.category_id]));
    for (const item of items) {
        if (item.order_category_id) onShift.add(item.order_category_id);
        const tagged = item.source_item_id ? tagBySource.get(item.source_item_id) : undefined;
        if (tagged) onShift.add(tagged);
        const text = String(item.task_text ?? '').trim().toLowerCase();
        if (text.startsWith('order ')) {
            const id = byName.get(text.slice(6).trim());
            if (id) onShift.add(id);
        }
    }
    return onShift;
}

/**
 * The caller's own published shift today, resolved the way the attendance and
 * order-report routes resolve it (the active one, else the closest).
 */
export async function ownShiftOnDate(
    supabase: SupabaseClient,
    businessId: string,
    employeeId: string | undefined,
    date: string,
    timezone: string
): Promise<{ shift_id: string } | null> {
    if (!employeeId) return null;
    const { data: shifts, error } = await supabase
        .from('Shift')
        .select('shift_id, start_time, end_time')
        .eq('business_id', businessId)
        .eq('employee_id', employeeId)
        .eq('shift_status', 'published')
        .or(`shift_date.eq.${date},shift_date.eq.${date}T00:00:00`);
    if (error) throw error;

    const { resolveActiveOrClosestShift } = await import('@/lib/shift-utils');
    return resolveActiveOrClosestShift(shifts ?? [], timezone);
}

/**
 * Why a manual order of this category on this shift is refused, or null when
 * it may go ahead. Shared by the ordering screen's GET and the confirmation.
 */
export async function manualOrderProblem(
    supabase: SupabaseClient,
    params: {
        user: OrderingUser;
        businessId: string;
        shiftId: string | null;
        date: string;
        today: string;
        category: OrderableCategory;
    }
): Promise<string | null> {
    const { user, businessId, shiftId, date, today, category } = params;

    if (!canPlaceManualOrders(user.role)) {
        return 'Owners order every category from the Orders page; manual orders are for rostered staff.';
    }
    if (date !== today) {
        return 'A manual order can only be placed for today.';
    }
    if (!shiftId) {
        return 'You need a published shift today to place a manual order. Ask a manager to roster it.';
    }
    if (!canOrderCategory(user, category)) {
        return 'You are not authorised to order this category.';
    }
    const onShift = await orderCategoryIdsOnShift(supabase, businessId, shiftId, [category]);
    if (onShift.has(category.category_id)) {
        return 'This category is already a task on your shift. Open it from your Orders list instead.';
    }
    return null;
}
