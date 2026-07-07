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
                    shift_id:          shiftId ?? null,
                });
            }
        }

        if (tasksToInsert.length === 0) {
            return { created: 0, skipped: 0, templateCreated: false, templateName: null, shiftsAssigned: 0 };
        }

        // Check which tasks already exist for this business, date, and shift_id
        let existQuery = supabase
            .from('DailyOrderTask')
            .select('item_id')
            .eq('business_id', businessId)
            .eq('order_date', date);

        if (shiftId) {
            existQuery = existQuery.eq('shift_id', shiftId);
        } else {
            existQuery = existQuery.is('shift_id', null);
        }

        const { data: existingTasks, error: existError } = await existQuery;

        if (existError) throw existError;

        const existingItemIds = new Set((existingTasks || []).map(t => t.item_id));

        // Filter out items that already have a task for this scope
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

        // Link tasks to shifts based on their attached ordering templates and selected categories
        try {
            const { data: shifts } = await supabase
                .from('Shift')
                .select('shift_id, shift_date')
                .eq('business_id', businessId)
                .or(`shift_date.eq.${date},shift_date.eq.${date}T00:00:00`);

            if (shifts && shifts.length > 0) {
                for (const shift of shifts) {
                    const { data: shiftItems } = await supabase
                        .from('ShiftChecklistItem')
                        .select('source_template_id')
                        .eq('shift_id', shift.shift_id)
                        .not('source_template_id', 'is', null);

                    const templateIds = [...new Set((shiftItems || []).map(i => i.source_template_id).filter(Boolean))];
                    if (templateIds.length === 0) continue;

                    const { data: templates } = await supabase
                        .from('ChecklistTemplate')
                        .select('template_id, category, selected_categories')
                        .in('template_id', templateIds)
                        .eq('category', 'ordering');

                    if (templates && templates.length > 0) {
                        for (const t of templates) {
                            // Find all global tasks (shift_id is null) for the matching categories
                            let globalTasksQuery = supabase
                                .from('DailyOrderTask')
                                .select('*')
                                .eq('business_id', businessId)
                                .eq('order_date', date)
                                .is('shift_id', null);

                            if (t.selected_categories && t.selected_categories.length > 0) {
                                globalTasksQuery = globalTasksQuery.in('category_id', t.selected_categories);
                            }

                            const { data: globalTasks } = await globalTasksQuery;
                            if (globalTasks && globalTasks.length > 0) {
                                // Check which ones already exist for this shift
                                const { data: existingShiftTasks } = await supabase
                                    .from('DailyOrderTask')
                                    .select('item_id')
                                    .eq('business_id', businessId)
                                    .eq('order_date', date)
                                    .eq('shift_id', shift.shift_id);

                                const existingShiftItemIds = new Set((existingShiftTasks || []).map(st => st.item_id));
                                const tasksToClone = globalTasks.filter(gt => !existingShiftItemIds.has(gt.item_id));

                                if (tasksToClone.length > 0) {
                                    const clonedInserts = tasksToClone.map(gt => ({
                                        business_id:       gt.business_id,
                                        order_date:        gt.order_date,
                                        category_id:       gt.category_id,
                                        item_id:           gt.item_id,
                                        supplier_id:       null,
                                        suggested_qty:     null,
                                        current_stock_qty: null,
                                        final_qty:         null,
                                        stock_status:      'not_checked',
                                        order_status:      'pending',
                                        ordered_by:        null,
                                        ordered_at:        null,
                                        comment_reason:    null,
                                        order_reference:   null,
                                        shift_id:          shift.shift_id,
                                    }));
                                    await supabase.from('DailyOrderTask').insert(clonedInserts);
                                }
                            }
                        }
                    }
                }
            }
        } catch (err) {
            console.error('[OrderGuideEngine] Failed to auto-link tasks to shifts:', err);
        }

        const skipped = tasksToInsert.length - newTasks.length;
        console.log(`[OrderGuideEngine] Generated ${created} tasks for ${date} (${skipped} already existed)`);
        return { created, skipped, templateCreated: false, templateName: null, shiftsAssigned: 0 };
    } catch (err) {
        console.error('[OrderGuideEngine] generateDailyOrderTasks error:', err);
        throw err;
    }
}

// ─────────────────────────────────────────────────────────────
// 4. Validate order completion before clock-out
// ─────────────────────────────────────────────────────────────

export interface OrderCompletionResult {
    hasOrderingTasks: boolean;  // False if shift has no ordering responsibility
    blocked: boolean;           // True if required tasks are still pending
    pendingCount: number;
    pendingCategories: string[];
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

        // Check if there are confirmed order reports for categories today
        const { data: auditReports } = await supabase
            .from('AuditLog')
            .select('record_id, after_value')
            .eq('business_id', businessId)
            .eq('table_name', 'OrderReport');

        const confirmedCategoryIds = new Set<string>();
        if (auditReports) {
            for (const r of auditReports) {
                if (r.after_value?.date === date) {
                    confirmedCategoryIds.add(r.record_id);
                }
            }
        }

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
        console.error('[OrderGuideEngine] validateOrderCompletion error:', err);
        return { hasOrderingTasks: false, blocked: false, pendingCount: 0, pendingCategories: [] };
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
    context?: { pendingCount?: number; categories?: string[]; shiftId?: string }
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

    let linkUrl = '/employee/orders';
    try {
        const supabaseAdmin = createAdminClient();
        const { data: userRec } = await supabaseAdmin
            .from('User')
            .select('role')
            .eq('user_id', userId)
            .maybeSingle();

        if (userRec) {
            if (userRec.role === 'owner') {
                linkUrl = '/owner/order-guide';
            } else if (userRec.role === 'manager' || userRec.role === 'supervisor') {
                linkUrl = '/manager/order-guide';
            } else if (context?.shiftId) {
                linkUrl = `/shifts?shiftId=${context.shiftId}`;
            }
        }
    } catch (err) {
        console.error('[notifyOrderStatus] Failed to resolve role for linkUrl:', err);
    }

    await createNotification({
        business_id:  businessId,
        user_ids:     [userId],
        type:         notifType,
        title,
        message,
        entity_type:  'order',
        entity_id:    null,
        link_url:     linkUrl,
    });
}

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────

/** Returns 3-letter day abbreviation: Mon, Tue, Wed, Thu, Fri, Sat, Sun */
function getDayAbbreviation(date: Date): string {
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getUTCDay()];
}

/**
 * Determines if a category should be ordered today based on its scheduled order days.
 * If no specific order days are set, it defaults to true (meaning order daily).
 */
function shouldOrderToday(
    category: { order_days: string[] | null },
    todayAbbr: string
): boolean {
    const days = category.order_days ?? [];
    return days.length === 0 || days.includes(todayAbbr);
}
