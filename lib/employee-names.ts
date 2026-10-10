/**
 * Put colleagues' names back on rows a custom role (or add-on) may review.
 *
 * The Employee read policy admits only the owner, managers and the person
 * themselves, so a request list read through a custom user's session embeds
 * `Employee: null` for everyone else — the queue showed "Unknown" on every
 * request it existed to review. The caller has already decided these rows may
 * be seen; this adds the NAME and nothing more (no contact or pay details),
 * read through the admin client and scoped to the caller's business.
 */

import { createAdminClient } from '@/lib/supabase/admin';

type Named = { first_name: string | null; last_name: string | null };

export async function attachEmployeeNames<T extends Record<string, any>>(
    rows: T[],
    businessId: string,
    opts: { idKey?: string; embedKey?: string } = {}
): Promise<T[]> {
    const idKey = opts.idKey ?? 'employee_id';
    const embedKey = opts.embedKey ?? 'Employee';

    const missing = Array.from(
        new Set(rows.filter((r) => r[idKey] && !r[embedKey]?.first_name).map((r) => r[idKey] as string))
    );
    if (missing.length === 0) return rows;

    const { data, error } = await createAdminClient()
        .from('Employee')
        .select('employee_id, first_name, last_name')
        .eq('business_id', businessId)
        .in('employee_id', missing);
    if (error) {
        console.error('[employee-names] lookup failed:', error.message);
        return rows;
    }

    const byId = new Map<string, Named>(
        (data ?? []).map((e: any) => [e.employee_id, { first_name: e.first_name, last_name: e.last_name }])
    );
    return rows.map((r) => {
        const name = byId.get(r[idKey]);
        return name && !r[embedKey]?.first_name ? { ...r, [embedKey]: { ...(r[embedKey] ?? {}), ...name } } : r;
    });
}
