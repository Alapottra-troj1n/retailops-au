import { SupabaseClient } from '@supabase/supabase-js';
import { DailyOrderTaskInsert, OrderGuideItem, StockStatus, ShiftChecklistItemInsert } from '@/types/database';
import { createNotification } from '@/lib/notifications';
import { createAdminClient } from '@/lib/supabase/admin';

/**
 * Core engine for the Product Order Guide module.
 * Follows the same pattern as checklist-engine.ts.
 */

// ─────────────────────────────────────────────────────────────
// 1. Min/Max calculation logic (moved to order-guide-utils.ts)
// ─────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────
// 2. Auto-detect if a shift has ordering responsibility
// ─────────────────────────────────────────────────────────────

/**
 * Checks if a rostered shift has an ordering task by looking at its
 * checklist items and their source template categories.
 *
 * Auto-detect rule: if any source template has category = 'ordering'
 * (case-insensitive), the shift is considered to have ordering responsibility.
 *
 * No flag needed on Shift — this is derived from the template data.
 */
export async function detectShiftHasOrdering(
    shiftId: string,
    supabase: SupabaseClient
): Promise<boolean> {
    try {
        // Get all distinct source_template_ids used on this shift
        const { data: shiftItems, error } = await supabase
            .from('ShiftChecklistItem')
            .select('source_template_id')
            .eq('shift_id', shiftId)
            .not('source_template_id', 'is', null);

        if (error || !shiftItems || shiftItems.length === 0) return false;

        const templateIds = [...new Set(
            shiftItems
                .map(i => i.source_template_id)
                .filter(Boolean)
        )];

        if (templateIds.length === 0) return false;

        // Check if any of those templates has category = 'ordering'
        const { data: templates, error: tplError } = await supabase
            .from('ChecklistTemplate')
            .select('template_id, category')
            .in('template_id', templateIds);

        if (tplError || !templates) return false;

        return templates.some(t =>
            typeof t.category === 'string' &&
            t.category.toLowerCase() === 'ordering'
        );
    } catch (err) {
        console.error('[OrderGuideEngine] detectShiftHasOrdering error:', err);
        return false;
    }
}

// ─────────────────────────────────────────────────────────────
// 3. Generate daily order tasks (idempotent)
// ─────────────────────────────────────────────────────────────

/**
 * Generates DailyOrderTask rows for a given date and business.
 * Only creates tasks for:
 *   - Active categories
 *   - Active products
 *   - Products whose order_days includes today (or order_frequency = 'daily')
 *
 * Idempotent: skips products that already have a task for today
 * (enforced by UNIQUE constraint on business_id + item_id + order_date).
 *
 * Optionally links tasks to a specific shift_id.
 */
export interface GenerateOrderTasksResult {
    created: number;
    skipped: number;
    templateCreated: boolean;
    templateName: string | null;
    shiftsAssigned: number;
}

export async function generateDailyOrderTasks(
    businessId: string,
    date: string,          // 'YYYY-MM-DD'
    supabase: SupabaseClient,
    shiftId?: string,
    createdById?: string,
    forceCategoryIds?: string[]   // Optional: bypass order_days check for these category IDs
): Promise<GenerateOrderTasksResult> {
    try {
        const dayName = getDayAbbreviation(new Date(date));

        const { data: categories, error: catError } = await supabase
            .from('OrderCategory')
            .select(`
                category_id,
                order_days,
                default_supplier_id,
                items:OrderGuideItem(
                    item_id,
                    supplier_id,
                    min_stock_qty,
                    max_stock_qty,
                    default_order_qty,
                    is_active
                )
            `)
            .eq('business_id', businessId)
            .eq('is_active', true)
            .eq('is_archived', false);

        if (catError) throw catError;
        if (!categories || categories.length === 0) {
            return { created: 0, skipped: 0, templateCreated: false, templateName: null, shiftsAssigned: 0 };
        }

        const tasksToInsert: DailyOrderTaskInsert[] = [];

        for (const cat of categories) {
            if (forceCategoryIds) {
                if (!forceCategoryIds.includes(cat.category_id)) continue;
            } else {
                if (!shouldOrderToday(cat, dayName)) continue;
            }

            const items = (cat.items as any[]) || [];
            for (const item of items) {
                if (!item.is_active) continue;

                // We set supplier_id to null because the database constraint DailyOrderTask_supplier_id_fkey
                // references the empty/unused Supplier table instead of OrderSupplier.
                // The API route resolves the supplier dynamically from the item or category.
                tasksToInsert.push({
                    business_id:       businessId,
                    order_date:        date,
                    category_id:       cat.category_id,
                    item_id:           item.item_id,
                    supplier_id:       null,
                    suggested_qty:     null,   // Calculated when manager enters stock qty
                    current_stock_qty: null,
                    final_qty:         null,
                    stock_status:      'not_checked',
                    order_status:      'pending',
                    ordered_by:        null,
                    ordered_at:        null,
                    comment_reason:    null,
                    order_reference:   null,
                    shift_id:          null,
                });
            }
        }

        if (tasksToInsert.length === 0) {
            return { created: 0, skipped: 0, templateCreated: false, templateName: null, shiftsAssigned: 0 };
        }

        // Check which tasks already exist for this business on THIS specific date (shared checklist tasks have shift_id = null)
        const { data: existingTasks, error: existError } = await supabase
            .from('DailyOrderTask')
            .select('item_id')
            .eq('business_id', businessId)
            .eq('order_date', date)
            .is('shift_id', null);

        if (existError) throw existError;

        const existingItemIds = new Set((existingTasks || []).map(t => t.item_id));

        // Filter out items already generated for this date
        const newTasks = tasksToInsert.filter(task => !existingItemIds.has(task.item_id));

        let created = 0;
        if (newTasks.length > 0) {
            const { data: inserted, error: insertError } = await supabase
                .from('DailyOrderTask')
                .insert(newTasks)
                .select('order_task_id');

            if (insertError) throw insertError;
            created = inserted?.length ?? 0;
        }

        const skipped = tasksToInsert.length - newTasks.length;
        console.log(`[OrderGuideEngine] Generated ${created} tasks for ${date} (${skipped} already existed for this date)`);
        return { created, skipped, templateCreated: false, templateName: null, shiftsAssigned: 0 };
    } catch (err) {
        console.error('[OrderGuideEngine] generateDailyOrderTasks error:', err);
        throw err;
    }
}

// ─────────────────────────────────────────────────────────────
// 3b. Order report lookup (shared)
// ─────────────────────────────────────────────────────────────

export interface OrderReportRow {
    category_id: string;
    order_date: string;
    /** Null when the order was confirmed outside any shift context. */
    shift_id: string | null;
}

/**
 * Fetch confirmed order reports for a business on a given date.
 *
 * Reads the OrderReport table (migration 001). Previously these lived as
 * AuditLog rows with table_name = 'OrderReport' — the audit log doubling as a
 * primary data store, which routine log pruning would have silently erased,
 * un-completing historical orders and re-blocking staff at clock-out.
 *
 * That also removes the JSONB-accessor fallback this function used to carry:
 * order_date and shift_id are real indexed columns now, so there is no
 * uncertain filter to guard against.
 *
 * Errors propagate. Callers feed a FAIL-CLOSED gate and must not mistake a
 * failed lookup for "no orders outstanding".
 */
export async function fetchOrderReports(
    supabase: SupabaseClient,
    businessId: string,
    date: string,
    categoryId?: string
): Promise<OrderReportRow[]> {
    // `manual` read from the payload (not the is_manual column of migration
    // 067) so this works whether or not that migration has run.
    let query = supabase
        .from('OrderReport')
        .select('category_id, order_date, shift_id, manual:payload->manual')
        .eq('business_id', businessId)
        .eq('order_date', String(date).slice(0, 10));

    if (categoryId) query = query.eq('category_id', categoryId);

    const { data, error } = await query;
    if (error) throw error;

    // Every caller asks "is this shift's ORDERING TASK done?" (clock-out gate,
    // task tick, task re-sync). A manual order is by definition not the task's
    // order: since migration 067 a manual order and a task order of the same
    // category can both exist on one shift, and the manual one must not clear
    // the task an admin assigned afterwards.
    return ((data ?? []) as Array<OrderReportRow & { manual?: unknown }>)
        .filter(r => r.manual !== true)
        .map(({ category_id, order_date, shift_id }) => ({ category_id, order_date, shift_id }));
}

// ─────────────────────────────────────────────────────────────
// 4. Validate order completion before clock-out
// ─────────────────────────────────────────────────────────────

export interface OrderCompletionResult {
    hasOrderingTasks: boolean;  // False if shift has no ordering responsibility
    blocked: boolean;           // True if required tasks are still pending
    pendingCount: number;
    pendingCategories: string[];
    /**
     * True when `blocked` is the result of a failed check rather than genuinely
     * outstanding work. Callers must phrase this differently to the employee — it
     * is a system fault, not something they can resolve by completing tasks — and
     * it is the signal to escalate to a manager override.
     */
    systemError?: boolean;
}

/**
 * Checks if all DailyOrderTask rows for a given shift/date are in a
 * terminal state (ordered, not_required, or issue with reason).
 *
 * Returns blocked = false if the shift has no ordering tasks at all.
 * Non-blocking: returns the count so the UI can warn without hard-blocking.
 */
export async function validateOrderCompletion(
    businessId: string,
    date: string,
    shiftId: string,
    supabase: SupabaseClient
): Promise<OrderCompletionResult> {
    try {
        const hasOrdering = await detectShiftHasOrdering(shiftId, supabase);
        if (!hasOrdering) {
            return { hasOrderingTasks: false, blocked: false, pendingCount: 0, pendingCategories: [] };
        }

        // Fetch tasks
        const { data: tasks, error } = await supabase
            .from('DailyOrderTask')
            .select(`
                order_status,
                comment_reason,
                category_id,
                category:OrderCategory(category_name)
            `)
            .eq('business_id', businessId)
            .eq('order_date', date)
            .eq('shift_id', shiftId);

        if (error) throw error;
        if (!tasks || tasks.length === 0) {
            return { hasOrderingTasks: true, blocked: false, pendingCount: 0, pendingCategories: [] };
        }

        // Which categories already have a confirmed order report for this date.
        const reports = await fetchOrderReports(supabase, businessId, date);
        const confirmedCategoryIds = new Set<string>(reports.map(r => r.category_id));

        const pendingTasks = tasks.filter(t => {
            // If the category for this task has already been confirmed/reported today, it does not block clock-out
            if (confirmedCategoryIds.has((t as any).category_id)) return false;

            if (t.order_status === 'pending') return true;
            // Issue without a reason counts as still pending
            if (t.order_status === 'issue' && (!t.comment_reason || t.comment_reason.trim() === '')) return true;
            return false;
        });

        const pendingCategories = [...new Set(
            pendingTasks
                .map(t => (t.category as any)?.category_name)
                .filter(Boolean)
        )];

        return {
            hasOrderingTasks: true,
            blocked: pendingTasks.length > 0,
            pendingCount: pendingTasks.length,
            pendingCategories,
        };
    } catch (err) {
        // FAIL CLOSED. This gate stands between an employee and clocking out with
        // unfinished ordering tasks. Previously any transient database error
        // returned `blocked: false` and waved them through silently.
        console.error('[OrderGuideEngine] validateOrderCompletion error — failing closed:', err);
        return {
            hasOrderingTasks: true,
            blocked: true,
            pendingCount: 0,
            pendingCategories: [],
            systemError: true,
        };
    }
}

// ─────────────────────────────────────────────────────────────
// 5. Notifications
// ─────────────────────────────────────────────────────────────

/**
 * Sends an ORDER_REMINDER or ORDER_CUTOFF_REMINDER notification
 * to a user (manager/owner).
 */
export async function notifyOrderStatus(
    userId: string,
    businessId: string,
    type: 'clock_in' | 'clock_out' | 'cutoff',
    context?: {
        pendingCount?: number;
        categories?: string[];
        shiftId?: string;
        /** Stored as entity_id, so a cron can tell it already reminded about it. */
        categoryId?: string;
        /** Callers without a user session (cron) must pass the admin client. */
        supabaseClient?: SupabaseClient;
    }
) {
    const pending = context?.pendingCount ?? 0;
    const cats    = context?.categories?.join(', ') ?? '';

    const configs = {
        clock_in: {
            notifType: 'ORDER_REMINDER' as const,
            title:   '📦 Ordering Tasks',
            message: `You have ordering tasks to complete today. Open Today\'s Orders to get started.`,
        },
        clock_out: {
            notifType: 'ORDER_REMINDER' as const,
            title:   '⚠️ Orders Incomplete',
            message: `You have ${pending} pending order${pending !== 1 ? 's' : ''} (${cats}). Please mark each as Ordered, Not Required, or Issue before clocking out.`,
        },
        cutoff: {
            notifType: 'ORDER_CUTOFF_REMINDER' as const,
            title:   '⏰ Supplier Cut-Off Soon',
            message: `Reminder: Some orders are still pending before cut-off time${cats ? ` — ${cats}` : ''}.`,
        },
    };

    const { notifType, title, message } = configs[type];

    // The link has to be BOTH role-correct and shift-carrying.
    //
    // It previously chose between the two: with a shiftId it produced
    // `/orders?shift_id=…`, and there is no `/orders` route — only
    // /employee/orders, /manager/orders and /owner/orders. So every
    // notification that knew the shift, which is every clock-in and blocked
    // clock-out reminder an employee receives, was a 404. The role-only
    // branches were correct but unreachable whenever a shift was known.
    //
    // Carrying the shift matters beyond deep-linking: the ordering screen
    // passes it to the confirmation, which binds the OrderReport to that shift,
    // which is what clears the employee's checklist task at clock-out.
    let linkUrl = '/employee/orders';
    try {
        const supabaseAdmin = createAdminClient();
        const { data: userRec } = await supabaseAdmin
            .from('User')
            .select('role')
            .eq('user_id', userId)
            .maybeSingle();

        const base =
            userRec?.role === 'owner' ? '/owner/orders'
            : (userRec?.role === 'manager' || userRec?.role === 'supervisor') ? '/manager/orders'
            : '/employee/orders';

        linkUrl = context?.shiftId
            ? `${base}?shift_id=${encodeURIComponent(context.shiftId)}`
            : base;
    } catch (err) {
        console.error('[notifyOrderStatus] Failed to resolve role for linkUrl:', err);
    }

    await createNotification({
        business_id:  businessId,
        user_ids:     [userId],
        type:         notifType,
        title,
        message,
        entity_type:  context?.categoryId ? 'order_category' : 'order',
        entity_id:    context?.categoryId ?? null,
        link_url:     linkUrl,
        supabaseClient: context?.supabaseClient,
    });
}

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────

/** Returns 3-letter day abbreviation: Mon, Tue, Wed, Thu, Fri, Sat, Sun */
export function getDayAbbreviation(date: Date): string {
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getUTCDay()];
}

/**
 * Determines if a category should be ordered today based on its scheduled order days.
 * If no specific order days are set, it defaults to true (meaning order daily).
 */
export function shouldOrderToday(
    category: { order_days?: string[] | null },
    todayAbbr: string
): boolean {
    const days = category.order_days ?? [];
    return days.length === 0 || days.includes(todayAbbr);
}

/**
 * Is a category ordered on this calendar date ('YYYY-MM-DD' or a stored shift
 * date/timestamp)? The one rule for the order guide, shift order tasks
 * (checklist-engine buildTemplateTasks) and the cut-off reminder. The date is
 * a business-local calendar date, read as such — never through local time.
 */
export function categoryOrdersOnDate(
    category: { order_days?: string[] | null },
    date: string
): boolean {
    const day = String(date).slice(0, 10);
    return shouldOrderToday(category, getDayAbbreviation(new Date(`${day}T00:00:00Z`)));
}

/**
 * Must this person place orders against one of their own published shifts?
 *
 * Everyone except the owner. The order-report confirmation refuses a
 * non-owner without a shift, so the ordering screens have to apply the same
 * gate — otherwise a custom-role or supervisor user was shown every category,
 * filled in an order and was then refused at Confirm (ROSTER_AUDIT.md 9.24).
 */
export function requiresOrderShift(role: string | null | undefined): boolean {
    return role !== 'owner';
}

/**
 * Is a category's supplier cut-off coming up and still worth a reminder?
 * Due today (order_days), with a cut-off inside [now, now + windowMinutes]
 * by the business clock. A window that would cross midnight is not due.
 */
export function isCutoffReminderDue(
    category: { order_days?: string[] | null; cutoff_time?: string | null },
    today: string,
    nowHHMM: string,
    windowMinutes = 30
): boolean {
    if (!category.cutoff_time) return false;
    if (!categoryOrdersOnDate(category, today)) return false;
    const [h, m] = nowHHMM.split(':').map(Number);
    const end = h * 60 + m + windowMinutes;
    if (end >= 24 * 60) return false;
    const endHHMM = `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
    const cutoff = String(category.cutoff_time).slice(0, 5);
    return cutoff >= nowHHMM && cutoff <= endHHMM;
}

/**
 * Automatically synchronizes DailyOrderTask checklists when a product item is added, updated, or deleted.
 * 
 * - If product is deleted or set to inactive:
 *   Deletes any pending DailyOrderTask for this product for today.
 * - If product is added or set to active:
 *   If today's daily orders are already generated for this category (i.e. at least one task exists for this category today),
 *   create a new pending DailyOrderTask for this product.
 * - If product's min/max stock limits are changed:
 *   If a DailyOrderTask exists for today, and stock was already checked (current_stock_qty is not null),
 *   recalculate the suggested quantity and stock status using the new limits.
 */
export async function syncDailyOrdersAfterProductChange(
    businessId: string,
    categoryId: string,
    itemId: string,
    action: 'create' | 'update' | 'delete',
    supabase: SupabaseClient,
    updates?: { is_active?: boolean; min_stock_qty?: number; max_stock_qty?: number; default_order_qty?: number }
) {
    try {
        const { getBusinessTimezone } = await import('@/lib/auth');
        const { getDateInTimezone } = await import('@/lib/timezone-utils');
        
        // 1. Get today's date in business timezone
        const timezone = await getBusinessTimezone(businessId) || 'Australia/Sydney';
        const todayStr = getDateInTimezone(new Date().toISOString(), timezone);
        
        console.log(`[OrderGuideEngine] Syncing daily tasks for product ${itemId} on ${todayStr} (action: ${action})`);

        if (action === 'delete' || (action === 'update' && updates?.is_active === false)) {
            // Delete pending task for today
            const { error } = await supabase
                .from('DailyOrderTask')
                .delete()
                .eq('business_id', businessId)
                .eq('item_id', itemId)
                .eq('order_date', todayStr)
                .eq('order_status', 'pending'); // only delete if it's still pending
            if (error) console.error('[OrderGuideEngine] Failed to delete synced tasks:', error);
        } else if (action === 'create' || (action === 'update' && updates?.is_active === true)) {
            // Check if tasks are already generated for this category today
            const { data: existingTasks, error: checkError } = await supabase
                .from('DailyOrderTask')
                .select('order_task_id')
                .eq('business_id', businessId)
                .eq('category_id', categoryId)
                .eq('order_date', todayStr)
                .limit(1);

            if (checkError) throw checkError;

            // If tasks already exist for this category today, generate task for this product
            if (existingTasks && existingTasks.length > 0) {
                // Ensure no task exists already
                const { data: dupTask } = await supabase
                    .from('DailyOrderTask')
                    .select('order_task_id')
                    .eq('business_id', businessId)
                    .eq('item_id', itemId)
                    .eq('order_date', todayStr)
                    .maybeSingle();

                if (!dupTask) {
                    const { error: insertError } = await supabase
                        .from('DailyOrderTask')
                        .insert({
                            business_id: businessId,
                            order_date: todayStr,
                            category_id: categoryId,
                            item_id: itemId,
                            supplier_id: null,
                            suggested_qty: null,
                            current_stock_qty: null,
                            final_qty: null,
                            stock_status: 'not_checked',
                            order_status: 'pending',
                            ordered_by: null,
                            ordered_at: null,
                            comment_reason: null,
                            order_reference: null,
                            shift_id: null
                        });
                    if (insertError) console.error('[OrderGuideEngine] Failed to insert synced task:', insertError);
                }
            }
        } else if (action === 'update') {
            // If min/max limits changed, update suggested quantities on today's task
            if (updates?.min_stock_qty !== undefined || updates?.max_stock_qty !== undefined) {
                const { data: task, error: fetchError } = await supabase
                    .from('DailyOrderTask')
                    .select('*')
                    .eq('business_id', businessId)
                    .eq('item_id', itemId)
                    .eq('order_date', todayStr)
                    .maybeSingle();

                if (fetchError) throw fetchError;

                if (task && task.current_stock_qty !== null) {
                    const { calculateSuggestedQty } = await import('./order-guide-utils');
                    // We need min_stock_qty and max_stock_qty
                    // Find values from updates or fall back to DB
                    let min = updates.min_stock_qty;
                    let max = updates.max_stock_qty;

                    if (min === undefined || max === undefined) {
                        const { data: item } = await supabase
                            .from('OrderGuideItem')
                            .select('min_stock_qty, max_stock_qty')
                            .eq('item_id', itemId)
                            .single();
                        if (item) {
                            if (min === undefined) min = item.min_stock_qty;
                            if (max === undefined) max = item.max_stock_qty;
                        }
                    }

                    if (min !== undefined && max !== undefined) {
                        const calc = calculateSuggestedQty({
                            min_stock_qty: min,
                            max_stock_qty: max,
                            default_order_qty: updates.default_order_qty ?? null
                        }, task.current_stock_qty);

                        await supabase
                            .from('DailyOrderTask')
                            .update({
                                suggested_qty: calc.suggestedQty,
                                stock_status: calc.stockStatus
                            })
                            .eq('order_task_id', task.order_task_id);
                    }
                }
            }
        }
    } catch (err) {
        console.error('[OrderGuideEngine] syncDailyOrdersAfterProductChange error:', err);
    }
}

