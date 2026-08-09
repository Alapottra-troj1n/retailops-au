import { SupabaseClient } from '@supabase/supabase-js';

/**
 * Tenant-isolation helpers.
 *
 * This system is multi-tenant, and many API routes use `createAdminClient()`
 * (service role, RLS bypassed). That makes tenant isolation entirely dependent
 * on an explicit `business_id` check in every handler. These helpers exist so
 * that check is consistent, greppable, and reviewable.
 *
 * Rule of thumb: any identifier that arrives from the request body, query string,
 * or route params must be proven to belong to the caller's business BEFORE it is
 * used in a query — especially before it reaches an admin client.
 */

/**
 * Returns true when the row identified by `id` exists AND belongs to `businessId`.
 *
 * Fails closed: any query error returns false.
 *
 * @param table     Table name, e.g. 'ComplianceLogTemplate'
 * @param pkColumn  Primary key column, e.g. 'template_id'
 * @param id        The caller-supplied identifier to validate
 * @param businessId The authenticated user's business_id
 */
export async function assertBelongsToBusiness(
    supabase: SupabaseClient,
    table: string,
    pkColumn: string,
    id: string,
    businessId: string
): Promise<boolean> {
    if (!id || !businessId) return false;

    const { data, error } = await supabase
        .from(table)
        .select(pkColumn)
        .eq(pkColumn, id)
        .eq('business_id', businessId)
        .maybeSingle();

    if (error) {
        console.error(`[tenant] Ownership check failed for ${table}.${pkColumn}=${id}:`, error.message);
        return false;
    }

    return !!data;
}

/**
 * Validates several identifiers at once. Returns the name of the first field
 * that does not belong to the business, or null when all check out.
 *
 * Entries with a null/undefined id are skipped (treated as "not supplied").
 *
 * @example
 *   const bad = await assertAllBelongToBusiness(supabase, businessId, [
 *     { field: 'template_id', table: 'ComplianceLogTemplate', pkColumn: 'template_id', id: template_id },
 *     { field: 'shift_id',    table: 'Shift',                 pkColumn: 'shift_id',    id: shift_id },
 *   ]);
 *   if (bad) return errorResponse(`Invalid ${bad} for this business.`, 403);
 */
export async function assertAllBelongToBusiness(
    supabase: SupabaseClient,
    businessId: string,
    checks: Array<{
        field: string;
        table: string;
        pkColumn: string;
        id: string | null | undefined;
    }>
): Promise<string | null> {
    for (const check of checks) {
        if (check.id === null || check.id === undefined || check.id === '') continue;

        const ok = await assertBelongsToBusiness(
            supabase,
            check.table,
            check.pkColumn,
            check.id,
            businessId
        );

        if (!ok) return check.field;
    }

    return null;
}
