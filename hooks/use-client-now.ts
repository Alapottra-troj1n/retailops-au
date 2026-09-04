"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

/**
 * The current time, but only once the component is running in the browser.
 *
 * `null` during server rendering and during hydration's first client render,
 * then a real Date — refreshed every `intervalMs`, and truncated to that
 * granularity so a render between ticks sees a stable value.
 *
 * WHY NOT `useState(() => new Date())`
 *   The server renders with ITS clock, the browser hydrates with its own, and
 *   React compares the two. Anything derived from "now" and put into markup —
 *   a "today" highlight class on a calendar row, the dates of this week's
 *   strip, a formatted time — differs whenever the two clocks disagree on the
 *   date. On a UTC host that is every morning in Australia until 10–11am, and
 *   the result is React's "attributes of the server rendered HTML didn't match
 *   the client properties" warning, after which it stops patching that tree.
 *
 *   useSyncExternalStore is the sanctioned shape for this: its server snapshot
 *   is what BOTH the server render and the hydrating client render use, so
 *   they agree (neither knows the time), and React re-renders with the real
 *   snapshot straight after hydration.
 */
export function useClientNow(intervalMs = 60_000): Date | null {
    const subscribe = useCallback(
        (onTick: () => void) => {
            const id = setInterval(onTick, intervalMs);
            return () => clearInterval(id);
        },
        [intervalMs]
    );

    // Bucketed so repeated calls between ticks return the same value; a
    // snapshot that changes on every call makes React re-render forever.
    const bucketMs = useSyncExternalStore(
        subscribe,
        () => Math.floor(Date.now() / intervalMs) * intervalMs,
        () => null
    );

    return useMemo(() => (bucketMs === null ? null : new Date(bucketMs)), [bucketMs]);
}
