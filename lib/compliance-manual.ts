/**
 * Manually entered compliance logs — the rules, in one place.
 *
 * A manual log is added from the compliance History tab by someone allowed to
 * vouch for it: a paper sheet typed up later, a reading taken while the app was
 * down, a log someone forgot to submit. It goes through the same engine as a
 * form submission (same validation, same out-of-range handling, same sign-off
 * rules) and is marked as manual, with who entered it, when, and why
 * (migration 047).
 *
 * Staff may add one too, from their own Compliance page, on narrower terms:
 * their own reading only, dated today, and correctable only on the day they
 * entered it and only until a manager has reviewed it. See manualComplianceScope.
 *
 * No runtime dependencies beyond the permission registry and the timezone
 * helpers, so the API route, the History tab and the tests all ask exactly the
 * same question.
 */

import { hasAccess, type PermissionMap } from '@/lib/permissions/modules';
import { getDateInTimezone } from '@/lib/timezone-utils';

/** How far ahead of the server clock a recorded time may be: phone clocks drift. */
export const MANUAL_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/** How far back a manual log may be dated. Beyond this it is not a correction, it is a rewrite. */
export const MANUAL_MAX_AGE_DAYS = 90;

export const MANUAL_REASON_MAX = 500;

/**
 * May this person add compliance logs by hand?
 *
 *   owner, manager          yes, as they can everything else in the module
 *   anyone with a matrix    only at "Full access" on Compliance
 *   supervisor, employee    no, unless an add-on role grants Full access
 *
 * "Full access" is the 'write' LEVEL, and the only need that level alone clears
 * is 'delete', so that is the need asked for here. 'Add & edit' clears a plain
 * 'write' need, and asking for that would hand manual entry to a role the owner
 * deliberately stopped short of full access.
 *
 * `permissions` is the merged matrix: a custom role's own, or a base role's
 * add-ons (migration 038), so a supervisor holding a Full-access add-on passes.
 */
export function canAddManualComplianceLog(
    role: string | null | undefined,
    permissions: PermissionMap | null | undefined
): boolean {
    if (role === 'owner' || role === 'manager') return true;
    return hasAccess(permissions ?? undefined, 'compliance', 'delete');
}

/**
 * What this person may do with manual logs.
 *
 *   'any'  record a reading for anyone, dated up to MANUAL_MAX_AGE_DAYS back,
 *          and correct any manual log not yet reviewed
 *          (canAddManualComplianceLog: owner, manager, Compliance Full access)
 *   'own'  record their OWN reading, dated today, and correct it on the day
 *          they entered it until a manager reviews it (plain staff)
 *   null   no manual entry at all
 *
 * Supervisors stay at null unless an add-on grants Full access: they have no
 * staff Compliance page, and widening them was not asked for.
 */
export type ManualLogScope = 'any' | 'own';

export function manualComplianceScope(
    role: string | null | undefined,
    permissions: PermissionMap | null | undefined
): ManualLogScope | null {
    if (canAddManualComplianceLog(role, permissions)) return 'any';
    if (role === 'employee') return 'own';
    return null;
}

export interface ManualEntryInput {
    recorded_at?: unknown;
    reason?: unknown;
}

export interface ManualEntryOptions {
    /**
     * Set for the 'own' scope: the reading must fall on today's date in this
     * IANA timezone (the business's), not merely within the last 24 hours.
     */
    todayOnlyIn?: string | null;
}

export type ManualEntryCheck =
    | { ok: true; recordedAt: string; reason: string }
    | { ok: false; error: string };

/**
 * Check the two things a manual log adds on top of a normal one: when the
 * reading was taken, and why it is being entered by hand.
 */
export function checkManualEntry(
    input: ManualEntryInput,
    now: Date = new Date(),
    options: ManualEntryOptions = {}
): ManualEntryCheck {
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason) {
        return { ok: false, error: 'Say why this log is being entered by hand.' };
    }
    if (reason.length > MANUAL_REASON_MAX) {
        return { ok: false, error: `Keep the reason under ${MANUAL_REASON_MAX} characters.` };
    }

    if (typeof input.recorded_at !== 'string' || !input.recorded_at.trim()) {
        return { ok: false, error: 'Enter when the reading was taken.' };
    }
    const recorded = new Date(input.recorded_at);
    if (Number.isNaN(recorded.getTime())) {
        return { ok: false, error: 'The date and time the reading was taken is not valid.' };
    }
    if (recorded.getTime() > now.getTime() + MANUAL_FUTURE_TOLERANCE_MS) {
        return { ok: false, error: 'The reading cannot be dated in the future.' };
    }
    if (now.getTime() - recorded.getTime() > MANUAL_MAX_AGE_DAYS * 24 * 60 * 60 * 1000) {
        return { ok: false, error: `Manual logs can be dated at most ${MANUAL_MAX_AGE_DAYS} days back.` };
    }
    if (options.todayOnlyIn && !isSameBusinessDay(recorded, now, options.todayOnlyIn)) {
        return { ok: false, error: 'You can only add a manual log for a reading taken today. Ask a manager to enter an older one.' };
    }

    return { ok: true, recordedAt: recorded.toISOString(), reason };
}

/** Do two instants fall on the same calendar date in `timezone`? */
export function isSameBusinessDay(a: Date | string, b: Date | string, timezone: string): boolean {
    const iso = (d: Date | string) => (typeof d === 'string' ? new Date(d) : d).toISOString();
    return getDateInTimezone(iso(a), timezone) === getDateInTimezone(iso(b), timezone);
}

/** The parts of a submission the edit rule reads. */
export interface ManualLogEditTarget {
    is_manual?: boolean | null;
    status?: string | null;
    user_id?: string | null;
    entered_by?: string | null;
    entered_at?: string | null;
    approvals?: unknown[] | null;
}

/**
 * Why `callerId` may NOT correct this manual log, or null when they may.
 *
 * Only a manual log can be corrected: a form submitted from a shift is tied to
 * that shift's task, and changing its readings afterwards could flip the task
 * between done and pending behind the clock-out gate. And only until a manager
 * has reviewed it — an approval signs off on what was written, so the record
 * must stay what was signed off.
 */
export function manualLogEditProblem(
    submission: ManualLogEditTarget,
    callerId: string,
    scope: ManualLogScope,
    timezone: string,
    now: Date = new Date()
): string | null {
    if (!submission.is_manual) {
        return 'Only a manually entered log can be edited.';
    }
    const reviewed = (submission.approvals?.length ?? 0) > 0 ||
        submission.status === 'approved' || submission.status === 'rejected';
    if (reviewed) {
        return 'A manager has already reviewed this log, so it can no longer be changed.';
    }
    if (scope === 'own') {
        if (submission.entered_by !== callerId || submission.user_id !== callerId) {
            return 'You can only edit manual logs you entered for yourself.';
        }
        if (!submission.entered_at || !isSameBusinessDay(submission.entered_at, now, timezone)) {
            return 'A manual log can only be edited on the day it was entered. Ask a manager to correct it.';
        }
    }
    return null;
}

/**
 * A Date as the value a datetime-local input wants ("2026-10-16T09:30"), in
 * the browser's local time. toISOString() would give UTC and shift the picker
 * by the UTC offset, which in Australia is most of a day.
 */
export function toDateTimeLocalValue(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
