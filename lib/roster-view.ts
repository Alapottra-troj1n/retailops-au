/**
 * Roster view maths — which days a roster page shows, where a copy lands,
 * how long a shift is — as pure functions over "YYYY-MM-DD" date keys.
 *
 * The owner and manager roster pages used to build these from `new Date()`
 * and the browser's local getters, mixed with UTC getters in places
 * (ROSTER_AUDIT.md §6, 7.10). Everything here is calendar arithmetic on date
 * strings: "today" is passed in (businessToday(tz) from lib/business-time),
 * so the answer is the business's calendar, not the viewer's, and the same
 * input always gives the same output.
 */
import { addDaysToDate, localDateOf, normalizeLocalTimestamp, minutesBetweenLocal, hasShiftEnded } from './business-time';

export type RosterPeriod = 'weekly' | 'fortnightly' | 'monthly';

/**
 * A fixed Monday that fortnights count from when no fortnightly roster says
 * otherwise, so "this fortnight" is the same two weeks all fortnight long
 * instead of sliding a week every Monday (ROSTER_AUDIT.md 9.9).
 */
export const FORTNIGHT_EPOCH = '2024-01-01';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(date: string): [number, number, number] {
    const [y, m, d] = localDateOf(date).split('-').map(Number);
    return [y, m, d];
}

function key(y: number, m: number, d: number): string {
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** A local Date for a calendar day — for display (format, getDate) only. */
export function toLocalDate(date: string): Date {
    const [y, m, d] = parts(date);
    return new Date(y, m - 1, d);
}

/** The date key of a local Date built by toLocalDate or a calendar widget. */
export function dateKeyOfLocalDate(d: Date): string {
    return key(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/** Whole days from `from` to `to` (negative if `to` is earlier). */
export function daysBetweenDates(from: string, to: string): number {
    return Math.round(
        (Date.parse(`${localDateOf(to)}T00:00:00Z`) - Date.parse(`${localDateOf(from)}T00:00:00Z`)) / 86_400_000
    );
}

/** 0 = Sunday … 6 = Saturday. */
export function dayOfWeek(date: string): number {
    return new Date(`${localDateOf(date)}T00:00:00Z`).getUTCDay();
}

/** The Monday on or before `date`. */
export function mondayOf(date: string): string {
    const dow = dayOfWeek(date);
    return addDaysToDate(localDateOf(date), dow === 0 ? -6 : 1 - dow);
}

/** The Monday–Sunday week holding `date` — the unit a new shift's roster covers (9.3). */
export function weekBounds(date: string): { start: string; end: string } {
    const start = mondayOf(date);
    return { start, end: addDaysToDate(start, 6) };
}

export function daysInMonth(year: number, month: number): number {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** First day of the month `n` months after the month holding `date`. */
export function monthStartOffset(date: string, n: number): string {
    const [y, m] = parts(date);
    const idx = y * 12 + (m - 1) + n;
    return key(Math.floor(idx / 12), (idx % 12 + 12) % 12 + 1, 1);
}

export function monthEndOf(date: string): string {
    const [y, m] = parts(date);
    return key(y, m, daysInMonth(y, m));
}

/**
 * Where fortnights start. A fortnightly roster in the business sets the
 * rhythm (its start date, if a Monday); otherwise FORTNIGHT_EPOCH.
 */
export function fortnightAnchor(rosters: Array<{ start_date?: string | null; end_date?: string | null }> = []): string {
    for (const r of rosters) {
        if (!r?.start_date || !r?.end_date) continue;
        const start = localDateOf(r.start_date);
        if (daysBetweenDates(start, localDateOf(r.end_date)) === 13 && dayOfWeek(start) === 1) return start;
    }
    return FORTNIGHT_EPOCH;
}

/** First day of the period `offset` periods from the one holding `today`. */
export function periodStartFor(today: string, period: RosterPeriod, offset: number, anchor: string = FORTNIGHT_EPOCH): string {
    if (period === 'monthly') return monthStartOffset(today, offset);
    const monday = mondayOf(today);
    if (period === 'weekly') return addDaysToDate(monday, offset * 7);
    const base = mondayOf(anchor);
    const k = Math.floor(daysBetweenDates(base, monday) / 14);
    return addDaysToDate(base, (k + offset) * 14);
}

/** Every day the roster shows for `offset` (0 = the period holding today). */
export function rosterDateKeys(today: string, period: RosterPeriod, offset: number, anchor: string = FORTNIGHT_EPOCH): string[] {
    const start = periodStartFor(today, period, offset, anchor);
    const [y, m] = parts(start);
    const length = period === 'weekly' ? 7 : period === 'fortnightly' ? 14 : daysInMonth(y, m);
    return Array.from({ length }, (_, i) => addDaysToDate(start, i));
}

/** The offset whose period holds `date` — the inverse of rosterDateKeys. */
export function offsetForDate(today: string, period: RosterPeriod, date: string, anchor: string = FORTNIGHT_EPOCH): number {
    if (period === 'monthly') {
        const [ty, tm] = parts(today);
        const [dy, dm] = parts(date);
        return (dy - ty) * 12 + (dm - tm);
    }
    const days = period === 'weekly' ? 7 : 14;
    const current = periodStartFor(today, period, 0, anchor);
    return Math.floor(daysBetweenDates(current, date) / days);
}

/** "Sep 7" */
export function formatShortDate(date: string): string {
    const [, m, d] = parts(date);
    return `${MONTHS[m - 1]} ${d}`;
}

export interface PeriodOption { label: string; start: string; end: string; offset: number }

/** The period picker's list: a few periods back, more forward. */
export function periodOptions(today: string, period: RosterPeriod, anchor: string = FORTNIGHT_EPOCH, count = 12): PeriodOption[] {
    const noun = period === 'weekly' ? 'week' : period === 'fortnightly' ? 'fortnight' : 'month';
    const out: PeriodOption[] = [];
    const back = Math.floor(count / 3);
    for (let i = -back; i <= count - back; i++) {
        const dates = rosterDateKeys(today, period, i, anchor);
        const start = dates[0];
        const end = dates[dates.length - 1];
        const prefix = i === 0 ? `This ${noun}, ` : i === 1 ? `Next ${noun}, ` : i === -1 ? `Last ${noun}, ` : '';
        out.push({ label: `${prefix}${formatShortDate(start)} - ${formatShortDate(end)}`, start, end, offset: i });
    }
    return out;
}

/**
 * Body for POST /api/rosters/copy-shifts that copies the period on screen to
 * the next one, or the previous one onto the period on screen.
 *
 * The API shifts every copied shift by (target_start - source_from) days. For
 * months that means a 31-day month copied into a 30-day month would push its
 * last day into the month after (7.10), so the source is trimmed to the
 * target month's length.
 */
export function copyPeriodPayload(
    period: RosterPeriod,
    rangeStart: string,
    rangeEnd: string,
    direction: 'next' | 'prev'
): { source_from: string; source_to: string; target_start: string } {
    if (period !== 'monthly') {
        const days = period === 'weekly' ? 7 : 14;
        return direction === 'next'
            ? { source_from: rangeStart, source_to: rangeEnd, target_start: addDaysToDate(rangeStart, days) }
            : { source_from: addDaysToDate(rangeStart, -days), source_to: addDaysToDate(rangeEnd, -days), target_start: rangeStart };
    }
    const source_from = direction === 'next' ? monthStartOffset(rangeStart, 0) : monthStartOffset(rangeStart, -1);
    const target_start = direction === 'next' ? monthStartOffset(rangeStart, 1) : monthStartOffset(rangeStart, 0);
    const [ty, tm] = parts(target_start);
    const [sy, sm] = parts(source_from);
    const span = Math.min(daysInMonth(ty, tm), daysInMonth(sy, sm));
    return { source_from, source_to: addDaysToDate(source_from, span - 1), target_start };
}

export interface CopyOutcome { copiedCount: number; issueCount: number; issueDetails: string[]; newShiftIds: string[] }

/**
 * One shape for every copy endpoint's reply, old and new: overlaps and (newer
 * API) shifts skipped for approved leave or an inactive employee are all
 * "not copied, and here is why".
 */
export function normalizeCopyResult(res: unknown): CopyOutcome {
    const r = (res ?? {}) as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const texts = (v: unknown): string[] =>
        Array.isArray(v)
            ? v.map((d) => (typeof d === 'string' ? d : String((d as { message?: unknown; reason?: unknown })?.message ?? (d as { reason?: unknown })?.reason ?? ''))).filter(Boolean)
            : [];
    const newShiftIds = Array.isArray(r.newShiftIds) ? (r.newShiftIds as unknown[]).map(String) : [];
    const issueDetails = [...texts(r.overlapDetails), ...texts(r.skippedDetails)];
    // Newer API: `skipped: [{ source_shift_id, code, reason }]`, normally also
    // mirrored into overlapDetails. Only add what the mirror is missing.
    const skipped = texts(r.skipped);
    if (skipped.length > issueDetails.length) issueDetails.push(...skipped.slice(issueDetails.length));
    const counted = num(r.overlapCount) + num(r.skippedCount);
    return {
        copiedCount: typeof r.copiedCount === 'number' ? r.copiedCount : newShiftIds.length,
        issueCount: Math.max(counted, issueDetails.length),
        issueDetails,
        newShiftIds,
    };
}

export interface RefusedShift { shift_id: string; reason: string }

/**
 * Shifts a publish (publish-many, or PUT with notify) refused — e.g. the
 * person is on approved leave or inactive. Absent on older API replies.
 */
export function refusedShifts(res: unknown): RefusedShift[] {
    const list = (res as { refused?: unknown } | null | undefined)?.refused;
    if (!Array.isArray(list)) return [];
    return list.map((r) => {
        const row = (r ?? {}) as { shift_id?: unknown; reason?: unknown; message?: unknown };
        return { shift_id: String(row.shift_id ?? ''), reason: String(row.reason ?? row.message ?? 'Not published') };
    });
}

/** "Jo Smith (Mon 6 Oct): on approved leave; …and 2 more" for a toast. */
export function describeRefused(refused: RefusedShift[], labelFor: (shiftId: string) => string, max = 3): string {
    const parts = refused.slice(0, max).map((r) => `${labelFor(r.shift_id)}: ${r.reason}`);
    const more = refused.length - parts.length;
    return parts.join('; ') + (more > 0 ? `; and ${more} more` : '');
}

/** "HH:mm" of a stored shift timestamp (or an "HH:mm[:ss]" time). */
export function timeOfDay(value: string | null | undefined): string {
    if (!value) return '';
    const s = String(value);
    return s.includes('T') || s.includes(' ') ? normalizeLocalTimestamp(s).slice(11, 16) : s.slice(0, 5);
}

/** An end time at or before the start means the shift finishes the next day. */
export function isOvernightTimes(startHHmm: string, endHHmm: string): boolean {
    return !!startHHmm && !!endHHmm && endHHmm.slice(0, 5) <= startHHmm.slice(0, 5);
}

/** Does a stored shift end on a later calendar day than it starts? */
export function isOvernightShift(shift: { start_time?: string | null; end_time?: string | null }): boolean {
    if (!shift.start_time || !shift.end_time) return false;
    return localDateOf(shift.end_time) > localDateOf(shift.start_time);
}

function minutesOf(hhmm: string): number {
    const [h, m] = hhmm.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
}

/**
 * Rostered hours of a shift from its stored timestamps, overnight included.
 * Falls back to wrapping the clock times if the dates are missing or inverted.
 */
export function shiftHours(start: string | null | undefined, end: string | null | undefined): number {
    if (!start || !end) return 0;
    const full = String(start).length > 8 && String(end).length > 8;
    if (full) {
        const mins = minutesBetweenLocal(start, end);
        if (mins > 0) return mins / 60;
    }
    const a = minutesOf(timeOfDay(start));
    let b = minutesOf(timeOfDay(end));
    if (b <= a) b += 24 * 60;
    return (b - a) / 60;
}

/**
 * Starting times for a new shift. Today: the next full hour on the business
 * clock (23:00 at the latest), eight hours long — running past midnight when
 * it has to, never 23:00–23:00. Any other day: 09:00–17:00.
 */
export function defaultNewShiftTimes(date: string, nowLocal: string): { start: string; end: string } {
    if (localDateOf(date) !== localDateOf(nowLocal)) return { start: '09:00', end: '17:00' };
    const hour = Math.min(Number(normalizeLocalTimestamp(nowLocal).slice(11, 13)) + 1, 23);
    const endHour = (hour + 8) % 24;
    return { start: `${String(hour).padStart(2, '0')}:00`, end: `${String(endHour).padStart(2, '0')}:00` };
}

/**
 * Does a shift (clock times, overnight allowed) fall outside the hours the
 * employee said they are available that day? No hours given = available all day.
 */
export function isOutsideAvailableHours(
    startHHmm: string,
    endHHmm: string,
    availableFrom: string | null | undefined,
    availableTo: string | null | undefined
): boolean {
    if (!availableFrom || !availableTo) return false;
    const s = minutesOf(startHHmm);
    let e = minutesOf(endHHmm);
    if (e <= s) e += 24 * 60;
    const from = minutesOf(availableFrom.slice(0, 5));
    let to = minutesOf(availableTo.slice(0, 5));
    if (to <= from) to += 24 * 60;
    return s < from || e > to;
}

/**
 * Can a shift be dragged/edited? Drafts always; published ones until they
 * have ended by the business clock (same rule the API applies).
 */
export function canMoveShift(
    shift: { shift_status?: string | null; end_time?: string | null } | null | undefined,
    nowLocal: string
): boolean {
    if (!shift) return false;
    if (!shift.shift_status || shift.shift_status === 'draft') return true;
    return !hasShiftEnded(shift, nowLocal);
}

interface RosterRow { roster_id: string; start_date: string; end_date: string; status?: string | null }

/** Rosters with at least one day inside [from, to]. */
export function rostersOverlapping<T extends RosterRow>(rosters: T[], from: string, to: string): T[] {
    return rosters.filter((r) => localDateOf(r.start_date) <= to && localDateOf(r.end_date) >= from);
}

/** The roster the view is about — only when exactly one roster touches it (9.2). */
export function singleRosterForRange<T extends RosterRow>(rosters: T[], from: string, to: string): T | null {
    const hits = rostersOverlapping(rosters, from, to);
    return hits.length === 1 ? hits[0] : null;
}

/* ── Employee labels ──────────────────────────────────────
   One place for what a role reads as, shared by the grid rows, the filter and
   the employee picker (9.10). Custom roles are keyed by their title
   ("custom:head chef") so each is its own filter option. */
export const normRole = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const titleCase = (v: string) => v.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

/** What a filter option, or the filter button, reads. */
export function roleOptionLabel(roleKey: string): string {
    if (roleKey === 'all') return 'All Roles';
    if (roleKey === 'rostered') return 'Rostered Only';
    if (roleKey === 'manager') return 'Managers';
    if (roleKey === 'employee') return 'Staff';
    if (roleKey === 'supervisor') return 'Supervisors';
    if (roleKey === 'owner') return 'Owners';
    if (roleKey.startsWith('custom:')) {
        const title = roleKey.slice(7);
        if (!title) return 'Custom role';
        // A custom role titled "Staff" or "Manager" would be indistinguishable
        // from the built-in option next to it; say which one this is.
        const clashes = ['staff', 'manager', 'managers', 'supervisor', 'supervisors', 'employee'].includes(title);
        return clashes ? `${titleCase(title)} (custom role)` : titleCase(title);
    }
    return titleCase(roleKey);
}

/** What an employee row (and the picker) reads under the name. */
export function employeeRoleLabel(emp: { role?: string | null; role_title?: string | null }): string {
    if (emp.role === 'owner') return 'Owner';
    if (emp.role === 'manager') return 'Manager';
    if (emp.role === 'supervisor') return 'Supervisor';
    if (emp.role === 'custom') return (emp.role_title ?? '').trim() || 'Custom role';
    return 'Staff';
}

/** "First Last", never "undefined undefined". */
export function employeeName(emp: { first_name?: string | null; last_name?: string | null } | null | undefined): string {
    return `${emp?.first_name ?? ''} ${emp?.last_name ?? ''}`.replace(/\s+/g, ' ').trim() || 'Unnamed';
}

export function employeeInitials(emp: { first_name?: string | null; last_name?: string | null } | null | undefined): string {
    return `${emp?.first_name?.trim()?.[0] ?? ''}${emp?.last_name?.trim()?.[0] ?? ''}`.toUpperCase() || '?';
}
