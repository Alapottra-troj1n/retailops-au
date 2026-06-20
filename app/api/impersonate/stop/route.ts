import { NextRequest, NextResponse } from 'next/server';
import { getImpersonationSession, clearImpersonationCookie } from '@/lib/impersonation';
import { logAudit } from '@/lib/audit';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * POST /api/impersonate/stop
 *
 * Clears the impersonation cookie and logs an audit entry.
 * Accessible only to the real owner (identified via Supabase auth).
 */
export async function POST(_request: NextRequest) {
    try {
        // 1. Read the current impersonation session before clearing it
        const session = await getImpersonationSession();

        // 2. Authenticate as the real owner
        const authUser = await requireRole('owner');
        if (!authUser) {
            // Even without a role match, clear the cookie on best-effort basis
            await clearImpersonationCookie();
            return errorResponse('Unauthorized', 401);
        }

        // 3. Clear the cookie
        await clearImpersonationCookie();

        // 4. Write audit log if there was an active session
        if (session) {
            await logAudit({
                businessId: authUser.business_id,
                tableName: 'ImpersonationSession',
                recordId: session.target_user_id,
                action: 'DELETE',
                changedBy: authUser.user_id,
                beforeValue: {
                    target_user_id: session.target_user_id,
                    target_role: session.target_role,
                    target_name: `${session.target_first_name} ${session.target_last_name}`,
                    started_at: session.started_at,
                },
                reason: 'Owner impersonation ended',
            });
        }

        return successResponse({
            redirectTo: '/owner/dashboard',
        });
    } catch (error) {
        console.error('[Impersonate/stop] Error:', error);
        // Always attempt to clear the cookie even on error
        try { await clearImpersonationCookie(); } catch { /* ignore */ }
        return errorResponse('Internal server error', 500);
    }
}
