/**
 * The employee scope of a request body, normalised.
 *
 * Generate accepts either the historical single `employee_id` or the bulk
 * `employee_ids` the dialog now sends. Both arrive here and leave as one
 * de-duplicated list — or nothing, which means "everyone". A body that names
 * both is read as the union; an empty array is "everyone", not "nobody",
 * because that is what an unticked picker means.
 */
export const MAX_EMPLOYEE_IDS = 500;

export function normaliseEmployeeIds(
    single: unknown,
    many: unknown
): { ids: string[] | undefined } | { error: string } {
    const out = new Set<string>();

    if (single !== undefined && single !== null && single !== '') {
        if (typeof single !== 'string') return { error: 'employee_id must be a string.' };
        out.add(single.trim());
    }

    if (many !== undefined && many !== null) {
        if (!Array.isArray(many)) return { error: 'employee_ids must be an array of ids.' };
        for (const id of many) {
            if (typeof id !== 'string' || id.trim() === '') {
                return { error: 'employee_ids must contain only non-empty strings.' };
            }
            out.add(id.trim());
        }
    }

    if (out.size > MAX_EMPLOYEE_IDS) {
        return { error: `Please select at most ${MAX_EMPLOYEE_IDS} employees at a time.` };
    }

    return { ids: out.size > 0 ? [...out] : undefined };
}
