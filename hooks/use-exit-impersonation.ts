"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";

/**
 * End an impersonation session and return the owner to their own dashboard.
 *
 * Shared rather than repeated because three surfaces now offer the way out —
 * the amber banner, the profile menu and the mobile drawer. An exit that
 * cleared the query cache in one of them but not the others would drop the
 * owner back on their own dashboard still looking at the impersonated user's
 * cached figures.
 */
export function useExitImpersonation() {
    const router = useRouter();
    const queryClient = useQueryClient();
    const [isExiting, setIsExiting] = useState(false);

    const exitImpersonation = async () => {
        setIsExiting(true);
        try {
            await fetch("/api/impersonate/stop", { method: "POST" });
        } catch {
            // Best effort. Leaving the impersonated view and dropping the cache
            // is the safer end state even when the call did not land, so the
            // finally block runs either way.
        } finally {
            queryClient.clear();
            router.push("/owner/dashboard");
            router.refresh();
        }
    };

    return { exitImpersonation, isExiting };
}
