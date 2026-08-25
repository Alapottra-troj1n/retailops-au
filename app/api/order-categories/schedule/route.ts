import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { format } from 'date-fns';

/**
 * GET /api/order-categories/schedule
 * Returns all active categories with schedule and task-generation status for a date.
 *
 * Fields per category:
 *   scheduled_today        — true if order_days includes today (or order_days is empty)
 *   tasks_generated_today  — true if any DailyOrderTask rows exist for this category today
 *   force_ordered          — true if tasks exist BUT the category is NOT normally scheduled (i.e. was force-overridden)
 *
 * Query params:
 *   date — 'YYYY-MM-DD' (defaults to today)
 *
 * Access: Owner, Manager
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('order_guide', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const dateParam = searchParams.get('date') ?? format(new Date(), 'yyyy-MM-dd');

        // Get the 3-letter day abbreviation for the requested date
        const dateObj = new Date(dateParam);
        const dayAbbr = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dateObj.getUTCDay()];

        const supabase = await createClient();

        // Fetch all active categories
        const { data: categories, error } = await supabase
            .from('OrderCategory')
            .select(`
                category_id,
                category_name,
                order_days,
                cutoff_time,
                sort_order,
                is_active,
                supplier:OrderSupplier(supplier_id, supplier_name),
                item_count:OrderGuideItem(count)
            `)
            .eq('business_id', authUser.business_id)
            .eq('is_active', true)
            .order('sort_order', { ascending: true });

        if (error) return errorResponse(error.message, 400);

        // Fetch distinct category_ids that already have tasks for this date
        const { data: existingTasks, error: tasksErr } = await supabase
            .from('DailyOrderTask')
            .select('category_id')
            .eq('business_id', authUser.business_id)
            .eq('order_date', dateParam);

        if (tasksErr) return errorResponse(tasksErr.message, 400);

        const categoriesWithTasks = new Set(
            (existingTasks ?? []).map((t: any) => t.category_id).filter(Boolean)
        );

        // Build result with schedule + task-generation state
        let cats = (categories ?? []).map((c: any) => {
            const days: string[] = (c.order_days as string[] | null) ?? [];
            const scheduled_today = days.length === 0 || days.includes(dayAbbr);
            const tasks_generated_today = categoriesWithTasks.has(c.category_id);
            // force_ordered = tasks exist for a non-scheduled category
            const force_ordered = tasks_generated_today && !scheduled_today;

            return {
                category_id:           c.category_id,
                category_name:         c.category_name,
                order_days:            days,
                cutoff_time:           c.cutoff_time ?? null,
                sort_order:            c.sort_order ?? 0,
                supplier:              (c.supplier as any) ?? null,
                item_count:            (c.item_count as any)?.[0]?.count ?? 0,
                scheduled_today,
                tasks_generated_today,
                force_ordered,
                day_checked:           dayAbbr,
            };
        });

        if (authUser.role !== 'owner' && !authUser.can_order_liquor) {
            cats = cats.filter((c: any) => !c.category_name.toLowerCase().includes('liquor'));
        }

        return successResponse(cats, `Found ${cats.length} category schedule(s) for ${dateParam} (${dayAbbr})`);
    } catch (err) {
        console.error('[order-categories/schedule GET]', err);
        return errorResponse('Internal server error', 500);
    }
}

