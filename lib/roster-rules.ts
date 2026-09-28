/**
 * Roster rules, one answer per question. See ROSTER_AUDIT.md §3 and §4.
 *
 * Every shift write path — create, edit, drag, copy-many, copy-shifts,
 * duplicate, publish — used to carry its own copy of "does this overlap?",
 * "is this person on leave?" and "which roster does this date belong to?",
 * and each gave a different answer (inclusive vs strict overlap, leave checked
 * by one path and not the next, a roster picked with an unordered limit(1)).
 * The rules now live here, pure, so they are tested once and every route asks
 * the same function.
 *
 * All timestamps are business-local wall-clock strings (see
 * lib/business-time.ts) and are compared as strings — never `new Date(naive)`.
 */
import { addDaysToDate, localDateOf, minutesBetweenLocal, normalizeLocalTimestamp } from './business-time';

export interface ShiftSpan {
    start_time: string;
    end_time: string;
}

export interface ShiftLike extends ShiftSpan {
    shift_id?: string;
    employee_id?: string | null;
}

// ─── Shift times ────────────────────────────────────────────────────────────

const LOCAL_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

/** A start and end that parse, with the end strictly after the start. */
export function isValidShiftSpan(shift: Partial<ShiftSpan> | null | undefined): boolean {
    if (!shift?.start_time || !shift?.end_time) return false;
    const start = normalizeLocalTimestamp(shift.start_time);
    const end = normalizeLocalTimestamp(shift.end_time);
    return LOCAL_TS.test(start) && LOCAL_TS.test(end) && start < end;
}

/**
 * THE overlap rule: strict. Two shifts clash only when each starts before the
 * other ends, so back-to-back shifts (one ends 14:00, the next starts 14:00)
 * are fine — including an overnight shift from the day before that ends at
 * the moment the next one starts.
 */
export function shiftsOverlap(a: ShiftSpan, b: ShiftSpan): boolean {
    const aStart = normalizeLocalTimestamp(a.start_time);
    const aEnd = normalizeLocalTimestamp(a.end_time);
    const bStart = normalizeLocalTimestamp(b.start_time);
    const bEnd = normalizeLocalTimestamp(b.end_time);
    return aStart < bEnd && aEnd > bStart;
}

/**
 * The first of `others` held by the same employee that overlaps `candidate`.
 * An unassigned candidate never clashes (there is no one to double-book), and
 * `excludeShiftId` leaves the shift being edited out of its own check.
 */
export function findOverlappingShift<T extends ShiftLike>(
    candidate: ShiftLike,
    others: T[],
    excludeShiftId?: string | null
): T | undefined {
    if (!candidate.employee_id) return undefined;
    return others.find(
        (o) =>
            o.employee_id === candidate.employee_id &&
            (!excludeShiftId || o.shift_id !== excludeShiftId) &&
            shiftsOverlap(candidate, o)
    );
}

/**
 * The calendar days a shift touches, first to last. An overnight shift
 * touches two; one that ends exactly at midnight does not reach into the
 * next day.
 */
export function shiftCalendarDays(shift: ShiftSpan): { first: string; last: string } {
    const first = localDateOf(shift.start_time);
    const end = normalizeLocalTimestamp(shift.end_time);
    let last = end.slice(0, 10);
    if (end.slice(11) === '00:00:00' && last > first) last = addDaysToDate(last, -1);
    return { first, last: last < first ? first : last };
}

// ─── Leave ──────────────────────────────────────────────────────────────────

export interface LeaveRangeRow {
    employee_id?: string | null;
    start_date: string;
    end_date: string;
}

/**
 * Does approved leave cover any day of this shift? A 22:00–06:00 shift the
 * night before a day of leave ends ON that day, so it counts — checking
 * shift_date alone let it through.
 */
export function leaveCoversShift(leave: LeaveRangeRow, shift: ShiftSpan): boolean {
    const { first, last } = shiftCalendarDays(shift);
    return localDateOf(leave.start_date) <= last && localDateOf(leave.end_date) >= first;
}

/** The first leave row for this shift's employee that covers the shift. */
export function findLeaveForShift<T extends LeaveRangeRow>(
    shift: ShiftLike,
    leaves: T[]
): T | undefined {
    if (!shift.employee_id) return undefined;
    return leaves.find((l) => l.employee_id === shift.employee_id && leaveCoversShift(l, shift));
}

// ─── Task ticking window (9.6) ──────────────────────────────────────────────

/**
 * How early before the start staff may begin ticking a shift's tasks. Matches
 * the My Shifts UI (MAX_EARLY_START_MS in lib/shift-utils.ts), so the server
 * never refuses what the screen offered.
 */
export const TASK_WINDOW_BEFORE_START_MINUTES = 4 * 60;
/** How long after the end staff may still tick (a late clock-out, a forgotten task) — same as the UI. */
export const TASK_WINDOW_AFTER_END_MINUTES = 16 * 60;

/**
 * May a staff member tick this shift's tasks right now? From four hours
 * before the start until sixteen hours after the end — so a shift a week away
 * cannot be "done" from the grid, but a shift that ran late still can.
 */
export function isTaskWindowOpen(shift: ShiftSpan, nowLocal: string): boolean {
    if (!shift.start_time || !shift.end_time) return false;
    const minutesUntilStart = minutesBetweenLocal(nowLocal, shift.start_time);
    const minutesSinceEnd = minutesBetweenLocal(shift.end_time, nowLocal);
    return minutesUntilStart <= TASK_WINDOW_BEFORE_START_MINUTES && minutesSinceEnd <= TASK_WINDOW_AFTER_END_MINUTES;
}

// ─── Is a shift already being worked? ──────────────────────────────────────

/** A stored local timestamp moved by `minutes` (wall-clock arithmetic). */
export function addMinutesLocal(value: string, minutes: number): string {
    const ms = Date.parse(`${normalizeLocalTimestamp(value)}Z`) + minutes * 60_000;
    return new Date(ms).toISOString().slice(0, 19);
}

/** The task fields that say a task was acted on. */
export interface ShiftTaskMark {
    status?: string | null;
    proof_image_url?: string | null;
    completed_at?: string | null;
}

/** Ticked, N/A, not-done, or carrying a photo — anything but an untouched pending task. */
export function isTaskTouched(task: ShiftTaskMark): boolean {
    return (task.status ?? 'pending') !== 'pending' || !!task.proof_image_url || !!task.completed_at;
}

/**
 * What says a shift is already being worked: the clock-ins (business-local
 * wall-clock) of the shift's employee, and the shift's tasks.
 */
export interface ShiftWorkEvidence {
    clockInsLocal?: string[];
    tasks?: ShiftTaskMark[];
}

/**
 * The window a clock-in counts for a shift in: from the earliest a person may
 * start (TASK_WINDOW_BEFORE_START_MINUTES before the start — the same lead the
 * My Shifts clock-in allows) to the end.
 */
export function clockInWindow(shift: ShiftSpan): { from: string; to: string } {
    return {
        from: addMinutesLocal(shift.start_time, -TASK_WINDOW_BEFORE_START_MINUTES),
        to: normalizeLocalTimestamp(shift.end_time),
    };
}

/** Has someone clocked in, or acted on a task, for this shift? */
export function isShiftBeingWorked(shift: ShiftSpan, evidence: ShiftWorkEvidence | undefined): boolean {
    if (!evidence) return false;
    if ((evidence.tasks ?? []).some(isTaskTouched)) return true;
    const { from, to } = clockInWindow(shift);
    return (evidence.clockInsLocal ?? []).some((c) => {
        const t = normalizeLocalTimestamp(c);
        return t >= from && t <= to;
    });
}

/** Has the early-start window (4h before the start) opened, by the business clock? */
export function isWithinEarlyStartWindow(shift: { start_time?: string | null }, nowLocal: string): boolean {
    return !!shift.start_time && minutesBetweenLocal(nowLocal, shift.start_time) <= TASK_WINDOW_BEFORE_START_MINUTES;
}

export type ReleaseBlock = 'started' | 'starting_soon' | 'being_worked';

/**
 * May a shift be taken off its employee (leave approval, deactivation)?
 * Only when it has not started, its start is MORE than four hours away (staff
 * may clock in and tick tasks from four hours before), and nobody has clocked
 * in for it or acted on one of its tasks. Returns why not, or null.
 */
export function releaseBlocker(shift: ShiftSpan, nowLocal: string, evidence?: ShiftWorkEvidence): ReleaseBlock | null {
    if (!shift.start_time) return 'started';
    const now = normalizeLocalTimestamp(nowLocal);
    if (normalizeLocalTimestamp(shift.start_time) <= now) return 'started';
    if (isShiftBeingWorked(shift, evidence)) return 'being_worked';
    if (isWithinEarlyStartWindow(shift, nowLocal)) return 'starting_soon';
    return null;
}

/**
 * May a shift be deleted? Refused when
 *   - it is published and has started (worked time, and the employee's record);
 *   - it is being worked — a clock-in or an acted-on task — and it has started
 *     or its early-start window is open, draft or not: deleting it would
 *     cascade the ticked tasks and orphan the clock-in.
 * Returns the reason, or null.
 */
export function deleteBlocker(
    shift: ShiftSpan & { shift_status?: string | null },
    nowLocal: string,
    evidence?: ShiftWorkEvidence
): string | null {
    const started = normalizeLocalTimestamp(shift.start_time) <= normalizeLocalTimestamp(nowLocal);
    if (started && shift.shift_status !== 'draft') return 'Published shift has already started';
    if ((started || isWithinEarlyStartWindow(shift, nowLocal)) && isShiftBeingWorked(shift, evidence)) {
        return 'The shift is already being worked (clocked in or tasks completed)';
    }
    return null;
}

/**
 * "2 skipped: the roster is locked; 1 skipped: published shift has already
 * started" — skipped rows grouped by reason, for the bulk-delete toast.
 */
export function describeSkipReasons(skipped: Array<{ reason?: string | null }> | null | undefined): string {
    const counts = new Map<string, number>();
    for (const s of skipped ?? []) {
        const reason = (s.reason || 'could not be deleted').trim();
        counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    return Array.from(counts, ([reason, n]) => `${n} × ${reason}`).join('; ');
}

// ─── Rosters ────────────────────────────────────────────────────────────────

export interface RosterLike {
    roster_id: string;
    start_date: string;
    end_date: string;
    status?: string | null;
}

/** Monday–Sunday week containing `date` (the roster's default block). */
export function weekOf(date: string): { start: string; end: string } {
    const day = new Date(`${localDateOf(date)}T00:00:00Z`).getUTCDay();
    const start = addDaysToDate(localDateOf(date), day === 0 ? -6 : 1 - day);
    return { start, end: addDaysToDate(start, 6) };
}

export function rosterCoversDate(roster: RosterLike, date: string): boolean {
    const d = localDateOf(date);
    return localDateOf(roster.start_date) <= d && localDateOf(roster.end_date) >= d;
}

export function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
    return localDateOf(aStart) <= localDateOf(bEnd) && localDateOf(aEnd) >= localDateOf(bStart);
}

/**
 * The roster a date belongs to, chosen deterministically when (legacy data)
 * more than one covers it: the narrowest, then the latest start, then the id.
 * It replaces an unordered `limit(1)` that could pick a different roster for
 * the same day on two requests.
 */
export function pickRosterForDate<T extends RosterLike>(rosters: T[], date: string): T | undefined {
    const span = (r: RosterLike) =>
        Date.parse(`${localDateOf(r.end_date)}T00:00:00Z`) - Date.parse(`${localDateOf(r.start_date)}T00:00:00Z`);
    return rosters
        .filter((r) => rosterCoversDate(r, date))
        .sort((a, b) =>
            span(a) - span(b) ||
            localDateOf(b.start_date).localeCompare(localDateOf(a.start_date)) ||
            a.roster_id.localeCompare(b.roster_id)
        )[0];
}

/**
 * The widest run of days around `date`, inside its Mon–Sun week, that no
 * roster covers. Only meaningful for a date no roster covers.
 */
export function freeBlockAround(rosters: RosterLike[], date: string): { start: string; end: string } {
    const d = localDateOf(date);
    const week = weekOf(d);
    let start = week.start;
    let end = week.end;
    for (const r of rosters) {
        const rs = localDateOf(r.start_date);
        const re = localDateOf(r.end_date);
        if (re < d && re >= start) start = addDaysToDate(re, 1);
        if (rs > d && rs <= end) end = addDaysToDate(rs, -1);
    }
    return { start, end };
}

export type RosterPlanStep =
    | { kind: 'use'; roster_id: string }
    | { kind: 'expand'; roster_id: string; start_date: string; end_date: string }
    | { kind: 'create'; key: string; start_date: string; end_date: string };

export interface RosterPlan {
    /** date -> roster_id, or the `key` of a roster still to be created. */
    byDate: Map<string, string>;
    /** Existing rosters whose dates must grow, with their final bounds. */
    expand: Map<string, { start_date: string; end_date: string }>;
    /** New rosters to create, keyed by a placeholder id used in byDate. */
    create: Array<{ key: string; start_date: string; end_date: string }>;
    /** Dates whose covering roster is locked — nothing may be added there. */
    locked: Set<string>;
}

/**
 * Decide, for every date, which roster its shift belongs to — without ever
 * creating two rosters that overlap:
 *
 *   - a roster that covers the date: use it;
 *   - otherwise the free days around it in its week (freeBlockAround) are
 *     either added to an unlocked roster that touches them, or become a new
 *     roster of their own.
 *
 * Growth is bounded by the shift's own WEEK, never by whatever period the
 * screen happened to show (9.3 — a fortnight view stretched a roster to 25
 * days and into the next roster).
 */
export function planRostersForDates(rosters: RosterLike[], dates: string[]): RosterPlan {
    const working: RosterLike[] = rosters.map((r) => ({
        ...r,
        start_date: localDateOf(r.start_date),
        end_date: localDateOf(r.end_date),
    }));
    const plan: RosterPlan = { byDate: new Map(), expand: new Map(), create: [], locked: new Set() };
    const unique = Array.from(new Set(dates.map(localDateOf))).sort();

    for (const date of unique) {
        const covering = pickRosterForDate(working, date);
        if (covering) {
            if (covering.status === 'locked') plan.locked.add(date);
            plan.byDate.set(date, covering.roster_id);
            continue;
        }

        const block = freeBlockAround(working, date);
        const week = weekOf(date);
        // Only a roster that already reaches into this week may grow into the
        // rest of it — a weekly roster must not become a fortnightly one
        // because a shift was added the week after.
        const growable = working.filter((r) => r.status !== 'locked' && rangesOverlap(r.start_date, r.end_date, week.start, week.end));
        const before = growable.find((r) => r.end_date === addDaysToDate(block.start, -1));
        const after = growable.find((r) => r.start_date === addDaysToDate(block.end, 1));
        const grow = before ?? after;

        if (grow) {
            if (grow.end_date < block.start) grow.end_date = block.end;
            else grow.start_date = block.start;
            if (grow.roster_id.startsWith('new:')) {
                const entry = plan.create.find((c) => c.key === grow.roster_id)!;
                entry.start_date = grow.start_date;
                entry.end_date = grow.end_date;
            } else {
                plan.expand.set(grow.roster_id, { start_date: grow.start_date, end_date: grow.end_date });
            }
            plan.byDate.set(date, grow.roster_id);
        } else {
            const key = `new:${plan.create.length}`;
            plan.create.push({ key, start_date: block.start, end_date: block.end });
            working.push({ roster_id: key, start_date: block.start, end_date: block.end, status: 'draft' });
            plan.byDate.set(date, key);
        }
    }
    return plan;
}

// ─── Screening a batch of new shifts (copy paths) ──────────────────────────

export type SkipCode = 'invalid_time' | 'past' | 'inactive' | 'leave' | 'overlap' | 'duplicate' | 'locked';

export interface PlannedShift extends ShiftSpan {
    employee_id: string | null;
    shift_date: string;
}

export interface ScreenContext {
    /** Shifts already on the roster around the target dates (all employees). */
    existing: Array<ShiftLike & { employee_id: string | null }>;
    /** Approved leave for the employees involved. */
    leaves: LeaveRangeRow[];
    /** Employees who are no longer active. */
    inactiveEmployeeIds: Set<string>;
    /** Business-local "now"; shifts starting before it are not created. */
    nowLocal: string;
    /** Dates whose roster is locked. */
    lockedDates?: Set<string>;
    /** employee_id -> display name, for the messages. */
    names?: Map<string, string>;
}

export interface SkippedShift<P> {
    planned: P;
    code: SkipCode;
    reason: string;
}

/** "Mon 07 Sep 09:00–17:00", built from the strings (no timezone involved). */
export function describeShiftSlot(shift: ShiftSpan): string {
    const start = normalizeLocalTimestamp(shift.start_time);
    const end = normalizeLocalTimestamp(shift.end_time);
    const day = new Date(`${start.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', {
        weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC',
    });
    return `${day} ${start.slice(11, 16)}–${end.slice(11, 16)}`;
}

/**
 * Which of a batch of shifts about to be created may actually be created.
 * One rule set for copy-many, copy-shifts and duplicate: a shift is SKIPPED
 * (and reported, never silently dropped) when it
 *   - has an end at or before its start,
 *   - would start in the past,
 *   - lands in a locked roster,
 *   - belongs to an inactive employee,
 *   - falls on the employee's approved leave (any day of it),
 *   - overlaps another shift of the same employee — already rostered, or
 *     accepted earlier in this same batch (strict overlap, as everywhere),
 *   - or, unassigned, exactly repeats an unassigned slot already there.
 */
export function screenPlannedShifts<P extends PlannedShift>(
    planned: P[],
    ctx: ScreenContext
): { accepted: P[]; skipped: SkippedShift<P>[] } {
    const accepted: P[] = [];
    const skipped: SkippedShift<P>[] = [];
    const name = (id: string | null) => (id && ctx.names?.get(id)) || 'Employee';
    const now = normalizeLocalTimestamp(ctx.nowLocal);

    for (const p of planned) {
        const slot = isValidShiftSpan(p) ? describeShiftSlot(p) : `${localDateOf(p.shift_date)}`;
        const skip = (code: SkipCode, reason: string) => skipped.push({ planned: p, code, reason });

        if (!isValidShiftSpan(p)) { skip('invalid_time', `Skipped: the shift on ${slot} ends before it starts`); continue; }
        if (normalizeLocalTimestamp(p.start_time) < now) { skip('past', `Skipped: ${slot} would start in the past`); continue; }
        if (ctx.lockedDates?.has(localDateOf(p.shift_date))) { skip('locked', `Skipped: the roster for ${slot} is locked`); continue; }

        if (p.employee_id) {
            if (ctx.inactiveEmployeeIds.has(p.employee_id)) {
                skip('inactive', `Skipped: ${name(p.employee_id)} is no longer active (${slot})`);
                continue;
            }
            if (findLeaveForShift(p, ctx.leaves)) {
                skip('leave', `Skipped: ${name(p.employee_id)} is on approved leave (${slot})`);
                continue;
            }
            const clash = findOverlappingShift(p, ctx.existing);
            if (clash) {
                skip('overlap', `Overlap detected! ${name(p.employee_id)} already working on ${describeShiftSlot(clash)}`);
                continue;
            }
            const inBatch = findOverlappingShift(p, accepted);
            if (inBatch) {
                skip('overlap', `Overlap detected! ${name(p.employee_id)} would be copied twice into ${describeShiftSlot(inBatch)}`);
                continue;
            }
        } else {
            const same = (o: ShiftLike) =>
                !o.employee_id &&
                normalizeLocalTimestamp(o.start_time) === normalizeLocalTimestamp(p.start_time) &&
                normalizeLocalTimestamp(o.end_time) === normalizeLocalTimestamp(p.end_time);
            if (ctx.existing.some(same) || accepted.some(same)) {
                skip('duplicate', `Skipped: an unassigned ${slot} shift already exists`);
                continue;
            }
        }
        accepted.push(p);
    }
    return { accepted, skipped };
}

/**
 * Roster status follows its shifts: published while it holds a published
 * shift, draft otherwise. A locked roster stays locked. `published_at` is
 * cleared only when the roster is empty.
 */
export function deriveRosterState(
    current: { status?: string | null },
    counts: { total: number; published: number }
): { status: string; clearPublishedAt: boolean } {
    if (current.status === 'locked') return { status: 'locked', clearPublishedAt: false };
    return {
        status: counts.published > 0 ? 'published' : 'draft',
        clearPublishedAt: counts.total === 0,
    };
}
