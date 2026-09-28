import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { notifyOrderStatus, isCutoffReminderDue } from '@/lib/order-guide-engine';
import { getBusinessTimezone } from '@/lib/auth';
import { businessNow } from '@/lib/business-time';
import { assertCronRequest } from '@/lib/cron-auth';

/**
 * POST /api/cron/order-cutoff-reminder
 *
 * Runs every 30 minutes (Supabase pg_cron). Reminds the people who can place
 * an order that a supplier cut-off is coming up and today's order for that
 * category has not been confirmed yet.
 *
 * A category is due when, by the BUSINESS's clock:
 *   - today is one of its order days (order_days; none set = every day),
 *   - its cut-off falls within the next 30 minutes, and
 *   - no OrderReport has been confirmed for it today.
 *
 * It used to look for pending DailyOrderTask rows. Ordering moved to a dynamic
 * list and those rows are no longer created, so the reminder could never fire
 * (ROSTER_AUDIT.md 9.18). OrderReport is what confirming an order writes, and
 * what the clock-out gate reads, so it is the one record of "done".
 *
 * Who hears about it: whoever holds the category's pending order task on a
 * published shift today (the task is already role-filtered). If nobody does,
 * the owners and managers who may order it.
 *
 * Idempotent: at most one reminder per category per day. Each reminder stores
 * the category as its entity_id; a category already reminded about in the last
 * 12 hours is skipped, so overlapping or repeated runs (a cut-off exactly on a
 * run boundary falls in two windows) do not send it twice.
 *
 * Uses admin/service-role client — no user auth required.
 * Secured by CRON_SECRET header.
 */

const WINDOW_MINUTES = 30;
const DEDUPE_HOURS = 12;

type CategoryRow = {
    category_id: string;
    category_name: string;
    business_id: string;
    cutoff_time: string | null;
    order_days: string[] | null;
    responsible_role: string | null;
};

export async function POST(request: NextRequest) {
    const unauthorized = assertCronRequest(request);
    if (unauthorized) return unauthorized;

    try {
        const supabase = createAdminClient();
        const now = new Date();

        // Every active category with a cut-off. The time window is applied per
        // business below, on that business's own clock.
        const { data: categories, error: catError } = await supabase
            .from('OrderCategory')
            .select('category_id, category_name, business_id, cutoff_time, order_days, responsible_role')
            .eq('is_active', true)
            .eq('is_archived', false)
            .not('cutoff_time', 'is', null);

        if (catError) throw catError;
        if (!categories || categories.length === 0) {
            return successResponse({ notified: 0 }, 'No categories with a cut-off configured');
        }

        // Business-local clock, resolved once per business.
        const clocks = new Map<string, { today: string; nowHHMM: string }>();
        for (const businessId of [...new Set((categories as CategoryRow[]).map(c => c.business_id))]) {
            const local = businessNow((await getBusinessTimezone(businessId)) || 'Australia/Sydney', now);
            clocks.set(businessId, { today: local.slice(0, 10), nowHHMM: local.slice(11, 16) });
        }

        const dueCategories = (categories as CategoryRow[]).filter(cat => {
            const clock = clocks.get(cat.business_id);
            return !!clock && isCutoffReminderDue(cat, clock.today, clock.nowHHMM, WINDOW_MINUTES);
        });

        if (dueCategories.length === 0) {
            return successResponse({ notified: 0 }, 'No categories approaching cut-off');
        }

        // notifications.created_at is `timestamp without time zone` filled by
        // now() (UTC), so the cut-off for "recently reminded" is a naive UTC string.
        const dedupeSince = new Date(now.getTime() - DEDUPE_HOURS * 3_600_000).toISOString().slice(0, 19);

        const shiftsByBusiness = new Map<string, { shift_id: string; employee_id: string | null }[]>();
        const todaysShifts = async (businessId: string, today: string) => {
            if (!shiftsByBusiness.has(businessId)) {
                const { data: shifts, error } = await supabase
                    .from('Shift')
                    .select('shift_id, employee_id')
                    .eq('business_id', businessId)
                    .eq('shift_status', 'published')
                    .or(`shift_date.eq.${today},shift_date.eq.${today}T00:00:00`);
                if (error) throw error;
                shiftsByBusiness.set(businessId, shifts || []);
            }
            return shiftsByBusiness.get(businessId)!;
        };

        let totalNotified = 0;
        const skippedConfirmed: string[] = [];
        const skippedAlreadyReminded: string[] = [];
        const unassignedCategories: string[] = [];

        for (const cat of dueCategories) {
            const today = clocks.get(cat.business_id)!.today;

            // Already confirmed today? Then there is nothing to remind about.
            const { data: reports, error: reportError } = await supabase
                .from('OrderReport')
                .select('report_id')
                .eq('business_id', cat.business_id)
                .eq('category_id', cat.category_id)
                .eq('order_date', today)
                .limit(1);
            if (reportError) throw reportError;
            if (reports && reports.length > 0) {
                skippedConfirmed.push(cat.category_name);
                continue;
            }

            // Already reminded about this category today?
            const { data: sent, error: sentError } = await supabase
                .from('notifications')
                .select('id')
                .eq('business_id', cat.business_id)
                .eq('type', 'ORDER_CUTOFF_REMINDER')
                .eq('entity_id', cat.category_id)
                .gte('created_at', dedupeSince)
                .limit(1);
            if (sentError) throw sentError;
            if (sent && sent.length > 0) {
                skippedAlreadyReminded.push(cat.category_name);
                continue;
            }

            // ── Who holds the order task for this category today? ──
            const shifts = await todaysShifts(cat.business_id, today);
            const shiftIds = shifts.map(s => s.shift_id);
            const assignees: { userId: string; shiftId: string }[] = [];

            if (shiftIds.length > 0) {
                const { data: openItems, error: itemsError } = await supabase
                    .from('ShiftChecklistItem')
                    .select('shift_id')
                    .in('shift_id', shiftIds)
                    .eq('order_category_id', cat.category_id)
                    .eq('status', 'pending');
                if (itemsError) throw itemsError;

                const openShiftIds = new Set((openItems || []).map(i => i.shift_id));
                const holding = shifts.filter(s => openShiftIds.has(s.shift_id) && s.employee_id);

                if (holding.length > 0) {
                    // Only user_id is selected. Employee also holds TFN, bank
                    // details and date of birth — never widen this select.
                    const { data: employees, error: empError } = await supabase
                        .from('Employee')
                        .select('employee_id, user_id')
                        .in('employee_id', holding.map(s => s.employee_id as string))
                        .not('user_id', 'is', null);
                    if (empError) throw empError;

                    const userByEmployee = new Map((employees || []).map(e => [e.employee_id, e.user_id as string]));
                    const seen = new Set<string>();
                    for (const s of holding) {
                        const userId = userByEmployee.get(s.employee_id as string);
                        if (!userId || seen.has(userId)) continue;
                        seen.add(userId);
                        assignees.push({ userId, shiftId: s.shift_id });
                    }
                }
            }

            if (assignees.length > 0) {
                for (const { userId, shiftId } of assignees) {
                    // shiftId deep-links to that shift's ordering screen, so the
                    // confirmation binds to the shift and clears its task.
                    await notifyOrderStatus(userId, cat.business_id, 'cutoff', {
                        categories: [cat.category_name],
                        shiftId,
                        categoryId: cat.category_id,
                        supabaseClient: supabase,
                    });
                    totalNotified++;
                }
                continue;
            }

            // ── Fallback: nobody is rostered for it ──
            // The liquor rule is kept: managers without can_order_liquor cannot
            // act on a Liquor category, so telling them is noise.
            unassignedCategories.push(cat.category_name);

            let userRes: any = await supabase
                .from('User')
                .select('user_id, role, can_order_liquor')
                .eq('business_id', cat.business_id)
                .in('role', ['owner', 'manager']);

            if (userRes.error && userRes.error.message.includes('can_order_liquor')) {
                userRes = await supabase
                    .from('User')
                    .select('user_id, role')
                    .eq('business_id', cat.business_id)
                    .in('role', ['owner', 'manager']);
            }

            for (const user of userRes.data || []) {
                if (cat.category_name.toLowerCase().includes('liquor')) {
                    if (user.role !== 'owner' && !user.can_order_liquor) continue;
                }
                if (cat.responsible_role === 'owner' && user.role !== 'owner') continue;

                await notifyOrderStatus(user.user_id, cat.business_id, 'cutoff', {
                    categories: [cat.category_name],
                    categoryId: cat.category_id,
                    supabaseClient: supabase,
                });
                totalNotified++;
            }
        }

        return successResponse(
            { notified: totalNotified, unassignedCategories, skippedConfirmed, skippedAlreadyReminded },
            `Sent ${totalNotified} cut-off reminder(s)`
        );
    } catch (err) {
        console.error('[cron/order-cutoff-reminder]', err);
        return errorResponse('Internal server error', 500);
    }
}
