import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { assertCronRequest } from '@/lib/cron-auth';
import { createNotification } from '@/lib/notifications';
import { resolveComplianceRecipients } from '@/lib/compliance-engine';
import { getBusinessTimezone } from '@/lib/auth';
import { getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';

/**
 * POST /api/cron/compliance-overdue
 *
 * Finds compliance logs that were due on a shift which has now ended and were
 * never filled in, and tells whoever the template nominates.
 *
 * Secured by CRON_SECRET. Suggested cadence: hourly.
 *
 * WHAT "OVERDUE" MEANS HERE
 *   A compliance task lands on a shift, and the shift has an end time. If the
 *   shift has ended and the task is still 'pending', the check did not happen.
 *   That is the whole rule, and it needs no schedule of its own — the roster
 *   already says when the work was meant to be done.
 *
 *   This deliberately does NOT reconstruct a cadence from the template.
 *   ComplianceLogTemplate.frequency was removed in migration 033 precisely
 *   because it was a second, disconnected copy of a schedule that Task
 *   Management already owns. Deriving "overdue" from the shift keeps one source
 *   of truth.
 *
 *   'not_done' and 'not_applicable' are answers, not silence — someone recorded
 *   a reason. Only 'pending' is a missing record.
 *
 * NOT NOTIFYING TWICE
 *   There is no "notified" flag on the row, and adding one would mean a column
 *   whose only purpose is to remember an email. Instead this looks at a WINDOW:
 *   shifts that ended within the last `lookback_hours` (default 2). Run hourly,
 *   every overdue log is caught once or twice and then falls out of the window.
 *   Overlap is deliberate — a missed run must not mean a missed compliance
 *   alert, and a duplicate notification is the cheaper failure.
 */
export async function POST(request: NextRequest) {
    const unauthorized = assertCronRequest(request);
    if (unauthorized) return unauthorized;

    try {
        const supabase = createAdminClient();

        const { searchParams } = new URL(request.url);
        const requested = Number(searchParams.get('lookback_hours'));
        const lookbackHours =
            Number.isFinite(requested) && requested > 0 ? Math.min(requested, 168) : 2;

        // Every outstanding compliance task, with the shift that carried it.
        // Filtered to a business-local window below, per business — the server
        // clock is UTC and `end_time` is a business-local reading, so a single
        // global comparison would be hours out for most tenants.
        const { data: outstanding, error } = await supabase
            .from('ShiftChecklistItem')
            .select(`
                checklist_item_id,
                business_id,
                task_text,
                compliance_template_id,
                Shift:shift_id ( shift_id, shift_date, end_time, shift_status, employee_id )
            `)
            .eq('item_type', 'compliance_log')
            .eq('status', 'pending')
            .not('compliance_template_id', 'is', null)
            // Shared checks (migration 069) get their own overdue alert, once
            // for the shop (lib/scheduled-task-reminders.ts), not one per shift.
            .is('shop_task_id', null);

        if (error) throw error;

        if (!outstanding || outstanding.length === 0) {
            return successResponse({ overdue: 0, notified: 0 }, 'No outstanding compliance logs');
        }

        // Business-local clock, resolved once per business.
        const businessIds = [...new Set(outstanding.map((i: any) => i.business_id))];
        const clocks = new Map<string, { nowTs: string; cutoffTs: string }>();

        for (const businessId of businessIds) {
            const tz = await getBusinessTimezone(businessId);
            const nowIso = new Date().toISOString();
            const cutoffIso = new Date(Date.now() - lookbackHours * 60 * 60 * 1000).toISOString();

            clocks.set(businessId, {
                nowTs: `${getDateInTimezone(nowIso, tz)}T${getTimeInTimezone(nowIso, tz)}:00`,
                cutoffTs: `${getDateInTimezone(cutoffIso, tz)}T${getTimeInTimezone(cutoffIso, tz)}:00`,
            });
        }

        const overdue = outstanding.filter((item: any) => {
            const shift = item.Shift;
            if (!shift || shift.shift_status === 'draft') return false;

            const clock = clocks.get(item.business_id);
            if (!clock) return false;

            // Ended, and ended recently enough to still be in the window.
            return shift.end_time <= clock.nowTs && shift.end_time > clock.cutoffTs;
        });

        if (overdue.length === 0) {
            return successResponse({ overdue: 0, notified: 0 }, 'No compliance logs became overdue in this window');
        }

        // Templates carry the recipient list and the name used in the alert.
        const templateIds = [...new Set(overdue.map((i: any) => i.compliance_template_id))];
        const { data: templates } = await supabase
            .from('ComplianceLogTemplate')
            .select('template_id, name, notification_recipients')
            .in('template_id', templateIds);

        const templateById = new Map((templates ?? []).map((t: any) => [t.template_id, t]));

        // One notification per (business, template), listing the tasks, rather
        // than one per task: a venue that missed a whole day's checks should get
        // a message, not a flood of them.
        const grouped = new Map<string, { businessId: string; templateId: string; items: any[] }>();
        for (const item of overdue) {
            const key = `${item.business_id}:${item.compliance_template_id}`;
            if (!grouped.has(key)) {
                grouped.set(key, {
                    businessId: item.business_id,
                    templateId: item.compliance_template_id,
                    items: [],
                });
            }
            grouped.get(key)!.items.push(item);
        }

        let notified = 0;

        for (const group of grouped.values()) {
            const template = templateById.get(group.templateId);
            if (!template) continue;

            const recipients = await resolveComplianceRecipients(
                supabase,
                group.businessId,
                template.notification_recipients
            );
            if (recipients.length === 0) continue;

            const count = group.items.length;
            const dates = [...new Set(group.items.map((i: any) => String(i.Shift?.shift_date ?? '').split('T')[0]))]
                .filter(Boolean)
                .sort();

            await createNotification({
                business_id: group.businessId,
                user_ids: recipients,
                actor_id: null,
                type: 'CHECKLIST_REMINDER',
                title: `⏰ Compliance Log Overdue: ${template.name}`,
                message:
                    count === 1
                        ? `"${group.items[0].task_text}" was not completed before the shift ended${dates[0] ? ` on ${dates[0]}` : ''}. No reading was recorded.`
                        : `${count} logs were not completed before their shifts ended${dates.length > 0 ? ` (${dates.join(', ')})` : ''}. No readings were recorded.`,
                entity_id: group.templateId,
                entity_type: 'compliance_template',
                // Kept under /manager/ deliberately: the bell and resolvePushUrl
                // swap only the leading role segment, so this must stay valid
                // under both /manager and /owner.
                link_url: `/manager/compliance?tab=reports`,
                supabaseClient: supabase,
            });

            notified += 1;
        }

        return successResponse(
            { overdue: overdue.length, notified, lookback_hours: lookbackHours },
            `${overdue.length} overdue compliance log(s), ${notified} alert(s) sent`
        );
    } catch (err: any) {
        console.error('Compliance overdue cron error:', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}
