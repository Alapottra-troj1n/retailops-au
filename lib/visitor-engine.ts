/**
 * Visitor Log engine.
 *
 * Venue sign-in register for non-employees. The visitor's signature is the
 * evidence each record carries; there is no acknowledgement flag and no stored
 * rules text, because whatever a venue shows or reads to a visitor happens
 * outside this system and a tick-box claiming otherwise would prove nothing.
 *
 * FAILURES SURFACE. Unlike lib/audit.ts (best-effort by design), a write here
 * is the record itself. Errors propagate to the caller rather than being
 * logged and swallowed.
 *
 * The Supabase client is passed in as a parameter rather than imported — that
 * is the seam the tests use.
 */

import { SupabaseClient } from '@supabase/supabase-js';
import { VisitorLog, VisitorRecordStatus, VisitorType } from '@/types/database';
import { getDateInTimezone, getTimeInTimezone } from '@/lib/timezone-utils';
import { isValidDateString, parseTimeSearch, resolveSortColumn, sanitiseSearchTerm } from '@/lib/visitor-utils';

const TABLE = 'VisitorLog';

// ───── 1. Record a visit ─────

export interface RecordVisitInput {
    business_id: string;
    recorded_by: string | null;
    visitor_name: string;
    visitor_company?: string | null;
    visitor_phone?: string | null;
    visitor_type: VisitorType;
    visit_purpose?: string | null;
    /** UTC ISO. Omitted → now. */
    arrived_at?: string | null;
    /** Present only when the visitor signed on-screen. */
    visitor_signature_url?: string | null;
    visitor_signature_path?: string | null;
    notes?: string | null;
    /** Checked by validateAttachmentPaths in the route. */
    attachment_paths?: string[];
}

/**
 * Insert one visit.
 *
 *  * `business_id` is taken from the authenticated caller by the route; nothing
 *    in the request body can influence which tenant the row lands in.
 *  * `visit_date` is derived from `arrived_at` IN THE BUSINESS TIMEZONE. Never
 *    the server's local day: the server runs in UTC and Australia is +8..+11,
 *    so a 22:00 Brisbane arrival belongs to the NEXT UTC day.
 *  * `visitor_signed_at` is set if and only if a signature URL is present —
 *    mirroring visitor_log_signature_chk, so we never offer the database a row
 *    it must reject.
 *  * Errors throw.
 */
export async function recordVisit(
    input: RecordVisitInput,
    timezone: string,
    supabase: SupabaseClient
): Promise<VisitorLog> {
    const arrivedAt = input.arrived_at || new Date().toISOString();
    const signatureUrl = input.visitor_signature_url || null;

    const row = {
        business_id: input.business_id,

        visitor_name: input.visitor_name.trim(),
        visitor_company: input.visitor_company || null,
        visitor_phone: input.visitor_phone || null,
        visitor_type: input.visitor_type,
        visit_purpose: input.visit_purpose || null,

        arrived_at: arrivedAt,
        visit_date: getDateInTimezone(arrivedAt, timezone),
        // Business-local HH:mm. Derived like visit_date, and for the same
        // reason: Postgres cannot convert to a business's timezone in a query.
        arrived_time: getTimeInTimezone(arrivedAt, timezone),

        visitor_signature_url: signatureUrl,
        visitor_signature_path: signatureUrl ? (input.visitor_signature_path || null) : null,
        visitor_signed_at: signatureUrl ? new Date().toISOString() : null,

        recorded_by: input.recorded_by,
        notes: input.notes || null,
        record_status: 'active' as VisitorRecordStatus,
        // Only sent when there are photos, so recording without photos keeps
        // working on a database where migration 068 has not run.
        ...(input.attachment_paths && input.attachment_paths.length > 0
            ? { attachment_paths: input.attachment_paths }
            : {}),
    };

    const { data, error } = await supabase
        .from(TABLE)
        .insert(row)
        .select('*')
        .single();

    if (error) {
        // The user-facing message stays generic — raw Postgres text is not for
        // end users — so the log has to carry everything needed to diagnose it.
        // code is the useful part: 23503 = FK violation, 23514 = CHECK, 42P01 =
        // table missing (migration 004 not run).
        console.error(
            `[VisitorEngine] Failed to record visit — code=${error.code ?? 'n/a'} ` +
            `message=${error.message} details=${error.details ?? 'n/a'} hint=${error.hint ?? 'n/a'}`
        );
        if (row.attachment_paths && (error.code === '42703' || error.code === 'PGRST204')) {
            throw new Error('Photos on visitor records need database migration 068. Remove the photos to save, or ask the owner to run it.');
        }
        throw new Error('Could not save the visitor record. Nothing has been recorded.');
    }

    return data as VisitorLog;
}

// ───── 2. Read ─────

export interface ListVisitsParams {
    business_id: string;
    page?: number;
    limit?: number;
    search?: string | null;
    /** Business-local YYYY-MM-DD, inclusive. Compared against visit_date. */
    date_from?: string | null;
    date_to?: string | null;
    visitor_type?: VisitorType | null;
    company?: string | null;
    record_status?: VisitorRecordStatus | 'all';
    sortBy?: string | null;
    sortDir?: 'asc' | 'desc';
}

/**
 * List visits for one business.
 *
 * `total` comes from the query's exact count, never `visits.length` — otherwise
 * pagination lies the moment you leave page 1.
 */
export async function listVisits(
    params: ListVisitsParams,
    supabase: SupabaseClient
): Promise<{ visits: VisitorLog[]; total: number }> {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(100, Math.max(1, params.limit ?? 20));
    const sortBy = resolveSortColumn(params.sortBy);
    const ascending = params.sortDir === 'asc';

    let query = supabase
        .from(TABLE)
        .select('*', { count: 'exact' })
        .eq('business_id', params.business_id);

    // Default to hiding voided rows — they stay in the register, but the
    // day-to-day view is of records that still stand.
    const status = params.record_status ?? 'active';
    if (status !== 'all') query = query.eq('record_status', status);

    if (params.date_from) query = query.gte('visit_date', params.date_from);
    if (params.date_to) query = query.lte('visit_date', params.date_to);
    if (params.visitor_type) query = query.eq('visitor_type', params.visitor_type);
    if (params.company) query = query.ilike('visitor_company', `%${sanitiseSearchTerm(params.company)}%`);

    /*
     * One search box covering name, company, arrival time and arrival date.
     *
     * Branching rather than one big .or(): a time or date term is never also a
     * company name, so OR-ing them in would only add noise. More importantly it
     * keeps the ':' of a time out of the .or() string entirely — PostgREST
     * parses that string structurally, and a bare colon in a value is asking
     * for trouble. Here the time goes through a normal .like() filter, where
     * the client escapes it for us.
     *
     * Time and date match the DERIVED business-local columns (arrived_time,
     * visit_date), never arrived_at — that column is UTC, so "14:30" against it
     * would find the wrong visits for every business outside UTC, which is all
     * of them.
     */
    const search = sanitiseSearchTerm(params.search);
    if (search) {
        const timePrefix = parseTimeSearch(search);

        if (timePrefix) {
            // "14" → 14:00-14:59, "14:30" → exactly that minute.
            query = query.like('arrived_time', `${timePrefix}%`);
        } else if (isValidDateString(search)) {
            query = query.eq('visit_date', search);
        } else {
            query = query.or(`visitor_name.ilike.%${search}%,visitor_company.ilike.%${search}%`);
        }
    }

    const from = (page - 1) * limit;
    query = query.order(sortBy, { ascending }).range(from, from + limit - 1);

    const { data, error, count } = await query;

    if (error) {
        console.error('[VisitorEngine] Failed to list visits:', error.message);
        throw new Error('Could not load the visitor log.');
    }

    return { visits: (data as VisitorLog[]) ?? [], total: count ?? 0 };
}

/** Returns null when the row does not exist OR belongs to another business. */
export async function getVisit(
    visitId: string,
    businessId: string,
    supabase: SupabaseClient
): Promise<VisitorLog | null> {
    const { data, error } = await supabase
        .from(TABLE)
        .select('*')
        .eq('visit_id', visitId)
        .eq('business_id', businessId)
        .maybeSingle();

    if (error) {
        console.error('[VisitorEngine] Failed to load visit:', error.message);
        throw new Error('Could not load the visitor record.');
    }

    return (data as VisitorLog) ?? null;
}

/** Counts for the summary tiles, under the caller's current date range. */
export async function getVisitCounts(
    businessId: string,
    dateFrom: string | null,
    dateTo: string | null,
    supabase: SupabaseClient
): Promise<{ total: number; signed: number; voided: number }> {
    const base = () => {
        let q = supabase.from(TABLE).select('visit_id', { count: 'exact', head: true })
            .eq('business_id', businessId);
        if (dateFrom) q = q.gte('visit_date', dateFrom);
        if (dateTo) q = q.lte('visit_date', dateTo);
        return q;
    };

    const [total, signed, voided] = await Promise.all([
        base().eq('record_status', 'active'),
        base().eq('record_status', 'active').not('visitor_signature_url', 'is', null),
        base().eq('record_status', 'voided'),
    ]);

    return {
        total: total.count ?? 0,
        signed: signed.count ?? 0,
        voided: voided.count ?? 0,
    };
}

// ───── 3. Correct and void ─────

export type VisitPatch = Partial<Pick<RecordVisitInput,
    'visitor_name' | 'visitor_company' | 'visitor_phone' |
    'visitor_type' | 'visit_purpose' | 'notes' | 'arrived_at'
>>;

/**
 * Correct a mis-keyed record.
 *
 * Cannot touch the signature, `business_id`, or `record_status` — those are
 * evidence or identity, not editable fields. The patch type makes that
 * structural, and the explicit pick below makes it hold even when a caller
 * hands over a wider object.
 */
export async function updateVisit(
    visitId: string,
    businessId: string,
    patch: VisitPatch,
    timezone: string,
    supabase: SupabaseClient
): Promise<VisitorLog | null> {
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };

    if (patch.visitor_name !== undefined) update.visitor_name = patch.visitor_name.trim();
    if (patch.visitor_company !== undefined) update.visitor_company = patch.visitor_company || null;
    if (patch.visitor_phone !== undefined) update.visitor_phone = patch.visitor_phone || null;
    if (patch.visitor_type !== undefined) update.visitor_type = patch.visitor_type;
    if (patch.visit_purpose !== undefined) update.visit_purpose = patch.visit_purpose || null;
    if (patch.notes !== undefined) update.notes = patch.notes || null;

    // visit_date and arrived_time are derived, so they have to move with
    // arrived_at or they drift out of agreement with it.
    if (patch.arrived_at) {
        update.arrived_at = patch.arrived_at;
        update.visit_date = getDateInTimezone(patch.arrived_at, timezone);
        update.arrived_time = getTimeInTimezone(patch.arrived_at, timezone);
    }

    const { data, error } = await supabase
        .from(TABLE)
        .update(update)
        .eq('visit_id', visitId)
        .eq('business_id', businessId)
        .select('*')
        .maybeSingle();

    if (error) {
        console.error('[VisitorEngine] Failed to update visit:', error.message);
        throw new Error('Could not update the visitor record.');
    }

    return (data as VisitorLog) ?? null;
}

/**
 * Soft void. Never a DELETE — a register that can be erased is not a register.
 *
 * Returns null when nothing matched (wrong business, or already gone) so the
 * route can 404 rather than reporting success on someone else's record.
 */
export async function voidVisit(
    visitId: string,
    businessId: string,
    voidedBy: string | null,
    reason: string,
    supabase: SupabaseClient
): Promise<VisitorLog | null> {
    const { data, error } = await supabase
        .from(TABLE)
        .update({
            record_status: 'voided',
            voided_at: new Date().toISOString(),
            voided_by: voidedBy,
            void_reason: reason.trim(),
            updated_at: new Date().toISOString(),
        })
        .eq('visit_id', visitId)
        .eq('business_id', businessId)
        .select('*')
        .maybeSingle();

    if (error) {
        console.error('[VisitorEngine] Failed to void visit:', error.message);
        throw new Error('Could not void the visitor record.');
    }

    return (data as VisitorLog) ?? null;
}

// ───── 4. Display helpers ─────

export interface ActorIdentity {
    name: string;
    /** owner | manager | supervisor | employee — the caller's effective role. */
    role: string;
}

/**
 * Resolve recorded_by / voided_by ids to a display name and role.
 *
 * Queries BOTH "User" and "Employee". The id is a Supabase auth uid, and
 * owners/managers live in "User" while plain employees only appear in
 * "Employee" (lib/auth.ts:174-186) — looking in one table alone leaves every
 * employee-recorded visit showing a dash. Same approach as
 * app/api/compliance-reports/route.ts:72-84.
 *
 * Role resolution mirrors getAuthUser() exactly: a "User" row's own role wins,
 * and an account with no "User" row is an 'employee'. Anything else would show
 * a role in the register that differs from the one the app enforced.
 *
 * Explicit queries rather than a PostgREST embed: recorded_by has no foreign
 * key at all (it cannot — no single table holds every actor), so there is
 * nothing for an embed to follow.
 */
export async function hydrateUserNames(
    visits: VisitorLog[],
    businessId: string,
    supabase: SupabaseClient
): Promise<Record<string, ActorIdentity>> {
    const ids = Array.from(new Set(
        visits.flatMap(v => [v.recorded_by, v.voided_by]).filter((id): id is string => !!id)
    ));
    if (ids.length === 0) return {};

    const [usersRes, employeesRes] = await Promise.all([
        supabase.from('User')
            .select('user_id, first_name, last_name, role')
            .eq('business_id', businessId)
            .in('user_id', ids),
        supabase.from('Employee')
            .select('user_id, first_name, last_name')
            .eq('business_id', businessId)
            .in('user_id', ids),
    ]);

    if (usersRes.error || employeesRes.error) {
        // Names are decoration; the register itself is already loaded. Degrade
        // to raw ids rather than failing the whole list.
        console.error(
            '[VisitorEngine] Failed to hydrate names:',
            usersRes.error?.message || employeesRes.error?.message
        );
    }

    const map: Record<string, ActorIdentity> = {};

    // Employees first so a "User" row wins on an account that has both — the
    // same precedence getAuthUser() applies.
    for (const e of employeesRes.data ?? []) {
        if (!e.user_id) continue;
        const name = `${e.first_name ?? ''} ${e.last_name ?? ''}`.trim();
        if (name) map[e.user_id] = { name, role: 'employee' };
    }
    for (const u of usersRes.data ?? []) {
        const name = `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim();
        if (name) map[u.user_id] = { name, role: u.role ?? 'employee' };
    }

    return map;
}
