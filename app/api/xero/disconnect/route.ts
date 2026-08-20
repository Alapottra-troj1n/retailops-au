import { NextRequest } from 'next/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { disconnectXero } from '@/lib/xero';
import { logAudit } from '@/lib/audit';

/**
 * POST /api/xero/disconnect
 *
 * Drop this business's stored Xero credentials.
 *
 * `disconnectXero` and the settings page's "Disconnect" button both existed, but
 * this route never did — the button POSTed to a 404, so disconnecting silently
 * failed and the tokens stayed in the database.
 *
 * Access: Owner
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized. Owner access required.', 401);

        await disconnectXero(authUser.business_id);

        // Deliberately does NOT touch Employee.xero_employee_id or
        // XeroTimesheetSync. Those record what happened in Xero, and Xero still
        // holds those records — clearing them would make a later reconnect
        // create duplicate employees and re-push settled timesheets.
        await logAudit({
            businessId: authUser.business_id,
            tableName: 'XeroConfig',
            recordId: authUser.business_id,
            action: 'DELETE',
            changedBy: authUser.user_id,
            reason: 'Owner disconnected the Xero integration',
        });

        return successResponse({ connected: false }, 'Xero disconnected');
    } catch (err: any) {
        console.error('[xero-disconnect]', err);
        return errorResponse(err.message || 'Failed to disconnect Xero', 500);
    }
}
