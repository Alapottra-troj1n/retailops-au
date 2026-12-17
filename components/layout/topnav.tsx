"use client";

import React, { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { User, Settings, Clock, LogOut, Eye, UserCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/use-auth";
import { useExitImpersonation } from "@/hooks/use-exit-impersonation";
import { NotificationBell } from "@/components/ui/notification-bell";
import { ImpersonatePickerDialog } from "./impersonate-picker-dialog";
import { motion, AnimatePresence } from "framer-motion";
import { releasePushSubscription } from "@/components/push-notification-manager";

function BusinessClock() {
    const { user } = useAuth();
    const [timeStr, setTimeStr] = useState<string>("");
    const [dateStr, setDateStr] = useState<string>("");
    const [tzLabel, setTzLabel] = useState<string>("");
    const [mounted, setMounted] = useState(false);
    const timezone = user?.business?.timezone || "Australia/Sydney";

    // Memoize formatters — creating Intl.DateTimeFormat is expensive; only recreate on timezone change
    const formatters = React.useMemo(() => ({
        time: new Intl.DateTimeFormat("en-AU", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: timezone }),
        date: new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: timezone }),
        tz: new Intl.DateTimeFormat("en-AU", { timeZoneName: "short", timeZone: timezone }),
    }), [timezone]);

    useEffect(() => {
        setMounted(true);

        const updateClock = () => {
            const now = new Date();
            try {
                setTimeStr(formatters.time.format(now));
                setDateStr(formatters.date.format(now));

                const tzParts = formatters.tz.formatToParts(now);
                const tzName = tzParts.find((p) => p.type === "timeZoneName")?.value || "";
                setTzLabel(tzName);
            } catch (err) {
                console.error("Error formatting business clock:", err);
            }
        };

        updateClock();
        const intervalId = setInterval(updateClock, 1000);
        return () => clearInterval(intervalId);
    }, [formatters]);

    if (!mounted) {
        return (
            <div className="hidden sm:flex items-center gap-2 rounded-full border border-[hsl(var(--border))]/80 bg-[hsl(var(--muted))]/40 px-3 py-1.5 text-xs text-[hsl(var(--muted-foreground))]/80">
                <Clock size={13} className="animate-pulse" />
                <span className="h-4 w-28 bg-[hsl(var(--muted))] animate-pulse rounded" />
            </div>
        );
    }

    return (
        <div className="hidden sm:flex items-center gap-2 rounded-full border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-1.5 text-xs shadow-xs transition-all duration-300 hover:border-[hsl(var(--brand))]/30 hover:shadow-sm">
            {/* Live pulsing dot indicator */}
            <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[hsl(var(--success))] opacity-75 animate-duration-1000"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-[hsl(var(--success))]"></span>
            </span>
            <Clock size={13} className="text-[hsl(var(--muted-foreground))]" />
            <div className="flex items-center gap-1.5 font-medium select-none">
                <span className="text-[hsl(var(--muted-foreground))] hidden md:inline">{dateStr}</span>
                <span className="text-[hsl(var(--border))] hidden md:inline">•</span>
                <span className="font-mono text-[hsl(var(--foreground))] font-semibold">{timeStr}</span>
                {tzLabel && (
                    <span className="text-[10px] font-bold text-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))] px-1.5 py-0.5 rounded border border-[hsl(var(--border))] uppercase tracking-wider">
                        {tzLabel}
                    </span>
                )}
            </div>
        </div>
    );
}

export function TopNav() {
    const router = useRouter();
    const queryClient = useQueryClient();
    const { user, fullName, initials, isLoading } = useAuth();
    const { exitImpersonation, isExiting } = useExitImpersonation();
    const [profileOpen, setProfileOpen] = useState(false);
    const [impersonatePickerOpen, setImpersonatePickerOpen] = useState(false);
    const dropdownRef = useRef<HTMLDivElement>(null);

    const isImpersonating = !!user?.is_impersonating;

    // Close dropdown when clicking outside
    useEffect(() => {
        function handleClickOutside(e: MouseEvent) {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
                setProfileOpen(false);
            }
        }
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    const handleProfileClick = () => {
        setProfileOpen(false);
        router.push("/profile");
    };

    /**
     * Settings was removed from the sidebar, so this dropdown is now the only
     * way in. It previously navigated for owners only, which would have left
     * managers with no route to /manager/settings at all.
     *
     * Only owner and manager have a settings page — supervisors, employees and
     * custom roles do not, which is why the entry is hidden for them below.
     * `settings` is marked ownerOnly in lib/permissions/modules.ts precisely so
     * it can never be granted to a custom role: it contains the Roles screen,
     * and a role that can edit roles can grant itself anything.
     */
    const canOpenSettings = user?.role === "owner" || user?.role === "manager";

    const handleSettingsClick = () => {
        setProfileOpen(false);
        if (canOpenSettings) {
            router.push(`/${user!.role}/settings`);
        }
    };

    /**
     * Only a real owner, not already impersonating, can start a session.
     * The API enforces the same rule (requireRole('owner')); hiding the entry
     * here just avoids offering something that would be refused.
     */
    const canImpersonate = user?.role === "owner" && !isImpersonating;

    const handleImpersonateClick = () => {
        setProfileOpen(false);
        setImpersonatePickerOpen(true);
    };

    /**
     * Clear every cached query before leaving, so the next person to sign in on
     * this machine never sees the previous one's profile or figures flash up.
     * The cache is cleared even when the API call fails — a failed logout must
     * not leave the old user's data sitting in memory.
     */
    const handleLogout = async () => {
        setProfileOpen(false);
        try {
            // Stop this device getting the leaving person's pushes.
            await releasePushSubscription();
            await fetch("/api/auth/logout", { method: "POST" });
        } catch (err) {
            console.error("Logout failed:", err);
        } finally {
            queryClient.clear();
            // A full load, not router.push: the router remembers signed-in
            // redirects (e.g. "/" → dashboard) that would replay after logout.
            window.location.assign("/login");
        }
    };

    return (
        <header className="sticky top-0 z-50 flex h-16 items-center justify-between border-b border-[hsl(var(--border))] bg-[hsl(var(--card))]/80 px-6 backdrop-blur-md">
            {/* The sidebar collapse toggle is not here — it sits at the foot of
                the sidebar itself (sidebar.tsx). */}

            {/* Left — Business Brand (mobile only) */}
            <div className="flex items-center lg:hidden">
                <span className="text-sm font-bold tracking-tight text-[hsl(var(--foreground))]">
                    {user?.business?.business_name || "RetailOps AU"}
                </span>
            </div>

            {/* Right — Notifications + Profile */}
            <div className="flex items-center gap-3 ml-auto">
                <BusinessClock />
                <NotificationBell />
                {/* User Profile Dropdown */}
                <div ref={dropdownRef} className="relative">
                    <button
                        onClick={() => setProfileOpen(!profileOpen)}
                        className={cn(
                            "flex items-center justify-center rounded-full transition-all duration-150 ring-offset-[hsl(var(--background))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] focus-visible:ring-offset-2",
                            profileOpen ? "ring-2 ring-[hsl(var(--brand))]" : "hover:opacity-80"
                        )}
                        title="Profile Menu"
                    >
                        {/* Avatar Only */}
                        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-linear-to-br from-[hsl(var(--brand))] to-[hsl(var(--brand-dark,var(--brand)))] text-white text-[10px] sm:text-xs font-bold uppercase shadow-sm">
                            {isLoading ? "…" : initials}
                        </div>
                    </button>

                    {/* Dropdown Menu */}
                    <AnimatePresence>
                        {profileOpen && (
                            <motion.div
                                initial={{ opacity: 0, y: -4, scale: 0.97 }}
                                animate={{ opacity: 1, y: 0, scale: 1 }}
                                exit={{ opacity: 0, y: -4, scale: 0.97 }}
                                transition={{ duration: 0.15, ease: [0.4, 0, 0.2, 1] }}
                                className="absolute right-0 top-full mt-2 w-64 overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-xl shadow-black/10 z-150"
                            >
                                {/* User Info Header */}
                                <div className="border-b border-[hsl(var(--border))] px-4 py-3">
                                    <div className="flex items-center gap-3">
                                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-linear-to-br from-[hsl(var(--brand))] to-[hsl(var(--brand-dark,var(--brand)))] text-white text-sm font-bold uppercase">
                                            {initials}
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <p className="truncate text-sm font-semibold text-[hsl(var(--foreground))]">
                                                {fullName || "User"}
                                            </p>
                                            <p className="truncate text-xs text-[hsl(var(--muted-foreground))]">
                                                {user?.email || ""}
                                            </p>
                                        </div>
                                    </div>
                                </div>

                                {/* Menu Items */}
                                <div className="py-1.5">
                                    <button
                                        onClick={handleProfileClick}
                                        className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))] transition-colors"
                                    >
                                        <User size={16} className="text-[hsl(var(--muted-foreground))]" />
                                        <span>My Profile</span>
                                    </button>

                                    {canOpenSettings && (
                                        <button
                                            onClick={handleSettingsClick}
                                            className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))] transition-colors"
                                        >
                                            <Settings size={16} className="text-[hsl(var(--muted-foreground))]" />
                                            <span>Settings</span>
                                        </button>
                                    )}

                                    {canImpersonate && (
                                        <button
                                            onClick={handleImpersonateClick}
                                            className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-amber-600 hover:bg-amber-500/10 transition-colors dark:text-amber-400"
                                            id="profile-menu-impersonate-btn"
                                        >
                                            <UserCheck size={16} className="shrink-0" />
                                            <span>Impersonate User</span>
                                        </button>
                                    )}
                                </div>

                                {/*
                                  While impersonating this is Exit Impersonation
                                  rather than Sign Out, and deliberately not
                                  both. Signing out here would end the OWNER's
                                  session in order to leave a session that is not
                                  theirs — never the thing anyone meant by
                                  clicking it. The way out of impersonation is to
                                  stop impersonating, and Sign Out returns the
                                  moment they are back in their own role.
                                */}
                                <div className="border-t border-[hsl(var(--border))] py-1.5">
                                    {isImpersonating ? (
                                        <button
                                            onClick={exitImpersonation}
                                            disabled={isExiting}
                                            className="flex w-full items-center gap-3 px-4 py-2.5 text-sm font-medium text-amber-600 transition-colors hover:bg-amber-500/10 disabled:cursor-not-allowed disabled:opacity-60 dark:text-amber-400"
                                        >
                                            {isExiting ? (
                                                <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-amber-500/40 border-t-amber-500" />
                                            ) : (
                                                <Eye size={16} className="shrink-0" />
                                            )}
                                            <span>{isExiting ? "Exiting…" : "Exit Impersonation"}</span>
                                        </button>
                                    ) : (
                                        <button
                                            onClick={handleLogout}
                                            className="flex w-full items-center gap-3 px-4 py-2.5 text-sm font-medium text-red-500 transition-colors hover:bg-red-500/10 hover:text-red-600"
                                        >
                                            <LogOut size={16} className="shrink-0" />
                                            <span>Sign Out</span>
                                        </button>
                                    )}
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
            </div>

            {canImpersonate && (
                <ImpersonatePickerDialog
                    open={impersonatePickerOpen}
                    onOpenChange={setImpersonatePickerOpen}
                />
            )}
        </header>
    );
}
