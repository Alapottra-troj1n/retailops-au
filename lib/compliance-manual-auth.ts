/**
 * Server-side half of lib/compliance-manual.ts: who the caller is for a manual
 * log, and what "today" means for them. Kept apart because it reads the
 * request, which the shared rules file (imported by client components) must not.
 */

import { requirePermission } from '@/lib/permissions';
import { manualComplianceScope, type ManualLogScope } from '@/lib/compliance-manual';
import type { AuthUser } from '@/lib/auth';

/**
 * WHY 'delete' AND NOT 'write'
 *   requirePermission's 'write' need is cleared by the 'Add & edit' level too.
 *   Manual entry for anyone is for Full access only, and 'delete' is the need
 *   only that level clears. manualComplianceScope repeats the rule for the case
 *   the guard cannot see: a manager holding add-ons comes back as a plain
 *   manager. 'employee' is on the fallback list so plain staff reach the 'own'
 *   scope; the scope, not the guard, is what limits them.
 */
export async function authoriseManualLog(): Promise<{ authUser: AuthUser; scope: ManualLogScope } | null> {
    const authUser = await requirePermission('compliance', 'delete', 'owner', 'manager', 'employee');
    if (!authUser) return null;
    const scope = manualComplianceScope(authUser.role, authUser.permissions);
    return scope ? { authUser, scope } : null;
}

/** The business's timezone, which decides what "today" means for staff. */
export async function businessTimezone(businessId: string): Promise<string> {
    const { getBusinessTimezone } = await import('@/lib/auth');
    return (await getBusinessTimezone(businessId)) || 'Australia/Sydney';
}
