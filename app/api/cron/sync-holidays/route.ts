import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin'; // Use admin to bypass RLS for all businesses
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { assertCronRequest } from '@/lib/cron-auth';
import { syncHolidaysForBusinesses } from '@/lib/holiday-sync';

/**
 * GET /api/cron/sync-holidays
 *
 * Refresh Australian public holidays for every business, for this year and next.
 * Access: System/Cron (CRON_SECRET)
 *
 * This route used to carry its own copy of the sync logic, identical to
 * lib/holiday-sync.ts down to the same 42P10 upsert bug and the same swallowed
 * error. Two copies of a rule that decides whether a day pays 1.0x or 2.5x will
 * drift, and the drift is money. The logic now lives in one place.
 *
 * REPORTS FAILURE AS FAILURE
 *   The old version returned `{ totalSynced }` with a 200 and a cheerful
 *   "synced successfully" no matter what happened — which is how it reported
 *   success on every run while writing nothing at all. A run that could not save
 *   anything is now a 500, and a partial run says so in the message.
 */
export async function GET(request: NextRequest) {
    try {
        const unauthorized = assertCronRequest(request);
        if (unauthorized) return unauthorized;

        const supabase = createAdminClient();

        const { data: businesses, error } = await supabase
            .from('Business')
            .select('business_id, state');

        if (error) return errorResponse(`Could not list businesses: ${error.message}`, 500);
        if (!businesses || businesses.length === 0) {
            return successResponse({ synced: 0, problems: [] }, 'No businesses found');
        }

        const { synced, problems } = await syncHolidaysForBusinesses(businesses);

        // Nothing saved AND something went wrong is a failed run, not a quiet
        // zero. A genuine zero with no problems (nothing changed) is a success.
        if (synced === 0 && problems.length > 0) {
            return errorResponse(`Public holiday sync failed: ${problems.join(' ')}`, 500);
        }

        const message = problems.length > 0
            ? `Synced ${synced} public holiday record(s), with problems: ${problems.join(' ')}`
            : `Synced ${synced} public holiday record(s) across ${businesses.length} business(es)`;

        return successResponse({ synced, problems }, message);
    } catch (err) {
        console.error('Sync holidays error:', err);
        return errorResponse('Internal server error', 500);
    }
}
