/**
 * Visitor log — pure helpers.
 *
 * No I/O, no Supabase, no node:crypto. This module is imported by BOTH the API
 * route and the client form so the two produce identical validation wording;
 * anything that cannot run in a browser belongs in lib/visitor-engine.ts.
 */

import { VisitorType } from '@/types/database';

export const VISITOR_TYPES: readonly VisitorType[] = [
    'contractor',
    'delivery',
    'auditor',
    'rep',
    'guest',
    'other',
] as const;

export const VISITOR_TYPE_LABELS: Record<VisitorType, string> = {
    contractor: 'Contractor',
    delivery: 'Delivery',
    auditor: 'Auditor / Inspector',
    rep: 'Sales Rep',
    guest: 'Guest',
    other: 'Other',
};

/** Columns the list endpoint is willing to sort by. */
const SORTABLE_COLUMNS = [
    'arrived_at',
    'visit_date',
    'visitor_name',
    'visitor_company',
    'visitor_type',
    'created_at',
] as const;

export const DEFAULT_SORT_COLUMN = 'arrived_at';

export const MAX_LENGTHS = {
    visitor_name: 120,
    visitor_company: 120,
    visitor_phone: 30,
    visit_purpose: 500,
    notes: 1000,
} as const;

/** Arrival times outside this window are almost certainly a typo, not a visit. */
export const ARRIVAL_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;        // 5 minutes of clock skew
export const ARRIVAL_MAX_BACKDATE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

const PHONE_PATTERN = /^[0-9+()\s-]{6,30}$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Trim, collapse internal whitespace runs, and return null for anything empty.
 * Truncates at maxLen as a backstop — callers validate length first and surface
 * a proper error, so hitting the truncation here means something skipped that.
 */
export function normaliseText(raw: unknown, maxLen: number): string | null {
    if (typeof raw !== 'string') return null;
    const collapsed = raw.trim().replace(/\s+/g, ' ');
    if (collapsed === '') return null;
    return collapsed.slice(0, maxLen);
}

/**
 * Strip the characters PostgREST treats as STRUCTURE inside an `.or()` filter
 * string — `, ( ) . *` — plus the LIKE wildcards `%` and `_`.
 *
 * Without this, a search term like `a,visitor_name.neq.x` would close the
 * current condition and inject another one. app/api/employees/route.ts:77
 * interpolates raw user input into `.or()` and is vulnerable to exactly that;
 * do not copy that pattern here.
 */
export function sanitiseSearchTerm(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw
        .replace(/[,().*%_\\"']/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
}

/** True for a well-formed YYYY-MM-DD that is also a real calendar date. */
export function isValidDateString(raw: unknown): raw is string {
    if (typeof raw !== 'string' || !ISO_DATE_PATTERN.test(raw)) return false;
    const parsed = new Date(`${raw}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === raw;
}

/**
 * Interpret a search term as an arrival time, returning a PREFIX to match
 * against the stored business-local `arrived_time` (HH:mm), or null when the
 * term is not time-shaped.
 *
 *   "14:30" / "9:05"  → "14:30" / "09:05"   exact minute
 *   "14" / "9"        → "14"    / "09"      the whole hour
 *   "14:"             → "14:"               same, tolerating a trailing colon
 *
 * Bare 1-2 digit numbers are treated as hours because that is overwhelmingly
 * what someone typing "14" into a visitor register means. Anything longer, or
 * containing a letter, is left to the name/company search.
 */
export function parseTimeSearch(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const term = raw.trim();

    const withMinutes = term.match(/^(\d{1,2}):(\d{2})$/);
    if (withMinutes) {
        const h = Number(withMinutes[1]);
        const m = Number(withMinutes[2]);
        if (h > 23 || m > 59) return null;
        return `${String(h).padStart(2, '0')}:${withMinutes[2]}`;
    }

    const hourOnly = term.match(/^(\d{1,2}):?$/);
    if (hourOnly) {
        const h = Number(hourOnly[1]);
        if (h > 23) return null;
        return String(h).padStart(2, '0');
    }

    return null;
}

/** Whitelist lookup. Anything unrecognised falls back to arrived_at. */
export function resolveSortColumn(raw: unknown): string {
    if (typeof raw !== 'string') return DEFAULT_SORT_COLUMN;
    return (SORTABLE_COLUMNS as readonly string[]).includes(raw) ? raw : DEFAULT_SORT_COLUMN;
}

export interface VisitorInputLike {
    visitor_name?: unknown;
    visitor_company?: unknown;
    visitor_phone?: unknown;
    visitor_type?: unknown;
    visit_purpose?: unknown;
    notes?: unknown;
    arrived_at?: unknown;
}

/**
 * Validate a visitor record. Returns the FIRST error message, or null when the
 * input is acceptable.
 *
 * Deliberately manual — this codebase has no zod/DTO layer, and the same
 * function backs both the route and the form so the wording cannot drift.
 *
 * @param input   Raw, untrusted values.
 * @param options.now             Injected clock, so the arrival-window tests are deterministic.
 * @param options.requireIdentity When false (a PATCH), absent fields are skipped
 *                                rather than treated as missing.
 */
export function validateVisitorInput(
    input: VisitorInputLike,
    options: { now?: Date; requireIdentity?: boolean } = {}
): string | null {
    const now = options.now ?? new Date();
    const requireIdentity = options.requireIdentity ?? true;

    // ── name ──
    if (requireIdentity || input.visitor_name !== undefined) {
        if (typeof input.visitor_name !== 'string' || input.visitor_name.trim() === '') {
            return 'Visitor name is required.';
        }
        if (input.visitor_name.trim().length > MAX_LENGTHS.visitor_name) {
            return `Visitor name must be ${MAX_LENGTHS.visitor_name} characters or fewer.`;
        }
    }

    // ── type ──
    if (requireIdentity || input.visitor_type !== undefined) {
        if (!VISITOR_TYPES.includes(input.visitor_type as VisitorType)) {
            return 'Invalid visitor type.';
        }
    }

    // ── optional text ──
    if (input.visitor_company !== undefined && input.visitor_company !== null) {
        if (typeof input.visitor_company !== 'string') return 'Visitor company must be text.';
        if (input.visitor_company.trim().length > MAX_LENGTHS.visitor_company) {
            return `Visitor company must be ${MAX_LENGTHS.visitor_company} characters or fewer.`;
        }
    }

    if (input.visitor_phone !== undefined && input.visitor_phone !== null && input.visitor_phone !== '') {
        if (typeof input.visitor_phone !== 'string' || !PHONE_PATTERN.test(input.visitor_phone.trim())) {
            return 'Visitor phone is not a valid phone number.';
        }
    }

    if (input.visit_purpose !== undefined && input.visit_purpose !== null) {
        if (typeof input.visit_purpose !== 'string') return 'Purpose of visit must be text.';
        if (input.visit_purpose.trim().length > MAX_LENGTHS.visit_purpose) {
            return `Purpose of visit must be ${MAX_LENGTHS.visit_purpose} characters or fewer.`;
        }
    }

    if (input.notes !== undefined && input.notes !== null) {
        if (typeof input.notes !== 'string') return 'Notes must be text.';
        if (input.notes.trim().length > MAX_LENGTHS.notes) {
            return `Notes must be ${MAX_LENGTHS.notes} characters or fewer.`;
        }
    }

    // ── arrival ──
    if (input.arrived_at !== undefined && input.arrived_at !== null && input.arrived_at !== '') {
        if (typeof input.arrived_at !== 'string') {
            return 'Arrival time is not a valid date and time.';
        }
        const arrived = new Date(input.arrived_at);
        if (Number.isNaN(arrived.getTime())) {
            return 'Arrival time is not a valid date and time.';
        }
        if (arrived.getTime() > now.getTime() + ARRIVAL_FUTURE_TOLERANCE_MS) {
            return 'Arrival time cannot be in the future.';
        }
        if (arrived.getTime() < now.getTime() - ARRIVAL_MAX_BACKDATE_MS) {
            return 'Arrival time cannot be more than 30 days in the past.';
        }
    }

    return null;
}


// ───── Attachments (migration 068) ─────

/** Photos one visitor record may carry. Same cap as the database CHECK. */
export const MAX_VISITOR_ATTACHMENTS = 4;

/**
 * The attachment paths a request may save on a visitor record, or an error.
 *
 * Paths come from POST /api/upload/visitor-attachment, which stores every file
 * under `<business_id>/…` in the private visitor-attachments bucket. Anything
 * else (another business's folder, a URL, `..`) is refused, so a record can
 * never point at a file the caller's business does not own.
 */
export function validateAttachmentPaths(
    raw: unknown,
    businessId: string,
): { paths: string[] } | { error: string } {
    if (raw === undefined || raw === null) return { paths: [] };
    if (!Array.isArray(raw)) return { error: 'Attachments must be a list.' };
    const paths = [...new Set(raw)];
    if (paths.length > MAX_VISITOR_ATTACHMENTS) {
        return { error: `Attach up to ${MAX_VISITOR_ATTACHMENTS} photos.` };
    }
    for (const p of paths) {
        if (typeof p !== 'string' || !p.startsWith(`${businessId}/`) || p.includes('..') || p.length > 300) {
            return { error: 'An attached photo could not be verified. Remove it and add it again.' };
        }
    }
    return { paths: paths as string[] };
}
