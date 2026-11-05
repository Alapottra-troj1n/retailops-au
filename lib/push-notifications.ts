import webpush from 'web-push';
import { createAdminClient } from '@/lib/supabase/admin';

const vapidPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY as string;
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY as string;

// Initialize web-push if keys are available
if (vapidPublicKey && vapidPrivateKey) {
  webpush.setVapidDetails(
    'mailto:support@au-payroll.com',
    vapidPublicKey,
    vapidPrivateKey
  );
} else {
  console.warn('VAPID keys are missing! Push notifications cannot be sent.');
}

/**
 * How each push is sent.
 *
 * urgency 'high': these are things to act on (clock-out blocked, a task marked
 * not done, a safe-drop mismatch). At the default 'normal' an idle Android
 * phone in Doze may hold a push for a long time — one of the ways a push
 * "sometimes" never seemed to arrive.
 *
 * TTL one day: a phone that is off still gets the alert when it comes back,
 * but not days later when it no longer means anything. (web-push's own
 * default is four weeks.)
 */
const SEND_OPTIONS: webpush.RequestOptions = {
  TTL: 24 * 60 * 60,
  urgency: 'high',
  timeout: 10_000,
};

/** The push service is busy or briefly down: worth one more try. */
function isTransient(err: { statusCode?: number } | undefined): boolean {
  const code = err?.statusCode;
  return code === undefined || code === 429 || (code >= 500 && code <= 599);
}

/** The device unsubscribed or the subscription expired: it will never work again. */
function isGone(err: { statusCode?: number } | undefined): boolean {
  return err?.statusCode === 404 || err?.statusCode === 410;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends a push notification to every device the user has subscribed.
 *
 * Awaits every device, including the clean-up of dead subscriptions, so a
 * serverless function cannot be frozen half-way through.
 *
 * Not deleted on 403: that is what Apple and Google answer when OUR VAPID keys
 * are wrong, and deleting then would wipe every device in one bad deploy. A
 * device subscribed under an old key is fixed by the browser instead
 * (PushNotificationManager re-subscribes when the key differs).
 */
export async function sendPushNotification(userId: string, title: string, body: string, url: string = '/') {
  if (!vapidPublicKey || !vapidPrivateKey) {
    console.warn('Cannot send push notification: VAPID keys not configured.');
    return;
  }

  const supabase = createAdminClient();

  const { data: subscriptions, error } = await supabase
    .from('push_subscriptions')
    .select('subscription, endpoint')
    .eq('user_id', userId);

  if (error) {
    console.error('[Push Service] Error fetching subscriptions:', error);
    return;
  }

  if (!subscriptions || subscriptions.length === 0) {
    // Not an error: the person has not enabled notifications on any device.
    return;
  }

  const payload = JSON.stringify({ title, body, url });

  const deliver = async (sub: { subscription: webpush.PushSubscription; endpoint?: string | null }) => {
    const endpoint = sub.endpoint || sub.subscription?.endpoint;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await webpush.sendNotification(sub.subscription, payload, SEND_OPTIONS);
        return;
      } catch (err) {
        const e = err as { statusCode?: number; body?: string };
        if (isGone(e)) {
          const { error: deleteError } = await supabase
            .from('push_subscriptions')
            .delete()
            .eq('user_id', userId)
            .eq('endpoint', endpoint);
          if (deleteError) console.error('[Push Service] Could not remove an expired subscription:', deleteError.message);
          return;
        }
        if (attempt === 1 && isTransient(e)) {
          await sleep(800);
          continue;
        }
        console.error(
          `[Push Service] Delivery failed (HTTP ${e.statusCode ?? 'network'}) for user ${userId}:`,
          e.body || (err instanceof Error ? err.message : err),
        );
        return;
      }
    }
  };

  await Promise.allSettled(subscriptions.map(deliver));
}
