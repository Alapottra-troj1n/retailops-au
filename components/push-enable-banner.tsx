'use client';

import { useEffect, useState } from 'react';
import { BellRing, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * "This phone is not getting notifications" — shown in the app until it is.
 *
 * WHY THIS EXISTS (2026-11-29)
 *   Staff were missing "New Shift Assigned" pushes on roster publish. The
 *   notifications were all created; the people who got nothing had no device
 *   registered. The only way for an employee to register one was a single
 *   toast after sign-in: "Later" hid it for good, an iPhone opened in Safari
 *   (not from the Home Screen) never showed it at all, and employees have no
 *   Settings page with the Enable card that owners and managers have.
 *
 * So this is a standing banner, not a one-off prompt. "Not now" hides it for
 * a week, never permanently. It disappears by itself once the device is
 * subscribed. Subscribing is done by PushNotificationManager (one code path);
 * this only asks it to, and listens for the result.
 */

const SNOOZE_KEY = 'push_banner_snoozed_until';
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

type BannerState = 'hidden' | 'ask' | 'blocked' | 'install';

function isSnoozed(): boolean {
    try {
        return Number(localStorage.getItem(SNOOZE_KEY) || 0) > Date.now();
    } catch {
        return false;
    }
}

async function readState(): Promise<BannerState> {
    if (typeof window === 'undefined') return 'hidden';
    const ua = navigator.userAgent;
    const isIOS = /iPhone|iPad|iPod/i.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
    const isStandalone =
        window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

    const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    if (!supported) {
        // An iPhone only offers push to an app opened from the Home Screen.
        return isIOS && !isStandalone ? 'install' : 'hidden';
    }
    if (Notification.permission === 'denied') return 'blocked';
    if (Notification.permission === 'default') return 'ask';
    // Allowed: PushNotificationManager keeps the subscription saved by itself.
    return 'hidden';
}

/** What to show on this device for this person, a snooze and the role included. */
async function resolveState(role: string): Promise<BannerState> {
    if (typeof window === 'undefined' || isSnoozed()) return 'hidden';
    const isPhone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches;
    // Owners and managers at a desk have the Enable card in Settings.
    const applies = isPhone || isStandalone || (role !== 'owner' && role !== 'manager');
    return applies ? readState() : 'hidden';
}

export function PushEnableBanner({ role }: { role: string }) {
    const [state, setState] = useState<BannerState>('hidden');

    useEffect(() => {
        let live = true;
        const refresh = () => {
            void resolveState(role).then((next) => {
                if (live) setState(next);
            });
        };
        refresh();
        window.addEventListener('push-subscription-changed', refresh);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            live = false;
            window.removeEventListener('push-subscription-changed', refresh);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, [role]);

    if (state === 'hidden') return null;

    const snooze = () => {
        try {
            localStorage.setItem(SNOOZE_KEY, String(Date.now() + SNOOZE_MS));
        } catch {
            /* private mode: it will simply show again next time */
        }
        setState('hidden');
    };

    const copy: Record<Exclude<BannerState, 'hidden'>, { title: string; body: string }> = {
        ask: {
            title: 'Notifications are off on this device',
            body: 'Turn them on to hear about new shifts, roster changes and announcements.',
        },
        blocked: {
            title: 'Notifications are blocked on this device',
            body: 'You will not hear about new shifts. Allow notifications for this app in your phone or browser settings, then reopen the app.',
        },
        install: {
            title: 'Add this app to your Home Screen to get notifications',
            body: 'On iPhone: tap Share, then "Add to Home Screen". Open the app from the new icon and turn on notifications.',
        },
    };

    return (
        <div
            role="status"
            className="mb-4 flex items-start gap-3 rounded-xl border border-[hsl(var(--warning-foreground))]/30 bg-[hsl(var(--warning))]/10 p-3 sm:items-center sm:p-4"
        >
            <BellRing size={18} className="mt-0.5 shrink-0 text-[hsl(var(--warning-foreground))] sm:mt-0" />
            <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-[hsl(var(--foreground))]">{copy[state].title}</p>
                <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">{copy[state].body}</p>
                {state === 'ask' && (
                    <Button
                        size="sm"
                        className="mt-2 h-8 bg-[hsl(var(--brand))] px-3 text-xs hover:bg-[hsl(var(--brand-hover))]"
                        // Must run inside the tap: an iPhone only shows the
                        // permission dialog from a direct user action.
                        onClick={() => window.dispatchEvent(new CustomEvent('trigger-push-subscribe'))}
                    >
                        Turn on notifications
                    </Button>
                )}
            </div>
            <button
                type="button"
                onClick={snooze}
                aria-label="Not now"
                title="Not now"
                className="shrink-0 rounded-lg p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]"
            >
                <X size={16} />
            </button>
        </div>
    );
}
