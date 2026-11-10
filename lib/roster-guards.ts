/**
 * Server-side roster guards shared by the /api/shift and /api/rosters routes.
 *
 * The pure rules are in lib/roster-rules.ts; this file does the reads and
 * writes around them — who may read which shifts, the caller's own employee
 * id, the context a batch copy is screened against, keeping a roster's status
 * in step with its shifts, and clearing swap requests before a shift goes.
 * Every helper takes the caller's Supabase client so RLS still applies.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/lib/auth';
import { hasAccess, hasApiAccess, requireAnyPermission } from '@/lib/permissions';
import { loadApprovedLeave } from '@/lib/leave-logic';
import { addDaysToDate, hasShiftStarted, localDateOf } from '@/lib/business-time';
import { loadShiftWorkEvidence } from '@/lib/roster-release';
import {
    deleteBlocker,
    isWithinEarlyStartWindow,
    type ShiftWorkEvidence,
    deriveRosterState,
    describeShiftSlot,
    findLeaveForShift,
    planRostersForDates,
    type RosterLike,
    type RosterPlan,
} from '@/lib/roster-rules';

export const ROSTER_LOCKED_MESSAGE = 'This roster is locked. Unlock it before changing its shifts.';

// ─── Who may read which shifts ─────────────────────────────────────────────

/**
 *   'all'        — the roster: every shift, drafts included
 *   'published'  — attendance: every PUBLISHED shift, never a draft
 *   'own'        — My Shifts: the caller's own published shifts only
 */
export type ShiftReadScope = 'all' | 'published' | 'own';

/**
 * Authorise a read of /api/shift or /api/shift/[id] and say how much of it
 * the caller may see (ROSTER_AUDIT.md 1.2).
 *
 * 'My Shifts' used to open the whole shift list, drafts and all, and both
 * Dashboard and Attendance implied it. Now only the roster (owner, manager,
 * supervisor, or Roster read — including the read Task Management implies)
 * sees everything; a DIRECT Attendance grant sees published shifts, which is
 * what the attendance screen compares clock-ins against; and 'shifts' sees the
 * person's own published shifts and nothing else.
 */
export async function authoriseShiftRead(): Promise<{ authUser: AuthUser; scope: ShiftReadScope } | null> {
    const roster = await requireAnyPermission(['roster'], 'read', 'owner', 'manager', 'supervisor');
    if (roster) return { authUser: roster, scope: 'all' };

    // Direct grant only: 'shifts' implies Attendance read for the My Shifts
    // page's own clock-in, and that must not widen into everyone's roster.
    const attendance = await requireAnyPermission(['attendance'], 'read');
    if (attendance && hasAccess(attendance.permissions, 'attendance', 'read')) {
        return { authUser: attendance, scope: 'published' };
    }

    const own = await requireAnyPermission(['shifts'], 'read');
    if (own) return { authUser: own, scope: 'own' };
    return null;
}

/**
 * May this caller read / manage the task list of ANY shift in the business?
 * Owners and managers may; supervisors may read; a custom role (or add-on)
 * may when it holds Task Management — directly or implied by a module whose
 * page shows tasks (Attendance). Everyone else — staff and 'My Shifts'
 * roles — works through the tasks of their OWN shift only (1.3).
 */
export function canManageShiftTasks(authUser: AuthUser, need: 'read' | 'write'): boolean {
    if (authUser.role === 'owner' || authUser.role === 'manager') return true;
    if (need === 'read' && authUser.role === 'supervisor') return true;
    if (authUser.role === 'custom') return hasApiAccess(authUser.permissions, 'checklists', need);
    return false;
}

/**
 * The caller's own Employee id. The auth metadata usually carries it; an
 * owner or manager whose metadata predates the Employee row does not, so fall
 * back to the row itself. Undefined when the caller has no Employee record.
 */
export async function callerEmployeeId(authUser: AuthUser, supabase: SupabaseClient): Promise<string | undefined> {
    if (authUser.employee_id) return authUser.employee_id;
    const { data } = await supabase
        .from('Employee')
        .select('employee_id')
        .eq('user_id', authUser.user_id)
        .eq('business_id', authUser.business_id)
        .maybeSingle();
    return data?.employee_id ?? undefined;
}

// ─── Ownership of ids sent in a body (1.5) ─────────────────────────────────

/**
 * The employee a body names, proven to be in the caller's business. The FK
 * check alone runs past RLS, so an id from another business would be accepted.
 */
export async function loadBusinessEmployee(
    supabase: SupabaseClient,
    businessId: string,
    employeeId: string
): Promise<{ employee_id: string; status: string | null; first_name: string | null; last_name: string | null } | null> {
    const { data } = await supabase
        .from('Employee')
        .select('employee_id, status, first_name, last_name')
        .eq('employee_id', employeeId)
        .eq('business_id', businessId)
        .maybeSingle();
    return data ?? null;
}

export async function loadBusinessRoster(
    supabase: SupabaseClient,
    businessId: string,
    rosterId: string
): Promise<(RosterLike & { published_at?: string | null }) | null> {
    const { data } = await supabase
        .from('Roster')
        .select('roster_id, start_date, end_date, status, published_at')
        .eq('roster_id', rosterId)
        .eq('business_id', businessId)
        .maybeSingle();
    return data ?? null;
}

// ─── Batch screening context (copy paths) ──────────────────────────────────

export interface ScreenData {
    existing: Array<{ shift_id: string; employee_id: string | null; start_time: string; end_time: string }>;
    leaves: Array<{ employee_id: string; start_date: string; end_date: string }>;
    inactiveEmployeeIds: Set<string>;
    names: Map<string, string>;
}

/**
 * Everything screenPlannedShifts needs for shifts landing in [from, to]:
 * the shifts already there (from the day before, for overnight ones), the
 * approved leave and status of every employee involved.
 *
 * @throws on any failed read — a copy must not decide "no conflicts" because
 *         the database did not answer.
 */
export async function loadScreenData(
    supabase: SupabaseClient,
    businessId: string,
    employeeIds: string[],
    from: string,
    to: string
): Promise<ScreenData> {
    const ids = Array.from(new Set(employeeIds.filter(Boolean)));
    const [shiftsRes, employeesRes, leaves] = await Promise.all([
        supabase
            .from('Shift')
            .select('shift_id, employee_id, start_time, end_time')
            .eq('business_id', businessId)
            .gte('shift_date', addDaysToDate(from, -1))
            .lte('shift_date', to),
        ids.length > 0
            ? supabase
                .from('Employee')
                .select('employee_id, status, first_name, last_name')
                .eq('business_id', businessId)
                .in('employee_id', ids)
            : Promise.resolve({ data: [], error: null }),
        loadApprovedLeave(businessId, ids, addDaysToDate(from, -1), to, supabase),
    ]);
    if (shiftsRes.error) throw new Error(`Failed to check existing shifts: ${shiftsRes.error.message}`);
    if (employeesRes.error) throw new Error(`Failed to check employees: ${employeesRes.error.message}`);

    const employees = (employeesRes.data ?? []) as Array<{ employee_id: string; status: string | null; first_name: string | null; last_name: string | null }>;
    const known = new Set(employees.map((e) => e.employee_id));
    const inactive = new Set(employees.filter((e) => e.status !== 'active').map((e) => e.employee_id));
    // An id that is not an employee of this business is treated as inactive:
    // it cannot be rostered here.
    for (const id of ids) if (!known.has(id)) inactive.add(id);

    return {
        existing: (shiftsRes.data ?? []) as ScreenData['existing'],
        leaves,
        inactiveEmployeeIds: inactive,
        names: new Map(employees.map((e) => [e.employee_id, `${e.first_name ?? ''} ${e.last_name ?? ''}`.trim() || 'Employee'])),
    };
}

// ─── Publishing ────────────────────────────────────────────────────────────

export interface PublishCandidate {
    shift_id: string;
    employee_id: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
}

/**
 * Which drafts may be published. A shift whose employee is on approved leave
 * on any day of it, or is no longer active, is refused and reported — the
 * copy paths used to re-roster such people and publish then notified them
 * (3.2). Unassigned shifts always pass (there is no one to notify).
 *
 * @throws LeaveConflictCheckError / Error when a read fails.
 */
export async function screenForPublish<T extends PublishCandidate>(
    supabase: SupabaseClient,
    businessId: string,
    shifts: T[]
): Promise<{ publishable: T[]; refused: Array<{ shift_id: string; reason: string }> }> {
    const assigned = shifts.filter((s) => s.employee_id);
    if (assigned.length === 0) return { publishable: shifts, refused: [] };
    const dates = shifts.map((s) => localDateOf(s.shift_date)).sort();
    const data = await loadScreenData(
        supabase,
        businessId,
        assigned.map((s) => s.employee_id!),
        dates[0],
        addDaysToDate(dates[dates.length - 1], 1)
    );
    const publishable: T[] = [];
    const refused: Array<{ shift_id: string; reason: string }> = [];
    for (const s of shifts) {
        const who = s.employee_id ? data.names.get(s.employee_id) ?? 'Employee' : '';
        if (s.employee_id && data.inactiveEmployeeIds.has(s.employee_id)) {
            refused.push({ shift_id: s.shift_id, reason: `${who} is no longer active (${describeShiftSlot(s)})` });
        } else if (findLeaveForShift(s, data.leaves)) {
            refused.push({ shift_id: s.shift_id, reason: `${who} is on approved leave (${describeShiftSlot(s)})` });
        } else {
            publishable.push(s);
        }
    }
    return { publishable, refused };
}

// ─── Rosters: which one a date belongs to, and their status ────────────────

/** Rosters that could cover or border any of `dates` (a week either side). */
export async function loadRostersAround(
    supabase: SupabaseClient,
    businessId: string,
    from: string,
    to: string
): Promise<RosterLike[]> {
    const { data, error } = await supabase
        .from('Roster')
        .select('roster_id, start_date, end_date, status')
        .eq('business_id', businessId)
        .lte('start_date', addDaysToDate(to, 7))
        .gte('end_date', addDaysToDate(from, -7));
    if (error) throw new Error(`Failed to load rosters: ${error.message}`);
    return (data ?? []) as RosterLike[];
}

/**
 * Carry out a roster plan: grow the rosters it grows, create the ones it
 * creates. Returns date -> real roster_id and the ids created here, so a
 * caller whose shift insert then fails can remove them again (no orphan
 * rosters — 4.6).
 */
export async function applyRosterPlan(
    supabase: SupabaseClient,
    businessId: string,
    userId: string,
    plan: RosterPlan
): Promise<{ rosterIdByDate: Map<string, string>; createdRosterIds: string[] }> {
    const nowIso = new Date().toISOString();
    for (const [rosterId, range] of plan.expand) {
        const { error } = await supabase
            .from('Roster')
            .update({ ...range, updated_at: nowIso })
            .eq('roster_id', rosterId)
            .eq('business_id', businessId);
        if (error) throw new Error(`Failed to extend the roster: ${error.message}`);
    }

    const idByKey = new Map<string, string>();
    const createdRosterIds: string[] = [];
    for (const c of plan.create) {
        const { data, error } = await supabase
            .from('Roster')
            .insert({ business_id: businessId, start_date: c.start_date, end_date: c.end_date, status: 'draft', created_by: userId })
            .select('roster_id')
            .single();
        if (error || !data) {
            await deleteRostersQuietly(supabase, businessId, createdRosterIds);
            throw new Error(`Failed to create the roster: ${error?.message ?? 'no row returned'}`);
        }
        idByKey.set(c.key, data.roster_id);
        createdRosterIds.push(data.roster_id);
    }

    const rosterIdByDate = new Map<string, string>();
    for (const [date, idOrKey] of plan.byDate) rosterIdByDate.set(date, idByKey.get(idOrKey) ?? idOrKey);
    return { rosterIdByDate, createdRosterIds };
}

/** Plan and apply rosters for a set of shift dates in one call. */
export async function resolveRostersForDates(
    supabase: SupabaseClient,
    businessId: string,
    userId: string,
    dates: string[]
): Promise<{ rosterIdByDate: Map<string, string>; createdRosterIds: string[]; lockedDates: Set<string> }> {
    const sorted = Array.from(new Set(dates)).sort();
    if (sorted.length === 0) return { rosterIdByDate: new Map(), createdRosterIds: [], lockedDates: new Set() };
    const rosters = await loadRostersAround(supabase, businessId, sorted[0], sorted[sorted.length - 1]);
    const plan = planRostersForDates(rosters, sorted);
    // A locked roster is never grown or written to; the caller refuses or skips.
    const applied = await applyRosterPlan(supabase, businessId, userId, plan);
    return { ...applied, lockedDates: plan.locked };
}

/**
 * Remove rosters this request created, when what they were for failed — but
 * only while they are still EMPTY. Shift.roster_id cascades on delete, so a
 * roster another request has meanwhile put a shift into must be kept, or that
 * shift would silently go with it. Each roster is re-counted just before its
 * delete, and one that cannot be counted is kept (an empty draft roster is
 * harmless; a lost shift is not).
 *
 * The count and the delete are two statements: a shift inserted between them
 * could still be lost. Closing that fully needs a DELETE … WHERE NOT EXISTS in
 * the database (an RPC); the window here is a few milliseconds.
 */
export async function deleteRostersQuietly(supabase: SupabaseClient, businessId: string, rosterIds: string[]) {
    for (const rosterId of Array.from(new Set(rosterIds))) {
        const { count, error: countError } = await supabase
            .from('Shift')
            .select('shift_id', { count: 'exact', head: true })
            .eq('roster_id', rosterId);
        if (countError || count === null || count === undefined) {
            console.error(`[Roster] Could not check roster ${rosterId} is empty; keeping it.`, countError?.message ?? '');
            continue;
        }
        if (count > 0) continue; // another request has used it meanwhile — keep it
        const { error } = await supabase
            .from('Roster')
            .delete()
            .eq('business_id', businessId)
            .eq('roster_id', rosterId)
            // Only a roster this request created as a draft; never one since
            // published or locked by someone else.
            .eq('status', 'draft');
        if (error) console.error('[Roster] Could not remove a roster left empty by a failed write:', rosterId, error.message);
    }
}

/**
 * Bring each roster's status in line with its shifts (4.2): published while
 * it holds a published shift, draft otherwise, and `published_at` cleared once
 * it is empty. `publishedNow` stamps published_at — every publish action does,
 * so "what changed since the last publish" really means the last one.
 */
export async function syncRosterStatus(
    supabase: SupabaseClient,
    businessId: string,
    rosterIds: Array<string | null | undefined>,
    opts: { publishedNow?: boolean } = {}
): Promise<void> {
    const ids = Array.from(new Set(rosterIds.filter((id): id is string => !!id)));
    const nowIso = new Date().toISOString();
    for (const rosterId of ids) {
        const [rosterRes, totalRes, publishedRes] = await Promise.all([
            supabase.from('Roster').select('status').eq('roster_id', rosterId).eq('business_id', businessId).maybeSingle(),
            supabase.from('Shift').select('shift_id', { count: 'exact', head: true }).eq('roster_id', rosterId),
            supabase.from('Shift').select('shift_id', { count: 'exact', head: true }).eq('roster_id', rosterId).eq('shift_status', 'published'),
        ]);
        if (rosterRes.error || !rosterRes.data || totalRes.error || publishedRes.error) {
            console.error(`[Roster] Could not re-check the status of roster ${rosterId}`);
            continue;
        }
        const next = deriveRosterState(rosterRes.data, { total: totalRes.count ?? 0, published: publishedRes.count ?? 0 });
        const update: Record<string, unknown> = { status: next.status, updated_at: nowIso };
        if (next.clearPublishedAt) update.published_at = null;
        else if (opts.publishedNow && next.status === 'published') update.published_at = nowIso;
        if (next.status === rosterRes.data.status && !update.published_at && !next.clearPublishedAt) continue;
        const { error } = await supabase.from('Roster').update(update).eq('roster_id', rosterId).eq('business_id', businessId);
        if (error) console.error(`[Roster] Could not update the status of roster ${rosterId}:`, error.message);
    }
}

// ─── Which shifts may be deleted ──────────────────────────────────────────

export interface DeleteCandidate {
    shift_id: string;
    employee_id?: string | null;
    shift_status?: string | null;
    start_time: string;
    end_time: string;
}

/**
 * Split shifts into deletable and refused (with the reason) by deleteBlocker:
 * a started published shift is never deleted, and no shift — draft or not —
 * that has started (or whose early-start window is open) and has a clock-in or
 * an acted-on task, because the delete would cascade those tasks away.
 * Clock-ins and tasks are only read for shifts where that can matter.
 *
 * @throws when those reads fail — a delete must not proceed on "no evidence"
 *         the database did not give.
 */
export async function screenShiftsForDelete<T extends DeleteCandidate>(
    supabase: SupabaseClient,
    businessId: string,
    shifts: T[],
    nowLocal: string,
    timezone?: string | null
): Promise<{ deletable: T[]; refused: Array<{ shift: T; reason: string }> }> {
    const inPlay = shifts.filter((s) => hasShiftStarted(s, nowLocal) || isWithinEarlyStartWindow(s, nowLocal));
    const evidence = inPlay.length > 0
        ? await loadShiftWorkEvidence(supabase, businessId, inPlay, timezone)
        : new Map<string, ShiftWorkEvidence>();
    const deletable: T[] = [];
    const refused: Array<{ shift: T; reason: string }> = [];
    for (const s of shifts) {
        const reason = deleteBlocker(s, nowLocal, evidence.get(s.shift_id));
        if (reason) refused.push({ shift: s, reason });
        else deletable.push(s);
    }
    return { deletable, refused };
}

// ─── Swap requests pointing at a shift that is about to go (4.3) ───────────

/**
 * Before a shift is deleted: cancel the open swap requests that offered it
 * as the TARGET, and unhook the rest. The FK had no ON DELETE action, so a
 * shift someone had offered in a swap could not be deleted at all — and a
 * roster delete failed half-way. (Requests where it is the requester's own
 * shift cascade with it.) Migration 041 makes the FK SET NULL as a backstop.
 */
export async function releaseSwapTargets(
    supabase: SupabaseClient,
    businessId: string,
    shiftIds: string[]
): Promise<{ error: string | null }> {
    if (shiftIds.length === 0) return { error: null };
    const nowIso = new Date().toISOString();
    const cancel = await supabase
        .from('ShiftSwapRequest')
        .update({ status: 'cancelled', updated_at: nowIso })
        .eq('business_id', businessId)
        .in('target_shift_id', shiftIds)
        .in('status', ['pending_acceptance', 'pending_approval']);
    if (cancel.error) return { error: cancel.error.message };
    const unhook = await supabase
        .from('ShiftSwapRequest')
        .update({ target_shift_id: null, updated_at: nowIso })
        .eq('business_id', businessId)
        .in('target_shift_id', shiftIds);
    return { error: unhook.error?.message ?? null };
}

/** "09:00 - 17:00" for the removal notification. */
export function shiftTimeLabel(shift: { start_time: string; end_time: string }): string {
    const t = (v: string) => String(v).replace(' ', 'T').split('T')[1]?.substring(0, 5) ?? '';
    return `${t(shift.start_time)} - ${t(shift.end_time)}`;
}
