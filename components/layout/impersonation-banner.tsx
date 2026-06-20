"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { Eye, X, LogOut, AlertTriangle } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";

/**
 * ImpersonationBanner
 *
 * Renders a persistent amber banner when the owner is impersonating another
 * user. Provides a clear "Exit Impersonation" button and a tooltip explaining
 * that write actions are blocked during the session.
 */
export function ImpersonationBanner() {
    const { user } = useAuth();
    const router = useRouter();
    const queryClient = useQueryClient();
    const [isExiting, setIsExiting] = useState(false);
    const [showTooltip, setShowTooltip] = useState(false);

    // Only render if we're in an impersonation session
    if (!user?.is_impersonating || !user.real_owner) return null;

    const targetName = `${user.first_name} ${user.last_name}`.trim();
    const ownerName = `${user.real_owner.first_name} ${user.real_owner.last_name}`.trim();
    const roleLabel =
        user.role === "manager"
            ? "Manager"
            : user.role === "supervisor"
            ? "Supervisor"
            : "Employee";

    const handleExit = async () => {
        setIsExiting(true);
        try {
            await fetch("/api/impersonate/stop", { method: "POST" });
        } catch {
            // best-effort
        } finally {
            // Flush all cached query data so owner doesn't see stale impersonated data
            queryClient.clear();
            router.push("/owner/dashboard");
            router.refresh();
        }
    };

    return (
        <AnimatePresence>
            <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                className="overflow-hidden"
            >
                <div
                    className={cn(
                        "relative flex items-center justify-between gap-3 px-4 py-2.5",
                        "bg-amber-500/10 border-b border-amber-500/30",
                        "backdrop-blur-sm"
                    )}
                >
                    {/* Animated left accent line */}
                    <div className="absolute left-0 top-0 bottom-0 w-1 bg-amber-500" />

                    {/* Left: icon + info */}
                    <div className="flex items-center gap-3 min-w-0 pl-2">
                        {/* Icon badge */}
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-amber-500/20 ring-1 ring-amber-500/40">
                            <Eye size={13} className="text-amber-600 dark:text-amber-400" />
                        </div>

                        {/* Text */}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                            <span className="text-xs font-bold text-amber-700 dark:text-amber-300 whitespace-nowrap">
                                Impersonating
                            </span>
                            <span className="text-xs font-semibold text-amber-900 dark:text-amber-100 truncate">
                                {targetName}
                            </span>
                            <span className="hidden sm:inline text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400 bg-amber-500/15 px-1.5 py-0.5 rounded border border-amber-500/20">
                                {roleLabel}
                            </span>
                            <span className="hidden md:inline text-[11px] text-amber-600/70 dark:text-amber-400/70">
                                · Signed in as{" "}
                                <span className="font-semibold">{ownerName}</span>
                            </span>
                        </div>
                    </div>

                    {/* Right: write-blocked warning + exit button */}
                    <div className="flex items-center gap-2 shrink-0">
                        {/* Write-blocked tooltip */}
                        <div className="relative hidden sm:block">
                            <button
                                onMouseEnter={() => setShowTooltip(true)}
                                onMouseLeave={() => setShowTooltip(false)}
                                onFocus={() => setShowTooltip(true)}
                                onBlur={() => setShowTooltip(false)}
                                className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/20 px-2.5 py-1 rounded-full transition-colors"
                                aria-label="Write actions are blocked during impersonation"
                            >
                                <AlertTriangle size={11} />
                                Read-only
                            </button>
                            <AnimatePresence>
                                {showTooltip && (
                                    <motion.div
                                        initial={{ opacity: 0, y: 4, scale: 0.95 }}
                                        animate={{ opacity: 1, y: 0, scale: 1 }}
                                        exit={{ opacity: 0, y: 4, scale: 0.95 }}
                                        transition={{ duration: 0.12 }}
                                        className="absolute right-0 top-full mt-2 z-50 w-64 rounded-lg border border-amber-200 bg-white dark:bg-zinc-900 dark:border-amber-800/40 p-3 shadow-xl text-xs text-zinc-700 dark:text-zinc-300"
                                    >
                                        <p className="font-semibold text-amber-700 dark:text-amber-400 mb-1">
                                            Read-only mode active
                                        </p>
                                        <p>
                                            Write actions (approvals, edits, submissions) are blocked
                                            while impersonating. Exit impersonation to act in your
                                            owner role.
                                        </p>
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>

                        {/* Exit button */}
                        <button
                            onClick={handleExit}
                            disabled={isExiting}
                            className={cn(
                                "flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-full transition-all",
                                "bg-amber-500 hover:bg-amber-600 text-white shadow-sm shadow-amber-500/30",
                                "disabled:opacity-60 disabled:cursor-not-allowed",
                                "active:scale-95"
                            )}
                            id="exit-impersonation-btn"
                        >
                            {isExiting ? (
                                <>
                                    <span className="h-3 w-3 border-2 border-white/50 border-t-white rounded-full animate-spin" />
                                    Exiting…
                                </>
                            ) : (
                                <>
                                    <LogOut size={12} />
                                    <span className="hidden sm:inline">Exit Impersonation</span>
                                    <span className="sm:hidden">Exit</span>
                                </>
                            )}
                        </button>
                    </div>
                </div>
            </motion.div>
        </AnimatePresence>
    );
}
