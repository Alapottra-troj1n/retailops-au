import type { SupabaseClient } from '@supabase/supabase-js';

/*
 * Who already has this email, before a new employee is created (2026-11-20).
 *
 * "Employee".email is UNIQUE across the whole system, not per business, and
 * the check is case-sensitive. So adding someone could fail with "An employee
 * with this email address already exists" while nobody with that email is in
 * the owner's list: the person had LEFT (Inactive tab, hidden by default) or
 * works at ANOTHER business on the app. And "John@x.com" vs "john@x.com"
 * slipped past the constraint as two different people.
 *
 * This finds the clash first, case-insensitively, and says what to do about
 * it. Another business's details are never named.
 */

export interface EmailHolder {
    employee_id: string;
    business_id: string;
    first_name: string | null;
    last_name: string | null;
    status: string | null;
}

/** Trimmed, lower-case; '' for nothing. Emails are stored in this form from now on. */
export function normaliseEmail(raw: unknown): string {
    return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

/** ilike matches `_` and `%` as wildcards; escape them so the match is exact (ignoring case). */
function exactIlike(value: string): string {
    return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** The employee already using this email anywhere, ignoring case, or null. */
export async function findEmployeeByEmail(admin: SupabaseClient, email: string, excludeEmployeeId?: string): Promise<EmailHolder | null> {
    const clean = normaliseEmail(email);
    if (!clean) return null;
    let q = admin
        .from('Employee')
        .select('employee_id, business_id, first_name, last_name, status')
        .ilike('email', exactIlike(clean))
        .limit(1);
    if (excludeEmployeeId) q = q.neq('employee_id', excludeEmployeeId);
    const { data } = await q;
    return (data?.[0] as EmailHolder | undefined) ?? null;
}

/** What to tell the person adding staff, given who holds the email. */
export function emailInUseMessage(holder: EmailHolder, businessId: string): string {
    if (holder.business_id !== businessId) {
        return 'This email is already used by a staff account at another business on the app. Use a different email, or leave Email empty and add one later.';
    }
    const name = [holder.first_name, holder.last_name].filter(Boolean).join(' ').trim() || 'Another employee';
    if (holder.status === 'inactive') {
        return `${name} (${holder.employee_id}) already uses this email and is marked as left. Open them from the Inactive tab and set Status to Active instead of adding them again.`;
    }
    return `${name} (${holder.employee_id}) already uses this email. Use a different email, or edit ${name}'s profile instead.`;
}
