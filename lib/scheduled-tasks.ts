/* ============================================
   Timed tasks and monthly deadline tasks (Task_Scheduling_Plan.md, phase 1)

   TWO NEW KINDS OF TEMPLATE TASK, BOTH DONE ONCE PER SHOP
     timed    A template task with due times, e.g. a fridge check at the
              start of the day and at 12:00. Each due time on each day is one
              ShopTask; every shift working at that time carries a copy that
              points at it, and ticking any copy ticks them all.
     monthly  A task on a Monthly template that has a window (from day X to
              day Y, due at a time). One ShopTask per month, shown on every
              shift in the window and carried over, overdue, until done.

   TIMES ARE BUSINESS WALL-CLOCK
     Like Shift.start_time, every time here is a local "YYYY-MM-DDTHH:mm:ss"
     in the business's timezone (lib/business-time.ts), compared as strings.
     A 12:00 check is due at 12:00 on the shop's clock whatever the date's
     UTC offset, so daylight saving needs no special case.

   AGREED RULES (2026-12-17)
     - a timed task can be ticked from 30 minutes before its due time;
     - it is overdue 15 minutes after its due time;
     - a REQUIRED timed task that is overdue blocks clock-out for everyone on
       shift until someone ticks it, or marks it not done with a reason;
       before it is overdue it never blocks;
     - ticking late is always allowed; more than 1 hour late needs a reason;
     - a monthly task never blocks clock-out.

   Everything in this file is pure and client-safe.
   ============================================ */

import { normalizeLocalTimestamp } from './business-time';

export const EARLY_OPEN_MINUTES = 30;
export const OVERDUE_GRACE_MINUTES = 15;
export const LATE_REASON_AFTER_MINUTES = 60;

export const REMIND_EVERY_DEFAULT_MINUTES = 15;
export const REMIND_EVERY_MIN_MINUTES = 5;
export const REMIND_EVERY_MAX_MINUTES = 240;

/** At most this many due times on one task (a fridge every hour of a long day fits). */
export const MAX_DUE_TIMES = 12;

export type DueTime = { type: 'shift_start' } | { type: 'clock'; time: string };
export type ShopTaskKind = 'timed' | 'monthly';

/** One due time of one task on one day (timed), or one month (monthly). */
export interface TaskOccurrence {
    kind: ShopTaskKind;
    /** 'start', 'HH:MM', or 'month'. With the template item it names the task on a shift. */
    occurrence_key: string;
    /** 'YYYY-MM-DD' for timed, 'YYYY-MM' for monthly. */
    period_key: string;
    opens_local: string;
    due_local: string;
    overdue_local: string;
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

// ── Local time arithmetic ──────────────────────────────────────────────────

/** A local "YYYY-MM-DDTHH:mm:ss" moved by `minutes` (wall clock; crosses midnight and month ends). */
export function addMinutesLocal(local: string, minutes: number): string {
    const ms = Date.parse(`${normalizeLocalTimestamp(local)}Z`) + minutes * 60_000;
    return new Date(ms).toISOString().slice(0, 19);
}

/** Whole minutes from `a` to `b` (both local); negative when b is earlier. */
export function minutesFromTo(a: string, b: string): number {
    return Math.round((Date.parse(`${normalizeLocalTimestamp(b)}Z`) - Date.parse(`${normalizeLocalTimestamp(a)}Z`)) / 60_000);
}

function daysInMonth(year: number, month1: number): number {
    return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

// ── Due times on a template task ───────────────────────────────────────────

export function occurrenceKey(d: DueTime): string {
    return d.type === 'shift_start' ? 'start' : d.time;
}

/** "Start of the day" / "12:00 pm", for labels and task names. */
export function describeDueTime(d: DueTime | string): string {
    const key = typeof d === 'string' ? d : occurrenceKey(d);
    if (key === 'start') return 'Start of day';
    if (key === 'month') return 'This month';
    const [h, m] = key.split(':').map(Number);
    const suffix = h >= 12 ? 'pm' : 'am';
    return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${suffix}`;
}

/**
 * Stored due times as a clean list: unknown entries dropped, duplicates
 * removed, start of day first and then by clock time. Never throws; a bad
 * stored value reads as "no due times", i.e. a task as it worked before.
 */
export function parseDueTimes(raw: unknown): DueTime[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: DueTime[] = [];
    for (const entry of raw) {
        let d: DueTime | null = null;
        if (entry && typeof entry === 'object') {
            const e = entry as { type?: unknown; time?: unknown };
            if (e.type === 'shift_start') d = { type: 'shift_start' };
            else if (e.type === 'clock' && typeof e.time === 'string' && HHMM.test(e.time.slice(0, 5))) {
                d = { type: 'clock', time: e.time.slice(0, 5) };
            }
        }
        if (!d) continue;
        const key = occurrenceKey(d);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(d);
    }
    return out
        .sort((a, b) => (a.type === 'shift_start' ? -1 : b.type === 'shift_start' ? 1 : a.time.localeCompare(b.time)))
        .slice(0, MAX_DUE_TIMES);
}

/** Validate an editor's due times. `null` (or an empty list) clears them. */
export function validateDueTimes(raw: unknown): { value: DueTime[] | null } | { error: string } {
    if (raw === null || raw === undefined) return { value: null };
    if (!Array.isArray(raw)) return { error: 'Due times must be a list.' };
    if (raw.length > MAX_DUE_TIMES) return { error: `Add at most ${MAX_DUE_TIMES} due times to one task.` };
    for (const entry of raw) {
        const e = entry as { type?: unknown; time?: unknown } | null;
        const ok = !!e && (e.type === 'shift_start' || (e.type === 'clock' && typeof e.time === 'string' && HHMM.test(e.time.slice(0, 5))));
        if (!ok) return { error: 'Each due time is "Start of day" or a time like 12:00.' };
    }
    const value = parseDueTimes(raw);
    return { value: value.length ? value : null };
}

export function validateRemindEvery(raw: unknown): { value: number } | { error: string } {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < REMIND_EVERY_MIN_MINUTES || n > REMIND_EVERY_MAX_MINUTES) {
        return { error: `Remind every ${REMIND_EVERY_MIN_MINUTES} to ${REMIND_EVERY_MAX_MINUTES} minutes.` };
    }
    return { value: n };
}

// ── Which timed occurrences a shift carries ────────────────────────────────

export interface ShiftSpan {
    shift_id: string;
    shift_date: string;
    start_time: string | null;
    end_time: string | null;
}

function span(s: ShiftSpan): { start: string; end: string } | null {
    if (!s.start_time || !s.end_time) return null;
    const start = normalizeLocalTimestamp(s.start_time);
    const end = normalizeLocalTimestamp(s.end_time);
    return start < end ? { start, end } : null;
}

const covers = (s: { start: string; end: string }, at: string) => s.start <= at && at < s.end;

/** The day's opening: the earliest start among the shifts that carry the task that day. */
export function openingTime(dayShifts: ShiftSpan[]): string | null {
    const starts = dayShifts.map(span).filter(Boolean).map((s) => s!.start).sort();
    return starts[0] ?? null;
}

function timedOccurrence(key: string, dueLocal: string): TaskOccurrence {
    return {
        kind: 'timed',
        occurrence_key: key,
        period_key: dueLocal.slice(0, 10),
        opens_local: addMinutesLocal(dueLocal, -EARLY_OPEN_MINUTES),
        due_local: dueLocal,
        overdue_local: addMinutesLocal(dueLocal, OVERDUE_GRACE_MINUTES),
    };
}

/**
 * The timed occurrences a shift carries: every due time that falls while it
 * is working (start ≤ due < end).
 *
 *   clock 12:00   due at 12:00 on the shift's date, or on the next date for an
 *                 overnight shift that is working at that hour;
 *   start of day  due at the day's opening — the earliest start among
 *                 `dayShifts`, the shifts on the same date that carry this
 *                 task (include `shift` itself). Only the shifts working at
 *                 opening carry it, so it is done once, by whoever opens.
 *
 * A shift with no times, or an end not after its start, carries none.
 */
export function timedOccurrencesForShift(dueTimes: DueTime[], shift: ShiftSpan, dayShifts: ShiftSpan[]): TaskOccurrence[] {
    const own = span(shift);
    if (!own || dueTimes.length === 0) return [];
    const out: TaskOccurrence[] = [];
    const dates = Array.from(new Set([own.start.slice(0, 10), own.end.slice(0, 10)]));
    for (const d of dueTimes) {
        if (d.type === 'clock') {
            for (const date of dates) {
                const due = `${date}T${d.time}:00`;
                if (covers(own, due)) out.push(timedOccurrence(d.time, due));
            }
        } else {
            const sameDay = dayShifts.filter((s) => s.shift_date.slice(0, 10) === shift.shift_date.slice(0, 10));
            const opening = openingTime(sameDay.some((s) => s.shift_id === shift.shift_id) ? sameDay : [...sameDay, shift]);
            if (opening && covers(own, opening)) out.push(timedOccurrence('start', opening));
        }
    }
    return out;
}

// ── Monthly deadline window ────────────────────────────────────────────────

export interface MonthlyWindow {
    start_day: number;
    due_day: number;
    due_time: string;
}

/** A template's window, or null when it has none (an old-style Monthly template). */
export function parseMonthlyWindow(t: { window_start_day?: unknown; window_due_day?: unknown; window_due_time?: unknown } | null | undefined): MonthlyWindow | null {
    if (!t) return null;
    const start = Number(t.window_start_day);
    const due = Number(t.window_due_day);
    const time = typeof t.window_due_time === 'string' ? t.window_due_time.slice(0, 5) : '';
    if (!Number.isInteger(start) || !Number.isInteger(due) || start < 1 || due > 31 || start > due || !HHMM.test(time)) return null;
    return { start_day: start, due_day: due, due_time: time };
}

export function validateMonthlyWindow(raw: { window_start_day?: unknown; window_due_day?: unknown; window_due_time?: unknown }): { value: MonthlyWindow | null } | { error: string } {
    const empty = (v: unknown) => v === null || v === undefined || v === '';
    if (empty(raw.window_start_day) && empty(raw.window_due_day) && empty(raw.window_due_time)) return { value: null };
    const w = parseMonthlyWindow(raw);
    if (!w) return { error: 'Set the window as a start day and a due day from 1 to 31 (start on or before due), and a due time like 17:00.' };
    return { value: w };
}

/**
 * The month's occurrence for a date: opens at the start of the start day,
 * due (and overdue) at the due time on the due day. A day past the month's
 * end means its last day (31 → 30 Nov, 28/29 Feb).
 */
export function monthlyOccurrence(window: MonthlyWindow, date: string): TaskOccurrence {
    const [y, m] = date.slice(0, 7).split('-').map(Number);
    const last = daysInMonth(y, m);
    const ym = date.slice(0, 7);
    const day = (n: number) => `${ym}-${String(Math.min(n, last)).padStart(2, '0')}`;
    const due = `${day(window.due_day)}T${window.due_time}:00`;
    return {
        kind: 'monthly',
        occurrence_key: 'month',
        period_key: ym,
        opens_local: `${day(window.start_day)}T00:00:00`,
        due_local: due,
        overdue_local: due,
    };
}

/**
 * This month's occurrence if the shift falls in the window (its date between
 * the start day and the due day). After the due day it is not offered as a new
 * task: an unfinished one reaches later shifts by carry-over instead.
 */
export function monthlyOccurrenceForShift(window: MonthlyWindow, shift: ShiftSpan): TaskOccurrence | null {
    const date = shift.shift_date.slice(0, 10);
    const occ = monthlyOccurrence(window, date);
    return occ.opens_local.slice(0, 10) <= date && date <= occ.due_local.slice(0, 10) ? occ : null;
}

/**
 * Does an unfinished monthly task carry over onto this shift? Yes for any
 * shift that ends after the deadline while the task is still pending.
 */
export function carriesOverOnto(task: { status: string; overdue_local: string }, shift: ShiftSpan): boolean {
    const s = span(shift);
    return task.status === 'pending' && !!s && s.end > normalizeLocalTimestamp(task.overdue_local);
}

// ── State, ticking, lateness, clock-out ────────────────────────────────────

export interface ShopTaskTimes {
    kind: ShopTaskKind;
    status: string;
    reason?: string | null;
    opens_local: string;
    due_local: string;
    overdue_local: string;
}

export type ShopTaskState = 'upcoming' | 'open' | 'overdue' | 'done' | 'answered';

const answeredNotDone = (t: { status: string; reason?: string | null }) => t.status === 'not_done' && !!t.reason?.trim();

/** Where a task stands at local time `now`. 'answered' = not done with a reason, or N/A. */
export function shopTaskState(t: ShopTaskTimes, now: string): ShopTaskState {
    if (t.status === 'done') return 'done';
    if (t.status === 'not_applicable' || answeredNotDone(t)) return 'answered';
    const n = normalizeLocalTimestamp(now);
    if (n < normalizeLocalTimestamp(t.opens_local)) return 'upcoming';
    if (n >= normalizeLocalTimestamp(t.overdue_local)) return 'overdue';
    return 'open';
}

/** May it be ticked (or answered) now? Only before it opens is the answer no. */
export function canTickNow(t: Pick<ShopTaskTimes, 'opens_local'>, now: string): boolean {
    return normalizeLocalTimestamp(now) >= normalizeLocalTimestamp(t.opens_local);
}

/** Minutes after the due time it was done (0 when on time or early). */
export function minutesLate(dueLocal: string, doneLocal: string): number {
    return Math.max(0, minutesFromTo(dueLocal, doneLocal));
}

/** A timed task ticked more than an hour after its due time needs a reason. Monthly tasks never do. */
export function needsLateReason(t: Pick<ShopTaskTimes, 'kind' | 'due_local'>, doneLocal: string): boolean {
    return t.kind === 'timed' && minutesLate(t.due_local, doneLocal) > LATE_REASON_AFTER_MINUTES;
}

/**
 * Does this shared task stop the people on shift clocking out at `now`?
 * Monthly never. Timed only when Required, overdue, and still unanswered.
 */
export function blocksClockOut(t: ShopTaskTimes & { is_required: boolean }, now: string): boolean {
    if (t.kind !== 'timed' || !t.is_required) return false;
    return shopTaskState(t, now) === 'overdue';
}

/** "on time" / "9 min late" / "3 h 5 min late". */
export function describeLateness(dueLocal: string, doneLocal: string): string {
    const late = minutesLate(dueLocal, doneLocal);
    if (late === 0) return 'on time';
    const h = Math.floor(late / 60);
    const m = late % 60;
    return `${h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`} late`;
}


/** A shift copy's occurrence key: '2026-12-17 12:00', '2026-12-17 start', '2026-12 month'. */
export function shiftCopyKey(o: Pick<TaskOccurrence, 'period_key' | 'occurrence_key'>): string {
    return `${o.period_key} ${o.occurrence_key}`;
}

// ── Coverage: is anyone rostered when a check is due? ──────────────────────

export interface CoverageGap {
    date: string;
    time: string;
}

/**
 * Days and clock times when a check is due but nobody is rostered then.
 * A day with no shifts at all is the shop being closed, not a gap; the start
 * of the day is covered by whoever opens. Overnight shifts from the day
 * before count for early-morning checks.
 */
export function coverageGaps(dueTimes: DueTime[], dates: string[], shifts: ShiftSpan[]): CoverageGap[] {
    const clocks = dueTimes.filter((d): d is { type: 'clock'; time: string } => d.type === 'clock');
    const spans = shifts.map((s) => ({ s, sp: span(s) })).filter((x) => x.sp) as { s: ShiftSpan; sp: { start: string; end: string } }[];
    const gaps: CoverageGap[] = [];
    for (const date of dates) {
        if (!spans.some((x) => x.s.shift_date.slice(0, 10) === date)) continue;
        for (const c of clocks) {
            const at = `${date}T${c.time}:00`;
            if (!spans.some((x) => covers(x.sp, at))) gaps.push({ date, time: c.time });
        }
    }
    return gaps;
}
