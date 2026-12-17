import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from './supabase/server';
import { createAdminClient } from './supabase/admin';
import { logAudit } from './audit';
import { sendEmail } from './email';
import { sendPushNotification } from './push-notifications';
import { getSiteUrl } from './utils/url';
import { resolveNotificationLink } from './notification-links';
import { getNotificationRoute, type UserRole } from './notification-routes';
import { normalizeLocalTimestamp, localDateOf } from './business-time';

/**
 * "Mon 7 Sep" from a stored shift date or local timestamp (ROSTER_AUDIT 5.10).
 * Messages used to print the raw column — "2026-09-07T00:00:00". Calendar
 * arithmetic only: the value is already business-local, so no timezone is
 * applied (one would move it).
 */
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatShiftDay(value: string | null | undefined): string {
    const key = localDateOf(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return String(value ?? '');
    const d = new Date(`${key}T00:00:00Z`);
    // Fixed names, not toLocaleDateString: ICU spells September 'Sept' in
    // en-AU on some runtimes and 'Sep' on others.
    return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "09:00–17:00" from two stored local timestamps. */
export function formatShiftTimes(start: string | null | undefined, end: string | null | undefined): string {
    const hm = (v: string | null | undefined) => (v ? normalizeLocalTimestamp(v).slice(11, 16) : '--:--');
    return `${hm(start)}–${hm(end)}`;
}

/**
 * Did an edit change anything the employee would care about? Start, end
 * (which carry the date) or shift type. A save that changed none of them —
 * a no-op save, or a notes-only edit — is not worth a "Shift Updated" ping.
 */
export function shiftTimesChanged(
    before: { start_time?: string | null; end_time?: string | null; shift_type?: string | null; shift_date?: string | null },
    after: { start_time?: string | null; end_time?: string | null; shift_type?: string | null; shift_date?: string | null }
): boolean {
    if (normalizeLocalTimestamp(before.start_time) !== normalizeLocalTimestamp(after.start_time)) return true;
    if (normalizeLocalTimestamp(before.end_time) !== normalizeLocalTimestamp(after.end_time)) return true;
    if (before.shift_date !== undefined && after.shift_date !== undefined
        && localDateOf(before.shift_date) !== localDateOf(after.shift_date)) return true;
    if (before.shift_type !== undefined && after.shift_type !== undefined
        && (before.shift_type ?? null) !== (after.shift_type ?? null)) return true;
    return false;
}

// --- NEW APP NOTIFICATION TYPES ---
export type NotificationType =
    | 'ATTENDANCE_CLOCK_EVENT'
    | 'SHIFT_SWAP_REQUESTED'        // To the colleague asked to take/swap a shift (links to their My Shifts)
    | 'SHIFT_SWAP_APPROVAL_NEEDED'  // To managers/owners once a swap/transfer awaits approval (links to Approvals)
    | 'SHIFT_SWAP_ACCEPTED'
    | 'SHIFT_SWAP_REJECTED'
    | 'SHIFT_SWAP_APPROVED'
    | 'SHIFT_TRANSFER_OFFERED'
    | 'SHIFT_TRANSFER_ACCEPTED'
    | 'SHIFT_TRANSFER_APPROVED'
    | 'TIMESHEET_SUBMITTED'
    | 'TIMESHEET_APPROVED'
    | 'TIMESHEET_REJECTED'
    | 'EMPLOYEE_JOINED'
    | 'SHIFT_PUBLISHED'
    | 'SHIFT_UPDATED'
    | 'SHIFT_DELETED'
    | 'SHIFT_POOL_AVAILABLE'
    | 'SHIFT_RELEASED'         // Sent to owner/managers when shifts are unassigned (deactivation, leave)
    | 'BROADCAST'
    | 'STAFF_MESSAGE'            // An owner/manager reminder, instruction or warning (lib/staff-messages.ts)
    | 'ATTENDANCE_REQUESTED'
    | 'CHECKLIST_REMINDER'
    | 'SHOP_TASK_DUE'            // To everyone clocked in when a shared timed check is due, repeating until done (migration 069)
    | 'SHOP_TASK_OVERDUE'        // To owners/managers once when a shared check goes overdue, and again at the end of the day (migration 069)
    | 'SHIFT_CLOCK_IN_REMINDER'
    | 'SHIFT_CLOCK_OUT_REMINDER'
    // ---- Order Guide ----
    | 'ORDER_REMINDER'         // Sent on clock-in when shift has ordering tasks
    | 'ORDER_CUTOFF_REMINDER'  // Sent by cron before supplier cut-off time
    | 'ORDER_CONFIRMED'        // Sent to manager/owner when employee confirms order
    | 'CHECKLIST_TASK_NOT_DONE'
    | 'CHECKLIST_TASK_NA'
    // ---- Compliance ----
    | 'COMPLIANCE_SUBMITTED'    // Sent to owners when a compliance log is submitted
    // ---- Sales Entry task (migration 051, lib/sales-entry-server.ts) ----
    | 'SALES_ENTRY_REMINDER'    // To the person on the shift, 30 min before it ends, while sales are not submitted
    | 'SALES_ENTRY_REQUIRED'    // To the person on the shift when the kiosk refuses clock-out for missing sales
    | 'SALES_SUBMITTED'         // To owners on every Sales Entry submit or edit that matches
    | 'SALES_VARIANCE'          // To owners when the safe drop is off cash sales by the owner's limit (default $2.00) or more
    | 'SALES_APPROVED'          // To the person who entered the sales, when the owner approves it (migration 054)
    | 'SALES_REJECTED'          // To the person who entered the sales, when the owner rejects it, with the reason
    // ---- Forgotten clock-outs (lib/forgotten-clock-out.ts) ----
    | 'SHIFT_STILL_CLOCKED_IN'  // To the person, 15 min and 2 h after their shift ended, while still clocked in
    | 'FORGOT_CLOCK_OUT'        // To owners and the person, once per shift, when the clock-out was forgotten (sales recorded as not submitted)
    // ---- Availability ----
    | 'AVAILABILITY_UNAVAILABLE'  // Sent to owners/managers when staff mark a day unavailable
    // ---- Leave ----
    // These did not exist until 2026-09-10. The settings screens offered a
    // "Leave Requests" preference and a "Notify Managers on Leave Requests"
    // toggle for a category nothing ever emitted (LEAVE_REPORT.md §1).
    | 'LEAVE_REQUESTED'           // Sent to owners (+ managers, per business toggle) when leave is requested
    | 'LEAVE_APPROVED'            // Sent to the employee when their leave is approved
    | 'LEAVE_REJECTED'
    // ---- Training (migration 055, lib/training-engine.ts, lib/training-reminders.ts) ----
    | 'TRAINING_ASSIGNED'         // To staff when training is assigned to them (by hand or by an auto-assign pack)
    | 'TRAINING_DUE'              // To staff when their training becomes overdue, or a refresher falls due
    | 'TRAINING_OVERDUE_SUMMARY';  // To owners/managers when staff training became overdue that day           // Sent to the employee when their leave is rejected or cancelled for them

export interface CreateNotificationParams {
    business_id: string;
    user_ids: string[];
    actor_id?: string | null;
    type: NotificationType;
    title: string;
    message: string;
    entity_id?: string | null;
    entity_type?: string | null;
    link_url?: string | null;
    /**
     * Ignored since 2026-11-05: notifications are always written with the
     * admin client. A caller's own client failed whenever there was no
     * signed-in user (the kiosk, crons, webhooks): the insert was refused and
     * the push never sent. Kept so existing callers still compile.
     */
    supabaseClient?: any;
    /**
     * Recipients who are a PARTY to the event — the requester, the target or
     * the assignee of a shift. The owner's "notify managers about shifts"
     * switch silences managers about OTHER people's shifts; it must not
     * silence a manager about their own swap (ROSTER_AUDIT 9.20). Their own
     * per-user preferences still apply.
     */
    party_user_ids?: Array<string | null | undefined>;
}

export async function createNotification(params: CreateNotificationParams) {
    const { business_id, user_ids, actor_id, type, title, message, entity_id, entity_type, link_url, party_user_ids } = params;
    const parties = new Set((party_user_ids ?? []).filter(Boolean) as string[]);

    if (!user_ids || user_ids.length === 0) {
        return { success: false, error: 'No recipients provided' };
    }

    try {
        // Always the admin client — see `supabaseClient` above. Recipients are
        // checked against the business below instead of by RLS.
        const supabase = createAdminClient();

        // One read of the recipients: who belongs to this business (anyone in
        // another business is dropped — the admin client would otherwise let a
        // caller's mistake reach a stranger's phone), and each one's role, for
        // the link their push opens.
        const roleById = new Map<string, UserRole>();
        {
            const { data: people } = await supabase
                .from('User')
                .select('user_id, business_id, role')
                .in('user_id', user_ids);
            const outsiders = new Set<string>();
            for (const person of (people ?? []) as Array<{ user_id: string; business_id?: string | null; role?: string | null }>) {
                if (person.role) roleById.set(person.user_id, person.role as UserRole);
                if (person.business_id && person.business_id !== business_id) outsiders.add(person.user_id);
            }
            if (outsiders.size > 0) {
                console.error(`[Notify] ${type}: dropped ${outsiders.size} recipient(s) outside business ${business_id}`);
            }
            params = { ...params, user_ids: user_ids.filter((id) => !outsiders.has(id)) };
        }

        // ── Step 1: Business-level manager notification policy ────────────────
        // The owner can disable an entire notification category for all managers
        // via the "Manager Notification Settings" panel. When disabled, managers
        // are removed from the recipient list regardless of individual preferences.
        //
        // Map each notification type to its Business table toggle column.
        // Types not listed here are not subject to business-level manager gating.
        const MANAGER_TOGGLE_MAP: Partial<Record<NotificationType, string>> = {
            'ATTENDANCE_CLOCK_EVENT':   'notify_managers_attendance',
            'SHIFT_SWAP_REQUESTED':     'notify_managers_shifts',
            'SHIFT_SWAP_APPROVAL_NEEDED': 'notify_managers_shifts',
            'SHIFT_SWAP_ACCEPTED':      'notify_managers_shifts',
            'SHIFT_SWAP_REJECTED':      'notify_managers_shifts',
            'SHIFT_SWAP_APPROVED':      'notify_managers_shifts',
            'SHIFT_TRANSFER_OFFERED':   'notify_managers_shifts',
            'SHIFT_TRANSFER_ACCEPTED':  'notify_managers_shifts',
            'SHIFT_TRANSFER_APPROVED':  'notify_managers_shifts',
            'TIMESHEET_SUBMITTED':      'notify_managers_timesheets',
            'TIMESHEET_APPROVED':       'notify_managers_timesheets',
            'TIMESHEET_REJECTED':       'notify_managers_timesheets',
            'EMPLOYEE_JOINED':          'notify_managers_new_members',
            'AVAILABILITY_UNAVAILABLE': 'notify_managers_shifts',
            // The column and its toggle existed for months with no entry here,
            // so the switch wrote a value nothing read.
            'LEAVE_REQUESTED':          'notify_managers_leave',
        };

        let filteredUserIds = [...params.user_ids];
        const toggleColumn = MANAGER_TOGGLE_MAP[type];

        if (toggleColumn) {
            const adminClient = createAdminClient();

            // Fetch the business toggle setting
            const { data: businessRow } = await adminClient
                .from('Business')
                .select(toggleColumn)
                .eq('business_id', business_id)
                .single();

            const isAllowedForManagers: boolean = (businessRow as any)?.[toggleColumn] ?? true;

            if (!isAllowedForManagers) {
                // Fetch manager/supervisor user IDs in this business so we can
                // exclude them. Owners always receive regardless of this toggle.
                const { data: managerRows } = await adminClient
                    .from('User')
                    .select('user_id')
                    .eq('business_id', business_id)
                    .in('role', ['manager', 'supervisor', 'custom']);

                if (managerRows && managerRows.length > 0) {
                    const managerIdSet = new Set(managerRows.map((m: any) => m.user_id));
                    filteredUserIds = filteredUserIds.filter(uid => !managerIdSet.has(uid) || parties.has(uid));
                }
            }
        }

        if (filteredUserIds.length === 0) {
            return { success: true, message: 'All recipients filtered by business-level manager policy' };
        }

        // ── Step 2: Individual user notification preferences ──────────────────
        // Check user preferences if it's not a broadcast.
        // Use the admin client specifically for this lookup so that RLS on
        // UserNotificationPreference never causes disabled preferences to be
        // silently ignored (which would send notifications the user turned off).
        // A staff message is a direct instruction from the business: it is
        // never muted by a personal preference, like a broadcast.
        if (type !== 'BROADCAST' && type !== 'STAFF_MESSAGE') {
            const adminClient = createAdminClient();
            // "Please approve this swap" was split out of SHIFT_SWAP_REQUESTED
            // only so its link lands on Approvals; the "Shift Requests"
            // preference still governs it.
            const prefType = type === 'SHIFT_SWAP_APPROVAL_NEEDED' ? 'SHIFT_SWAP_REQUESTED' : type;
            const { data: disabledPrefs } = await adminClient
                .from('UserNotificationPreference')
                .select('user_id')
                .in('user_id', filteredUserIds)
                .eq('type', prefType)
                .eq('is_enabled', false);

            if (disabledPrefs && disabledPrefs.length > 0) {
                const disabledUserIds = new Set(disabledPrefs.map((p: any) => p.user_id));
                filteredUserIds = filteredUserIds.filter(uid => !disabledUserIds.has(uid));
            }
        }

        if (filteredUserIds.length === 0) {
            return { success: true, message: 'All recipients have disabled this notification type' };
        }

        const insertData = filteredUserIds.map((user_id) => ({
            business_id,
            user_id,
            actor_id: actor_id || null,
            type,
            title,
            message,
            entity_id: entity_id || null,
            entity_type: entity_type || null,
            link_url: link_url || null,
            is_read: false
        }));

        const { error } = await supabase.from('notifications').insert(insertData);
        if (error) {
            console.error('Failed to insert bulk notifications into DB:', error);
            return { success: false, error: error.message };
        }

        // Resolve a page this recipient can actually open (ROSTER_AUDIT 9.21).
        // Swapping the first path segment for the role produced /owner/shifts
        // and /supervisor/shifts, neither of which exists; resolveNotificationLink
        // checks the real pages and falls back to the role's dashboard.
        const resolvePushUrl = (recipientId: string): string => {
            try {
                const role = roleById.get(recipientId) || 'employee';
                const link = link_url || getNotificationRoute(type, entity_id ?? null, role);
                return resolveNotificationLink(link, role);
            } catch (err) {
                console.error('[Notify] Error resolving push url:', err);
                return '/employee/dashboard';
            }
        };

        // Awaited, so the pushes are out before a serverless function is
        // frozen. Callers that must answer fast wrap the whole call in
        // afterResponse() (lib/after-response.ts) rather than not awaiting it.
        await Promise.allSettled(
            filteredUserIds.map((user_id) =>
                sendPushNotification(user_id, title, message, resolvePushUrl(user_id))
            )
        );

        return { success: true };
    } catch (err) {
        console.error('Unexpected error creating notifications:', err);
        return { success: false, error: 'Internal server error while creating notifications' };
    }
}
// --- END APP NOTIFICATIONS ---

/**
 * Notify employees that a roster has been published or updated.
 * Currently logs to audit log and console.
 * Can be extended to send real emails via Resend/SendGrid.
 */
export async function notifyRosterPublished(rosterId: string, businessId: string, updatedBy: string, since?: string) {
    const supabase = await createClient();

    // 1. Get roster details
    const { data: roster } = await supabase
        .from('Roster')
        .select('roster_id, start_date, end_date, status')
        .eq('roster_id', rosterId)
        .single();

    if (!roster) return;

    // Get all shifts in this roster
    const { data: shifts } = await supabase
        .from('Shift')
        .select('shift_id, shift_date, start_time, end_time, created_at, updated_at, business_id, Employee:employee_id(email, first_name, user_id)')
        .eq('roster_id', rosterId);

    if (!shifts || shifts.length === 0) return;

    // Determine which shifts are new or updated since last publish
    // FIX: Using 'since' directly to identify changes relative to the previous state.
    // If 'since' is null/missing, it's a first-time publish, so all shifts are 'new'.
    const lastPublish = since;
    interface UserChangeGroup {
        employee: { email: string; first_name: string; user_id: string };
        newShifts: Record<string, unknown>[];
        updatedShifts: Record<string, unknown>[];
    }
    const userChanges: Record<string, UserChangeGroup> = {};

    for (const shift of shifts) {
        if (!shift.Employee) continue;

        const employee = Array.isArray(shift.Employee) ? shift.Employee[0] : shift.Employee;
        if (!employee) continue;

        const userId = employee.user_id;
        const email = employee.email;
        if (!userId && !email) continue;

        let type: 'new' | 'updated' | 'unchanged' = 'unchanged';
        const updatedAt = new Date(shift.updated_at);

        if (!lastPublish) {
            // First time publish: everything is new
            type = 'new';
        } else {
            const createdAt = new Date(shift.created_at);
            const pubAt = new Date(lastPublish);

            // Use a small buffer (1 second) to avoid race conditions with same-second updates
            const isNew = createdAt.getTime() > pubAt.getTime() + 1000;
            const isUpdated = updatedAt.getTime() > pubAt.getTime() + 1000;

            if (isNew) {
                type = 'new';
            } else if (isUpdated) {
                type = 'updated';
            }
        }

        if (type !== 'unchanged') {
            const key = userId || email;
            if (!userChanges[key]) {
                userChanges[key] = {
                    employee: employee as any,
                    newShifts: [],
                    updatedShifts: []
                };
            }
            if (type === 'new') userChanges[key].newShifts.push(shift);
            else userChanges[key].updatedShifts.push(shift);
        }
    }

    const notifiedUserKeys = Object.keys(userChanges);
    if (notifiedUserKeys.length === 0) return;



    // 4. Log the notification event summary (for audit)
    await logAudit({
        businessId,
        tableName: 'Roster',
        recordId: rosterId,
        action: 'UPDATE',
        changedBy: updatedBy,
        afterValue: {
            notifiedEmployeeCount: notifiedUserKeys.length,
            startDate: roster.start_date,
            endDate: roster.end_date
        },
        reason: 'Grouped roster publish notifications triggered'
    });

    // 5. Send actual notifications and emails (in parallel)
    const promises = notifiedUserKeys.map(async (key) => {
        const { employee, newShifts, updatedShifts } = userChanges[key];
        const { email, first_name, user_id } = employee;

        // Build summary message
        let summaryMessage = '';
        if (newShifts.length > 0 && updatedShifts.length > 0) {
            summaryMessage = `You have ${newShifts.length} new and ${updatedShifts.length} updated shifts in the latest roster.`;
        } else if (newShifts.length > 0) {
            summaryMessage = `You have ${newShifts.length} new shift${newShifts.length > 1 ? 's' : ''} in the latest roster.`;
        } else {
            summaryMessage = `Your shift${updatedShifts.length > 1 ? 's have' : ' has'} been updated in the latest roster.`;
        }

        // Send ONE in-app notification
        if (user_id) {
            await createNotification({
                business_id: businessId,
                user_ids: [user_id],
                type: newShifts.length > 0 ? 'SHIFT_PUBLISHED' : 'SHIFT_UPDATED',
                title: newShifts.length > 0 ? 'New Shifts Assigned' : 'Shifts Updated',
                message: summaryMessage,
                entity_id: rosterId,
                entity_type: 'roster'
            }).catch(err => console.error('[Notify] Grouped in-app notification failed:', err));
        }

        // Send ONE email
        const shiftListHtml = [...newShifts, ...updatedShifts].map(s => {
            const startTime = String(s.start_time);
            const endTime = String(s.end_time);
            const shiftDate = String(s.shift_date);
            // Stored business-local: read the wall clock, never through `new Date`,
            // which moved every time by the server's offset.
            const time = formatShiftTimes(startTime, endTime);
            const statusLabel = newShifts.includes(s) ? '<span style="color: #059669; font-weight: bold;">(New)</span>' : '<span style="color: #d97706; font-weight: bold;">(Updated)</span>';
            return `<div style="padding: 10px; background: #f9fafb; border-radius: 6px; margin-bottom: 8px; border-left: 4px solid ${newShifts.includes(s) ? '#059669' : '#d97706'};">
                <p style="margin: 0;"><strong>Date:</strong> ${formatShiftDay(shiftDate)} ${statusLabel}</p>
                <p style="margin: 3px 0 0 0;"><strong>Time:</strong> ${time}</p>
            </div>`;
        }).join('');

        const html = `
            <div style="font-family: sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
                <h2 style="color: #4f46e5;">AU Payroll System</h2>
                <p>Hi ${first_name},</p>
                <p>${summaryMessage} Details:</p>
                <div style="margin: 20px 0;">
                    ${shiftListHtml}
                </div>
                <p>Please log in to your dashboard to view your full schedule.</p>
                <a href="${getSiteUrl()}/employee/shifts" style="display: inline-block; background: #4f46e5; color: white; padding: 10px 20px; text-decoration: none; border-radius: 6px; margin-top: 10px;">View Full Roster</a>
                <p style="font-size: 12px; color: #6b7280; margin-top: 30px;">This is an automated notification. Please do not reply.</p>
            </div>
        `;

        const text = `Hi ${first_name}, ${summaryMessage} View your schedule: ${getSiteUrl()}/employee/shifts`;

        await sendEmail({
            to: email,
            subject: newShifts.length > 0 ? 'New Shifts Assigned' : 'Shifts Updated',
            html,
            text
        });
    });

    await Promise.allSettled(promises);
}

/**
 * Notify a single employee that a specific shift has been assigned (published).
 */
export async function notifyShiftPublished(
    shiftId: string,
    /** Optional client; defaults to the caller's session. The WhatsApp assistant passes the admin client. */
    db?: SupabaseClient
) {
    const supabase = db ?? await createClient();

    const { data: shift } = await supabase
        .from('Shift')
        .select('*, Employee:employee_id(email, first_name, user_id)')
        .eq('shift_id', shiftId)
        .single();

    if (!shift || !shift.Employee) return;

    const { email, first_name, user_id } = shift.Employee;
    const time = formatShiftTimes(shift.start_time, shift.end_time);

    if (user_id) {
        await createNotification({
            business_id: shift.business_id,
            user_ids: [user_id],
            type: 'SHIFT_PUBLISHED',
            title: 'New Shift Assigned',
            message: `You have been assigned a new shift on ${formatShiftDay(shift.shift_date)} (${time})`,
            entity_id: shiftId,
            entity_type: 'shift',
            party_user_ids: [user_id],
        }).catch(err => console.error('[Notify] In-app single shift publish failed:', err));
    }

    /*
    await sendEmail({
        to: email,
        subject: 'New Shift Assigned',
        html: `<div style="font-family:sans-serif;max-width:600px;margin:auto;padding:20px;border:1px solid #eee;border-radius:10px">
            <h2 style="color:#4f46e5">AU Payroll System</h2>
            <p>Hi ${first_name},</p>
            <p>You have been assigned a <b>new shift</b>:</p>
            <div style="background:#f9fafb;padding:15px;border-radius:8px;margin:20px 0">
                <p style="margin:0"><strong>Date:</strong> ${shift.shift_date}</p>
                <p style="margin:5px 0 0 0"><strong>Time:</strong> ${time}</p>
            </div>
            <a href="${getSiteUrl()}/employee/shifts" style="display:inline-block;background:#4f46e5;color:white;padding:10px 20px;text-decoration:none;border-radius:6px">View Roster</a>
        </div>`,
        text: `Hi ${first_name}, new shift on ${shift.shift_date} (${time}).`,
    });
    */
}

/** What a publish told people, for the roster's confirmation message. */
export interface PublishNotifyResult {
    /** People with at least one shift in this publish. */
    employeeCount: number;
    /** Names of people with no login or no device with notifications on: no push reached them. */
    noDevice: string[];
}

/**
 * Notify everyone whose shifts were just published — ONE notification per
 * person, however many shifts they have (2026-11-29).
 *
 * Publishing a week used to call notifyShiftPublished once per shift, so
 * someone with five shifts got five alerts in the same second. Now they get
 * one: "You have 5 new shifts: Mon 30 Nov (07:45–14:00), …".
 *
 * A push needs a registered device. Someone with none (never turned
 * notifications on, or has not signed in yet) still gets the notification
 * inside the app, and is named in `noDevice` so the roster can tell the owner.
 * They are NOT emailed: an email fallback was built and removed the same day
 * (2026-11-29) because there is no verified sending domain in Resend.
 *
 * Never throws: the publish has already happened.
 */
export async function notifyShiftsPublished(shiftIds: string[], db?: SupabaseClient): Promise<PublishNotifyResult> {
    const result: PublishNotifyResult = { employeeCount: 0, noDevice: [] };
    const ids = [...new Set((shiftIds ?? []).filter(Boolean))];
    if (ids.length === 0) return result;

    try {
        const supabase = db ?? await createClient();
        const { data: rows } = await supabase
            .from('Shift')
            .select('shift_id, business_id, shift_date, start_time, end_time, Employee:employee_id(employee_id, email, first_name, last_name, user_id)')
            .in('shift_id', ids);

        type Person = { employee_id: string; email: string | null; first_name: string | null; last_name: string | null; user_id: string | null };
        type Row = { shift_id: string; business_id: string; shift_date: string; start_time: string; end_time: string };
        const groups = new Map<string, { person: Person; shifts: Row[] }>();
        for (const raw of (rows ?? []) as any[]) {
            const person: Person | null = Array.isArray(raw.Employee) ? raw.Employee[0] : raw.Employee;
            if (!person?.employee_id) continue;
            const group = groups.get(person.employee_id) ?? { person, shifts: [] };
            group.shifts.push(raw as Row);
            groups.set(person.employee_id, group);
        }
        result.employeeCount = groups.size;
        if (groups.size === 0) return result;

        // Who has a device, and who turned "new shift" notifications off —
        // read once, before sending (a send may remove an expired device).
        const admin = createAdminClient();
        const userIds = [...groups.values()].map(g => g.person.user_id).filter(Boolean) as string[];
        const withDevice = new Set<string>();
        const optedOut = new Set<string>();
        let deviceCheckOk = true;
        if (userIds.length > 0) {
            const [subs, prefs] = await Promise.all([
                admin.from('push_subscriptions').select('user_id').in('user_id', userIds),
                admin.from('UserNotificationPreference').select('user_id')
                    .in('user_id', userIds).eq('type', 'SHIFT_PUBLISHED').eq('is_enabled', false),
            ]);
            if (subs.error) deviceCheckOk = false;
            for (const r of subs.data ?? []) withDevice.add(r.user_id as string);
            for (const r of prefs.data ?? []) optedOut.add(r.user_id as string);
        }

        await Promise.allSettled([...groups.values()].map(async ({ person, shifts }) => {
            shifts.sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
            const lines = shifts.map(s => `${formatShiftDay(s.shift_date)} (${formatShiftTimes(s.start_time, s.end_time)})`);
            const single = shifts.length === 1;
            const shown = lines.slice(0, 4).join(', ') + (lines.length > 4 ? ` and ${lines.length - 4} more` : '');
            const title = single ? 'New Shift Assigned' : `${shifts.length} New Shifts Assigned`;
            const message = single
                ? `You have been assigned a new shift on ${lines[0]}`
                : `You have ${shifts.length} new shifts: ${shown}`;

            if (person.user_id) {
                await createNotification({
                    business_id: shifts[0].business_id,
                    user_ids: [person.user_id],
                    type: 'SHIFT_PUBLISHED',
                    title,
                    message,
                    entity_id: shifts[0].shift_id,
                    entity_type: 'shift',
                    party_user_ids: [person.user_id],
                }).catch(err => console.error('[Notify] Shift publish notification failed:', err));
            }

            const hasDevice = !!person.user_id && withDevice.has(person.user_id);
            if (hasDevice || !deviceCheckOk) return;
            if (person.user_id && optedOut.has(person.user_id)) return; // their choice, not a missing device

            result.noDevice.push(`${person.first_name ?? ''} ${person.last_name ?? ''}`.trim() || person.employee_id);
        }));

        result.noDevice.sort();
    } catch (err) {
        console.error('[Notify] Publish notifications failed:', err);
    }
    return result;
}

/**
 * Notify a single employee that a published shift has been updated.
 *
 * Only when something they would notice changed — start, end (and so the
 * date) or, when `previous.shift_type` is given, the type. Callers used to
 * fire this on every save, so a no-op save pinged the employee (5.10). The
 * first five parameters are unchanged; `previous` is optional.
 */
/**
 * Tell the people involved that a shift which already happened was corrected
 * (lib/past-shift-correction.ts). Deliberately not SHIFT_PUBLISHED or
 * SHIFT_DELETED: those read as "you are rostered" / "your shift is cancelled",
 * which is never true of a day that is over.
 */
export async function notifyPastShiftCorrected(opts: {
    businessId: string;
    shiftId: string;
    recipients: Array<{ userId: string | null | undefined; message: string }>;
}) {
    for (const r of opts.recipients) {
        if (!r.userId) continue;
        await createNotification({
            business_id: opts.businessId,
            user_ids: [r.userId],
            type: 'SHIFT_UPDATED',
            title: 'Past shift corrected',
            message: r.message,
            entity_id: opts.shiftId,
            entity_type: 'shift',
            party_user_ids: [r.userId],
        }).catch(err => console.error('[Notify] Past shift correction notice failed:', err));
    }
}

export async function notifyShiftUpdated(
    shiftId: string,
    previousStart: string,
    previousEnd: string,
    businessId?: string,
    userId?: string,
    previous?: { shift_type?: string | null; shift_date?: string | null },
    db?: SupabaseClient
) {
    const supabase = db ?? await createClient();

    const { data: shift } = await supabase
        .from('Shift')
        .select('*, Employee:employee_id(email, first_name, user_id)')
        .eq('shift_id', shiftId)
        .single();

    if (!shift || !shift.Employee) return;

    const { email, first_name } = shift.Employee;
    const finalUserId = userId || shift.Employee.user_id;
    const finalBusId = businessId || shift.business_id;

    const changed = shiftTimesChanged(
        { start_time: previousStart, end_time: previousEnd, shift_type: previous?.shift_type, shift_date: previous?.shift_date },
        {
            start_time: shift.start_time,
            end_time: shift.end_time,
            shift_type: previous?.shift_type !== undefined ? shift.shift_type : undefined,
            shift_date: previous?.shift_date !== undefined ? shift.shift_date : undefined,
        }
    );
    if (!changed) return;

    const newTime = formatShiftTimes(shift.start_time, shift.end_time);
    const oldTime = formatShiftTimes(previousStart, previousEnd);
    const oldDay = formatShiftDay(previousStart);
    const newDay = formatShiftDay(shift.shift_date || shift.start_time);

    if (finalUserId && finalBusId) {
        await createNotification({
            business_id: finalBusId,
            user_ids: [finalUserId],
            type: 'SHIFT_UPDATED',
            title: 'Shift Updated',
            message: oldDay !== newDay
                ? `Your shift on ${oldDay} (${oldTime}) moved to ${newDay} (${newTime})`
                : `Your shift on ${newDay} was changed from ${oldTime} to ${newTime}`,
            entity_id: shiftId,
            entity_type: 'shift',
            party_user_ids: [finalUserId],
        }).catch(err => console.error('[Notify] In-app shift update failed:', err));
    }

    /*
    await sendEmail({
        to: email,
        subject: 'Shift Updated',
        html: `<div style="font-family:sans-serif;max-width:600px;margin:auto;padding:20px;border:1px solid #eee;border-radius:10px">
            <h2 style="color:#4f46e5">AU Payroll System</h2>
            <p>Hi ${first_name},</p>
            <p>Your shift on <strong>${shift.shift_date}</strong> has been <b>updated</b>:</p>
            <div style="background:#f9fafb;padding:15px;border-radius:8px;margin:20px 0">
                <p style="margin:0"><strong>Previous Time:</strong> <s>${oldTime}</s></p>
                <p style="margin:5px 0 0 0"><strong>New Time:</strong> ${newTime}</p>
            </div>
            <a href="${getSiteUrl()}/employee/shifts" style="display:inline-block;background:#4f46e5;color:white;padding:10px 20px;text-decoration:none;border-radius:6px">View Roster</a>
        </div>`,
        text: `Hi ${first_name}, your shift on ${shift.shift_date} was updated to ${newTime}.`,
    });
    */
}

/**
 * Notify a single employee their shift has been removed.
 */
export async function notifyShiftDeleted(employeeEmail: string, employeeName: string, shiftDate: string, shiftTime: string, businessId?: string, userId?: string) {
    if (businessId && userId) {
        await createNotification({
            business_id: businessId,
            user_ids: [userId],
            type: 'SHIFT_DELETED',
            title: 'Shift Cancelled',
            message: `Your shift on ${/^\d{4}-\d{2}-\d{2}/.test(shiftDate) ? formatShiftDay(shiftDate) : shiftDate} (${shiftTime}) has been removed.`,
            entity_id: null,
            entity_type: 'shift',
            party_user_ids: [userId],
        }).catch(err => console.error('[Notify] In-app shift delete failed:', err));
    }

    /*
    await sendEmail({
        to: employeeEmail,
        subject: 'Shift Removed',
        html: `<div style="font-family:sans-serif;max-width:600px;margin:auto;padding:20px;border:1px solid #eee;border-radius:10px">
            <h2 style="color:#4f46e5">AU Payroll System</h2>
            <p>Hi ${employeeName},</p>
            <p>Your shift on <strong>${shiftDate} (${shiftTime})</strong> has been <b>removed</b> from the roster.</p>
            <p>Please contact your manager if you have any questions.</p>
            <a href="${getSiteUrl()}/employee/shifts" style="display:inline-block;background:#4f46e5;color:white;padding:10px 20px;text-decoration:none;border-radius:6px">View Roster</a>
        </div>`,
        text: `Hi ${employeeName}, your shift on ${shiftDate} (${shiftTime}) has been removed.`,
    });
    */
}
