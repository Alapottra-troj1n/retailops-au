'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/use-auth';

function urlBase64ToUint8Array(base64String: string) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function PushNotificationManager() {
  const [isSupported, setIsSupported] = useState(false);

  /**
   * Guards against this component saving the same subscription twice at once.
   *
   * Two callers post to /api/notifications/subscribe — the mount sync and the
   * "Enable" action — and React re-invokes the mount effect in development, so
   * overlapping calls are normal rather than exceptional. The server upsert now
   * makes that safe, but a second run still unsubscribes and re-subscribes the
   * browser underneath the first, which is wasted work and briefly leaves the
   * device with no subscription at all.
   */
  const inFlight = useRef(false);

  const subscribeToPush = async (isSilent: boolean = false) => {
    if (inFlight.current) return;
    inFlight.current = true;

    if (!isSilent) toast.dismiss();
    try {
      if (!('serviceWorker' in navigator)) {
        throw new Error('Service workers are not supported by this browser.');
      }
      if (!('PushManager' in window)) {
        throw new Error('Push notifications are not supported by this browser.');
      }


      const permission = await Notification.requestPermission();


      if (permission !== 'granted') {
        if (!isSilent) {
          toast.error("Notifications were not allowed.", {
            description: "You can enable them in your browser/device settings."
          });
        }
        return;
      }


      const registration = await navigator.serviceWorker.ready;

      if (!registration) {
        if (!isSilent) toast.error("Service worker not active yet.");
        return;
      }

      const vapidPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      if (!vapidPublicKey) {
        if (!isSilent) toast.error("Missing configuration", { description: "VAPID public key not found in env" });
        console.error('VAPID public key not found in env');
        return;
      }

      const convertedVapidKey = urlBase64ToUint8Array(vapidPublicKey);



      // Unsubscribe first to ensure a clean slate if we're re-registering
      const existingSub = await registration.pushManager.getSubscription();
      if (existingSub) {
        await existingSub.unsubscribe();
      }

      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: convertedVapidKey
      });

      // Send the subscription to the backend using the existing route
      const response = await fetch('/api/notifications/subscribe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ subscription }),
      });



      if (!response.ok) {
        // Read the server's reason rather than discarding it. This threw a
        // hardcoded string, so a duplicate-key failure on the server surfaced
        // to the user — and to the console — as "Failed to save subscription"
        // with nothing to act on.
        const reason = await response
          .json()
          .then((b) => b?.error)
          .catch(() => null);
        throw new Error(reason || `Failed to save subscription (HTTP ${response.status})`);
      }

      if (!isSilent) {
        toast.success("Notifications Successfully Enabled", {
          description: "This device is now set up to receive important alerts and real-time schedule updates."
        });
      }
    } catch (error: any) {
      if (!isSilent) {
        console.error('Error subscribing to push:', error);
        toast.error("Unable to Enable Notifications", {
          description: error.message || "Ensure your browser supports web notifications and try again."
        });
      } else {
        console.error('[PushManager] Silent subscription error:', error);
      }
    } finally {
      inFlight.current = false;
    }
  };

  const { user, isAuthenticated } = useAuth();

  useEffect(() => {
    if (isAuthenticated && user?.user_id && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) {
      setIsSupported(true);

      // Silently sync the subscription to the backend.
      const syncSubscription = async () => {
        if (Notification.permission === 'granted') {
          try {
            const reg = await navigator.serviceWorker.ready;
            const sub = await reg.pushManager.getSubscription();
            if (sub) {
              await fetch('/api/notifications/subscribe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ subscription: sub }),
              });
            } else {
              // We have permission, but no subscription exists (e.g., SW was re-registered or sub lost)

              await subscribeToPush(true);
            }
          } catch (e) {
            console.error('Silent push subscription sync failed:', e);
          }
        }
      };

      syncSubscription();

      const checkPermission = async () => {
        const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
        const isPWA = window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone;

        // Prompt if on mobile, running as a PWA, or if the user is an owner or manager (who typically use desktop)
        const shouldPrompt = isMobile || isPWA || user?.role === 'owner' || user?.role === 'manager';

        // FIX: Instead of firing the native OS prompt directly (which was
        // happening before the user consciously chose to enable notifications),
        // show a dismissible toast so the user is in control. The OS dialog
        // only appears when they click "Enable" in the toast.
        if (shouldPrompt && Notification.permission === 'default' && !localStorage.getItem('push_prompt_dismissed')) {
          toast('Enable Real-time Alerts', {
            description: 'Stay updated with instant alerts for shifts, roster changes, and important announcements.',
            duration: Infinity,
            action: {
              label: 'Enable',
              onClick: () => subscribeToPush(false),
            },
            cancel: {
              label: 'Later',
              onClick: () => localStorage.setItem('push_prompt_dismissed', 'true'),
            },
          });
        }
      };

      // Delay the check slightly to let the app load cleanly
      const timer = setTimeout(checkPermission, 3000);

      // Also trigger prompt immediately if PWA installation finishes
      window.addEventListener('appinstalled', checkPermission);

      return () => {
        clearTimeout(timer);
        window.removeEventListener('appinstalled', checkPermission);
      };
    }
  }, [isAuthenticated, user?.user_id]);

  // Expose the subscribe function to the window
  useEffect(() => {
    const handleTrigger = () => subscribeToPush(false);
    window.addEventListener('trigger-push-subscribe', handleTrigger);
    return () => window.removeEventListener('trigger-push-subscribe', handleTrigger);
  }, []);

  // We do not render any UI inline; we only use toasts.
  return null;
}