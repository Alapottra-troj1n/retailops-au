"use client";

import { useEffect, useState } from "react";
import { Toaster } from "sonner";

/**
 * Where pop-up messages appear.
 *
 * Desktop uses the bottom-right corner: top-right sat over every page's header
 * action ("New message", "Add Shift") until a prompt was answered. On the phone layout (under 1024px, the
 * same breakpoint as the bottom app bar) they sit at the bottom, just above
 * that bar: at the top they covered the roster's week and day arrows, and the
 * "Enable Real-time Alerts" prompt stays until answered, so it blocked
 * navigation until the user dealt with it.
 */
const PHONE_QUERY = "(max-width: 1023px)";

export function AppToaster() {
    const [isPhone, setIsPhone] = useState(false);

    useEffect(() => {
        const mq = window.matchMedia(PHONE_QUERY);
        const update = () => setIsPhone(mq.matches);
        update();
        mq.addEventListener("change", update);
        return () => mq.removeEventListener("change", update);
    }, []);

    return (
        <Toaster
            position={isPhone ? "bottom-center" : "bottom-right"}
            richColors
            closeButton
            // Clear the bottom app bar (~64px + the phone's safe area).
            mobileOffset={{ bottom: "calc(76px + env(safe-area-inset-bottom))", left: "12px", right: "12px" }}
            offset={isPhone ? { bottom: "calc(76px + env(safe-area-inset-bottom))" } : undefined}
            toastOptions={{
                duration: 4000,
                style: {
                    fontFamily: 'var(--font-inter)',
                },
            }}
        />
    );
}
