import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * POST /api/notifications/subscribe
 *
 * Save a push subscription for the authenticated user's device. The push
 * endpoint is the device identifier.
 *
 * This used to DELETE by (user_id, endpoint) and then INSERT, which failed with
 * "duplicate key value violates unique constraint" whenever the request arrived
 * twice at once — and it does arrive twice, because PushNotificationManager
 * posts from both its mount sync and its "Enable" action, and React re-invokes
 * the mount effect in development. Two requests interleaved as
 * delete/delete/insert/insert, and the second insert collided with the row the
 * first had just written.
 *
 * The upsert below is a single statement, so the collision cannot happen: the
 * second writer updates the row instead of fighting it. Migration 023 dropped
 * the redundant UNIQUE (user_id, subscription) that was blocking ON CONFLICT
 * and providing a second way for the same write to fail.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) {
            return errorResponse('Authentication required to subscribe to push notifications', 401);
        }

        const body = await request.json();
        const { subscription, previous_endpoint } = body;

        if (!subscription || typeof subscription !== 'object' || !subscription.endpoint) {
            return errorResponse('Valid subscription with endpoint is required', 400);
        }

        // The stored endpoint must be the one inside the payload — migration 023
        // enforces that with a CHECK, because it is what makes
        // (user_id, endpoint) a true identity for the subscription.
        const endpoint: string = subscription.endpoint;

        const supabase = await createClient();

        const { error } = await supabase
            .from('push_subscriptions')
            .upsert(
                {
                    user_id: authUser.user_id,
                    subscription,
                    endpoint,
                },
                { onConflict: 'user_id,endpoint' }
            );

        if (error) {
            // Previously this fell through to a second INSERT that omitted
            // `endpoint`, on the theory that the column might not exist. It does
            // exist; all that fallback achieved was writing NULL-endpoint rows
            // that the delete could never match again, and burying the real
            // error behind a second, differently-shaped one.
            console.error('[notifications/subscribe] Upsert failed:', error.code, error.message);
            return errorResponse('Could not save the push subscription. Please try again.', 400);
        }

        // A device belongs to whoever is signed in on it now. Without this, a
        // shared phone kept getting the previous person's alerts, and a
        // browser that renewed its subscription (sw.js pushsubscriptionchange)
        // left the dead one behind. Admin client: the other rows are not ours.
        try {
            const admin = createAdminClient();
            await admin.from('push_subscriptions').delete().eq('endpoint', endpoint).neq('user_id', authUser.user_id);
            if (typeof previous_endpoint === 'string' && previous_endpoint && previous_endpoint !== endpoint) {
                await admin.from('push_subscriptions').delete().eq('endpoint', previous_endpoint);
            }
        } catch (cleanupErr) {
            console.warn('[notifications/subscribe] Old device rows not cleared:', cleanupErr);
        }

        return successResponse({ message: 'Subscribed successfully' });
    } catch (err) {
        console.error('Push subscribe error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/notifications/subscribe   body: { endpoint }
 *
 * Signing out releases this device: the person who just left stops getting
 * pushes on it. Called by the app before /api/auth/logout. The browser keeps
 * its permission, and whoever signs in next takes the device over.
 */
export async function DELETE(request: NextRequest) {
    try {
        const authUser = await getAuthUser();
        if (!authUser) return errorResponse('Authentication required', 401);
        const body = await request.json().catch(() => ({}));
        const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : '';
        if (!endpoint) return errorResponse('endpoint is required', 400);
        const admin = createAdminClient();
        const { error } = await admin
            .from('push_subscriptions')
            .delete()
            .eq('user_id', authUser.user_id)
            .eq('endpoint', endpoint);
        if (error) return errorResponse('Could not remove this device.', 400);
        return successResponse({ message: 'Device removed' });
    } catch (err) {
        console.error('Push unsubscribe error:', err);
        return errorResponse('Internal server error', 500);
    }
}
