import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { notifyOrderStatus } from '@/lib/order-guide-engine';
import { getBusinessTimezone } from '@/lib/auth';
import { getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';
import { assertCronRequest } from '@/lib/cron-auth';

/**
 * POST /api/cron/order-cutoff-reminder
 *
 * Runs every 30 minutes (via external cron trigger or Supabase pg_cron).
 * Finds categories whose cut-off time is within the next 30 minutes and still
 * have pending orders, and reminds the people who can actually place them.
 *
 * Uses admin/service-role client — no user auth required.
 * Secured by CRON_SECRET header.
 */

/** Adds minutes to an 'HH:MM' clock reading. Returns null if it crosses midnight. */
function addMinutesToClock(hhmm: string, minutes: number): string | null {
    const [h, m] = hhmm.split(':').map(Number);
    const total = h * 60 + m + minutes;
    if (total >= 24 * 60) return null;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export async function POST(request: NextRequest) {
    const unauthorized = assertCronRequest(request);
    if (unauthorized) return unauthorized;

    try {
        const supabase = createAdminClient();
        const nowIso = new Date().toISOString();

        // Every active category that has a cut-off at all. The time window is
        // applied per business below, NOT here.
        //
        // It used to be applied here, against `format(new Date(), 'HH:mm')` —
        // the *server's* clock. On Vercel that is UTC, while `cutoff_time` is a
        // business-local reading, so a 14:00 Sydney cut-off was compared to a
        // UTC clock and the window landed 10-11 hours out. The date used to find
        // pending tasks was the UTC date too, so for the whole Australian
        // morning it queried yesterday.
        const { data: categories, error: catError } = await supabase
            .from('OrderCategory')
            .select('category_id, category_name, business_id, cutoff_time, responsible_role')
            .eq('is_active', true)
            .eq('is_archived', false)
            .not('cutoff_time', 'is', null);

        if (catError) throw catError;
        if (!categories || categories.length === 0) {
            return successResponse({ notified: 0 }, 'No categories with a cut-off configured');
        }

        // Business-local clock, resolved once per business.
        const businessIds = [...new Set(categories.map(c => c.business_id))];
        const clocks = new Map<string, { today: string; nowHHMM: string; plusHHMM: string | null }>();

        for (const businessId of businessIds) {
            const tz = (await getBusinessTimezone(businessId)) || 'Australia/Sydney';
            const nowHHMM = getTimeInTimezone(nowIso, tz);
            clocks.set(businessId, {
                today: getDateInTimezone(nowIso, tz),
                nowHHMM,
                plusHHMM: addMinutesToClock(nowHHMM, 30),
            });
        }

        const dueCategories = categories.filter(cat => {
            const clock = clocks.get(cat.business_id);
            if (!clock || !clock.plusHHMM) return false;   // window crosses midnight — nothing is due
            const cutoff = String(cat.cutoff_time).slice(0, 5);
            return cutoff >= clock.nowHHMM && cutoff <= clock.plusHHMM;
        });

        if (dueCategories.length === 0) {
            return successResponse({ notified: 0 }, 'No categories approaching cut-off');
        }

        // Today's published shifts, per business. Used to find who is actually
        // rostered to do the ordering.
        const shiftsByBusiness = new Map<string, { shift_id: string; employee_id: string | null }[]>();

        for (const businessId of [...new Set(dueCategories.map(c => c.business_id))]) {
            const today = clocks.get(businessId)!.today;
            const { data: shifts } = await supabase
                .from('Shift')
                .select('shift_id, employee_id')
                .eq('business_id', businessId)
                .eq('shift_status', 'published')
                .or(`shift_date.eq.${today},shift_date.eq.${today}T00:00:00`);
            shiftsByBusiness.set(businessId, shifts || []);
        }

        let totalNotified = 0;
        const skippedNoAssignee: string[] = [];

        for (const cat of dueCategories) {
            const today = clocks.get(cat.business_id)!.today;

            // Still pending?
            const { data: pendingTasks } = await supabase
                .from('DailyOrderTask')
                .select('order_task_id')
                .eq('business_id', cat.business_id)
                .eq('category_id', cat.category_id)
                .eq('order_date', today)
                .eq('order_status', 'pending');

            if (!pendingTasks || pendingTasks.length === 0) continue;

            // ── Who is on the hook for this category today? ──
            //
            // The reminder goes to whoever has the ordering task open on their
            // shift right now. It used to go to every owner and manager in the
            // business regardless — so the person actually rostered to place the
            // order was the one person who never heard about it, and everyone
            // who did hear had nothing to act on.
            //
            // The assignment is already role-filtered: copyTemplateTasksToShift
            // only puts a category on a shift whose employee matches its
            // responsible_role (checklist-engine.ts:216-225).
            const shifts = shiftsByBusiness.get(cat.business_id) || [];
            const shiftIds = shifts.map(s => s.shift_id);

            let assigneeUserIds: { userId: string; shiftId: string }[] = [];

            if (shiftIds.length > 0) {
                const { data: openItems } = await supabase
                    .from('ShiftChecklistItem')
                    .select('shift_id')
                    .in('shift_id', shiftIds)
                    .eq('order_category_id', cat.category_id)
                    .eq('status', 'pending');

                const openShiftIds = new Set((openItems || []).map(i => i.shift_id));
                const employeeIds = shifts
                    .filter(s => openShiftIds.has(s.shift_id) && s.employee_id)
                    .map(s => s.employee_id as string);

                if (employeeIds.length > 0) {
                    // Only user_id is selected. Employee also holds TFN, bank
                    // details and date of birth — never widen this select.
                    const { data: employees } = await supabase
                        .from('Employee')
                        .select('employee_id, user_id')
                        .in('employee_id', employeeIds)
                        .not('user_id', 'is', null);

                    const userByEmployee = new Map(
                        (employees || []).map(e => [e.employee_id, e.user_id as string])
                    );

                    assigneeUserIds = shifts
                        .filter(s => openShiftIds.has(s.shift_id) && s.employee_id)
                        .map(s => ({
                            userId: userByEmployee.get(s.employee_id as string) as string,
                            shiftId: s.shift_id,
                        }))
                        .filter(a => !!a.userId);
                }
            }

            if (assigneeUserIds.length > 0) {
                // Deduplicate: one person can hold the task on only one shift for
                // the purposes of this reminder, so keep the first shift seen.
                const seen = new Set<string>();

                for (const { userId, shiftId } of assigneeUserIds) {
                    if (seen.has(userId)) continue;
                    seen.add(userId);

                    // shiftId makes the notification deep-link to that shift's
                    // ordering screen, so the confirmation binds to the shift and
                    // clears the task (order-guide-engine.ts notifyOrderStatus).
                    await notifyOrderStatus(userId, cat.business_id, 'cutoff', {
                        pendingCount: pendingTasks.length,
                        categories: [cat.category_name],
                        shiftId,
                    });
                    totalNotified++;
                }
                continue;
            }

            // ── Fallback: nobody is rostered for it ──
            //
            // This is exactly when an owner or manager needs to know: the cut-off
            // is minutes away and no one has been given the job. The liquor rule
            // is preserved — managers without can_order_liquor cannot act on a
            // Liquor category, so telling them is noise.
            skippedNoAssignee.push(cat.category_name);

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

                await notifyOrderStatus(user.user_id, cat.business_id, 'cutoff', {
                    pendingCount: pendingTasks.length,
                    categories: [cat.category_name],
                });
                totalNotified++;
            }
        }

        return successResponse(
            { notified: totalNotified, unassignedCategories: skippedNoAssignee },
            `Sent ${totalNotified} cut-off reminder(s)`
        );
    } catch (err) {
        console.error('[cron/order-cutoff-reminder]', err);
        return errorResponse('Internal server error', 500);
    }
}
