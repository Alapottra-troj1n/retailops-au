import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAuthUser, requireRole, getBusinessTimezone } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createAdminClient } from '@/lib/supabase/admin';
import { createNotification, formatShiftTimes } from '@/lib/notifications';
import { getScopedAuthUser, hasAccess } from '@/lib/permissions';
import { fetchRoleHolders } from '@/lib/permissions/resolve-roles';
import { addDaysToDate, businessToday, localDateOf } from '@/lib/business-time';
import { callerEmployeeId } from '@/lib/roster-guards';

/** "Mon, 7 Sept" for an ISO date key, in the business's own language. */
function humanDate(dateKey: string): string {
    const [y, m, d] = dateKey.split('-').map(Number);
    if (!y || !m || !d) return dateKey;
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-AU', {
        weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
    });
}

/**
 * Tell the owners and managers that a team member is unavailable on one or
 * more days — ONE notification per save, however many days it covered. A
 * "every Wednesday for 8 weeks" save used to be eight separate pings.
 *
 * Every owner and manager of the business except the person who made the
 * change. Managers can be silenced business-wide by the owner's
 * "notify_managers_shifts" toggle, and anyone can switch the type off in
 * their own preferences; createNotification applies both.
 */
async function notifyUnavailable(args: {
    supabase: any;
    businessId: string;
    actorUserId: string;
    employeeId: string;
    dates: string[];
    reason: string | null;
    availabilityId: string | null;
}): Promise<void> {
    if (args.dates.length === 0) return;
    const admin = createAdminClient();

    const [userIds, { data: employee }, rostered] = await Promise.all([
        rosterBuilderUserIds(admin, args.businessId),
        admin.from('Employee').select('first_name, last_name').eq('employee_id', args.employeeId).maybeSingle(),
        publishedShiftsOn(admin, args.businessId, args.employeeId, args.dates),
    ]);

    const recipients = userIds.filter((id: string) => id !== args.actorUserId);
    if (recipients.length === 0) return;

    const name = `${employee?.first_name ?? ''} ${employee?.last_name ?? ''}`.trim() || 'A team member';
    const sorted = [...args.dates].sort();
    const shown = sorted.slice(0, 5).map(humanDate).join(', ');
    const more = sorted.length > 5 ? ` and ${sorted.length - 5} more` : '';
    const when = sorted.length === 1 ? humanDate(sorted[0]) : `${sorted.length} days (${shown}${more})`;
    const because = args.reason ? `: "${args.reason}"` : '';

    // ROSTER_AUDIT 9.22 — a day marked unavailable that already has a
    // PUBLISHED shift is a clash someone has to resolve, not just a note:
    // "Sam marked Tue 8 Sep unavailable but is rostered 09:00–17:00".
    const clash = rostered.length > 0;
    const rosteredText = rostered
        .slice(0, 5)
        .map(s => `${humanDate(localDateOf(s.start_time))} ${formatShiftTimes(s.start_time, s.end_time)}`)
        .join(', ') + (rostered.length > 5 ? ` and ${rostered.length - 5} more` : '');

    await createNotification({
        business_id: args.businessId,
        user_ids: recipients,
        actor_id: args.actorUserId,
        type: 'AVAILABILITY_UNAVAILABLE',
        title: clash
            ? `${name} is unavailable but rostered`
            : sorted.length === 1
                ? `${name} is unavailable on ${when}`
                : `${name} is unavailable on ${sorted.length} days`,
        message: clash
            ? `${name} marked ${when} as unavailable${because} but is rostered ${rosteredText}. Reassign or confirm the shift${rostered.length === 1 ? '' : 's'}.`
            : `${name} marked ${when} as unavailable${because}. Check the roster for ${sorted.length === 1 ? 'that day' : 'those days'}.`,
        entity_id: args.availabilityId,
        entity_type: 'employee_availability',
        link_url: '/owner/roster',
        supabaseClient: args.supabase,
    });
}

/**
 * Everyone who builds the roster: owners, managers, and holders of a custom
 * role with Roster edit access (9.22). Custom-role holders are looked up
 * best-effort — if that read fails, owners and managers are still told.
 */
async function rosterBuilderUserIds(admin: any, businessId: string): Promise<string[]> {
    const ids = new Set<string>();
    const { data: builtIn } = await admin
        .from('User')
        .select('user_id')
        .eq('business_id', businessId)
        .in('role', ['owner', 'manager']);
    for (const r of Array.isArray(builtIn) ? builtIn : []) if (r?.user_id) ids.add(r.user_id);

    try {
        const { data: roles } = await admin
            .from('CustomRole')
            .select('role_id, permissions, is_active')
            .eq('business_id', businessId);
        const rosterRoles = (Array.isArray(roles) ? roles : [])
            .filter((r: any) => r.is_active !== false && hasAccess(r.permissions, 'roster', 'write'))
            .map((r: any) => r.role_id as string);
        if (rosterRoles.length > 0) {
            const holders = await fetchRoleHolders(admin, businessId);
            for (const rid of rosterRoles) for (const h of holders.get(rid) ?? []) ids.add(h.user_id);
        }
    } catch (err) {
        console.error('[availability] Could not resolve custom roster roles:', err);
    }
    return [...ids];
}

/** The employee's PUBLISHED shifts touching any of `dates` (an overnight shift counts on both days). */
async function publishedShiftsOn(
    admin: any,
    businessId: string,
    employeeId: string,
    dates: string[]
): Promise<Array<{ start_time: string; end_time: string }>> {
    if (dates.length === 0) return [];
    const sorted = [...dates].sort();
    const wanted = new Set(dates);
    const { data, error } = await admin
        .from('Shift')
        .select('shift_id, shift_date, start_time, end_time')
        .eq('business_id', businessId)
        .eq('employee_id', employeeId)
        .eq('shift_status', 'published')
        .gte('shift_date', addDaysToDate(sorted[0], -1))
        .lte('shift_date', `${sorted[sorted.length - 1]}T23:59:59`);
    if (error || !Array.isArray(data)) return [];
    return data
        .filter((s: any) => s.start_time && s.end_time &&
            (wanted.has(localDateOf(s.start_time)) || wanted.has(localDateOf(s.end_time))))
        .sort((a: any, b: any) => String(a.start_time).localeCompare(String(b.start_time)));
}

/**
 * May this caller set availability for someone else? Owners, managers and
 * anyone whose (custom or add-on) role can edit the roster. Supervisors,
 * staff and other custom roles manage their own only (9.22).
 */
function canEditOthersAvailability(authUser: { role: string; permissions?: any }): boolean {
    return authUser.role === 'owner' || authUser.role === 'manager' || hasAccess(authUser.permissions, 'roster', 'write');
}

/** May this caller READ someone else's availability? Roster viewers may. */
function canReadOthersAvailability(authUser: { role: string; permissions?: any }): boolean {
    return canEditOthersAvailability(authUser) || authUser.role === 'supervisor' || hasAccess(authUser.permissions, 'roster', 'read');
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
/** A range × a weekly repeat is bounded so one tap cannot write a year of rows. */
const MAX_DATES_PER_SAVE = 120;

/**
 * GET /api/availability
 * 
 * Fetch employee availability
 * Access: Owner, Manager, Employee (own only)
 */
export async function GET(request: NextRequest) {
    try {
        // Scoped, so a roster add-on sees the team's availability on the roster
        // page instead of being held to their own.
        const authUser = await getScopedAuthUser('availability', 'read');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const employee_id = searchParams.get('employee_id');
        const from = searchParams.get('from');
        const to = searchParams.get('to');

        // Only roster viewers may read someone else's availability; everyone
        // else reads their own (was: only the 'employee' role was held to it).
        const readsOthers = canReadOthersAvailability(authUser);
        const supabase = await createClient();

        // The caller's own Employee id — from the auth metadata, or from the
        // Employee row when the metadata predates it. Never '' (not a valid
        // id; the query errors instead of returning nothing).
        const ownId = readsOthers ? undefined : await callerEmployeeId(authUser, supabase);
        if (!readsOthers) {
            if (employee_id && employee_id !== ownId) {
                return errorResponse('Forbidden', 403);
            }
            // No Employee record: there is no availability of one's own.
            if (!ownId) return successResponse([]);
        }

        let query = supabase
            .from('employee_availability')
            .select('*')
            .eq('business_id', authUser.business_id);

        if (employee_id) {
            query = query.eq('employee_id', employee_id);
        } else if (!readsOthers) {
            query = query.eq('employee_id', ownId as string);
        }

        if (from) {
            query = query.gte('date', from);
        }
        if (to) {
            query = query.lte('date', to);
        }

        const { data: availability, error } = await query;

        if (error) return errorResponse(error.message, 400);
        return successResponse(availability);
    } catch (err) {
        console.error('List availability error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/availability
 *
 * Create or update availability for one date, or the same setting for many
 * (a date range, a weekly repeat, or both — the form expands those to a
 * `dates` list and saves once).
 * Access: Employee (own), Owner, Manager
 *
 * Body:
 * {
 *   "employee_id": "FRE0001",
 *   "date": "2026-09-09"            // or
 *   "dates": ["2026-09-09", "2026-09-16"],
 *   "is_available": false,
 *   "reason": "Uni exam",           // optional
 *   "available_from": "09:00",      // optional, available days only
 *   "available_to": "17:00"
 * }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const { employee_id, date, dates: rawDates, is_available, reason, available_from, available_to } = body;

        const dates: string[] = Array.from(new Set<string>(
            (Array.isArray(rawDates) ? rawDates : date ? [date] : []).map((d: unknown) => String(d))
        ));

        if (!employee_id || dates.length === 0 || is_available === undefined) {
            return errorResponse('Missing required fields', 400);
        }
        if (dates.some((d) => !DATE_KEY.test(d))) {
            return errorResponse('Dates must be in YYYY-MM-DD format', 400);
        }
        if (dates.length > MAX_DATES_PER_SAVE) {
            return errorResponse(`You can set at most ${MAX_DATES_PER_SAVE} days at once`, 400);
        }
        if (available_from && available_to && String(available_to) <= String(available_from)) {
            return errorResponse('End time must be after start time', 400);
        }

        // Only roster builders may set someone else's availability (9.22). This
        // was checked for the 'employee' role alone, so a supervisor or any
        // custom role could rewrite anyone's.
        const editsOthers = canEditOthersAvailability(authUser);
        if (employee_id !== authUser.employee_id && !editsOthers) {
            return errorResponse('Forbidden', 403);
        }

        // The employee must belong to the caller's business: the writes below
        // stamp the caller's business_id on whatever id was sent.
        const { data: owner } = await createAdminClient()
            .from('Employee')
            .select('employee_id')
            .eq('employee_id', employee_id)
            .eq('business_id', authUser.business_id)
            .maybeSingle();
        if (!owner) return errorResponse('Employee not found', 404);

        // The past is not for changing, except by a roster builder correcting
        // the record. "Today" is the business's date, not the server's.
        if (!editsOthers) {
            const today = businessToday(await getBusinessTimezone(authUser.business_id));
            if (dates.some((d) => d < today)) {
                return errorResponse('Availability cannot be changed for past dates.', 400);
            }
        }

        const supabase = await createClient();

        // Existing rows for these days, so each is updated rather than duplicated.
        const { data: existingRows, error: existingError } = await supabase
            .from('employee_availability')
            .select('availability_id, date, is_available')
            .eq('employee_id', employee_id)
            .in('date', dates);

        if (existingError) {
            console.error('Failed to read availability:', existingError);
            return errorResponse(existingError.message, 400);
        }

        const existingByDate = new Map<string, { availability_id: string; is_available: boolean }>(
            (Array.isArray(existingRows) ? existingRows : []).map((r: any) => [String(r.date).slice(0, 10), r])
        );

        // Hours belong to an available day. An unavailable day is the whole
        // day: the roster reads is_available alone and blocks it.
        const fields = {
            is_available,
            reason: reason || null,
            available_from: is_available ? (available_from || null) : null,
            available_to: is_available ? (available_to || null) : null,
            updated_at: new Date().toISOString(),
        };

        const records: any[] = [];
        const becameUnavailable: string[] = [];

        for (const day of dates) {
            const existing = existingByDate.get(day);
            let result;

            if (existing) {
                result = await supabase
                    .from('employee_availability')
                    .update(fields)
                    .eq('availability_id', existing.availability_id)
                    .select()
                    .single();
            } else {
                result = await supabase
                    .from('employee_availability')
                    .insert({ business_id: authUser.business_id, employee_id, date: day, ...fields })
                    .select()
                    .single();
            }

            if (result.error) {
                console.error('Failed to upsert availability:', result.error);
                return errorResponse(result.error.message, 400);
            }

            records.push(result.data);

            // Only the transition INTO unavailable is news. Re-saving an
            // already-unavailable day, or setting a day available, is silent.
            if (is_available === false && existing?.is_available !== false) {
                becameUnavailable.push(day);
            }
        }

        // The people who build the roster need to know, and nothing told them.
        if (becameUnavailable.length > 0) {
            try {
                await notifyUnavailable({
                    supabase,
                    businessId: authUser.business_id,
                    actorUserId: authUser.user_id,
                    employeeId: employee_id,
                    dates: becameUnavailable,
                    reason: reason || null,
                    availabilityId: records[0]?.availability_id ?? null,
                });
            } catch (notifyErr) {
                console.error('[availability] Unavailability notification failed:', notifyErr);
            }
        }

        return successResponse(
            { records, count: records.length },
            records.length === 1 ? 'Availability updated' : `Availability updated for ${records.length} days`,
            200
        );
    } catch (err) {
        console.error('Upsert availability error:', err);
        return errorResponse('Internal server error', 500);
    }
}
