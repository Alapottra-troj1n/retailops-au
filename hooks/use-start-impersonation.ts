"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiPost } from "@/lib/api-client";

/**
 * Turn a raw impersonation error into something an owner can act on.
 */
function friendlyImpersonationError(rawError: string): string {
    if (rawError.includes("Cannot read properties of undefined") || rawError.includes("target_name")) {
        return "We couldn't load the employee's profile details. Please try again, or refresh the page.";
    }
    if (rawError.includes("foreign key not found") || rawError.includes("foreign key constraint")) {
        return "This employee is missing some required account information or is no longer linked to your business. Please contact support if this continues.";
    }
    if (rawError.includes("User not found in your business")) {
        return "This employee cannot be found in your business directory, or has not accepted their invite yet.";
    }
    if (rawError.includes("You cannot impersonate yourself")) {
        return "You cannot impersonate your own account.";
    }
    if (rawError.includes("Cannot impersonate this role")) {
        return "Impersonation is only available for staff and managers.";
    }
    if (rawError.includes("Unauthorized")) {
        return "Your session is invalid or has expired. Please refresh the page and try again.";
    }
    return "Unable to start impersonation at this time. Please try again later, or contact support if the problem persists.";
}

/**
 * Start an impersonation session and send the owner to the target's landing page.
 *
 * Shared by the Employees list and the profile-menu picker, the counterpart
 * of useExitImpersonation. Both entry points must flush the owner's cached
 * queries before navigating, or the impersonated view would briefly render
 * the owner's own figures.
 *
 * Resolves true when the session started, false when it failed (a toast has
 * already been shown in that case).
 */
export function useStartImpersonation() {
    const router = useRouter();
    const queryClient = useQueryClient();
    const [isStarting, setIsStarting] = useState(false);

    const startImpersonation = async (targetUserId: string): Promise<boolean> => {
        setIsStarting(true);
        try {
            const res = await apiPost<{ redirectTo: string; target_name: string; target_role: string }>(
                "/impersonate/start",
                { target_user_id: targetUserId }
            );

            if (!res || !res.redirectTo) {
                throw new Error("Invalid response format");
            }

            toast.success(`Now viewing as ${res.target_name}`);
            queryClient.clear();
            router.push(res.redirectTo);
            return true;
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err ?? "");
            toast.error(friendlyImpersonationError(message));
            return false;
        } finally {
            setIsStarting(false);
        }
    };

    return { startImpersonation, isStarting };
}
