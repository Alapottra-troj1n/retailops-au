"use client";

import React, { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import {
    Bell, X, ChevronLeft, Trash2, CheckCheck,
    ArrowLeftRight, CalendarClock, Megaphone, Umbrella, ShoppingCart, ClipboardCheck, Clock, Wallet,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { MessageViewer } from "@/components/messages/message-viewer";
import { KIND_META, kindFromEntityType } from "@/components/messages/kind-meta";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody } from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/use-confirm";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { useIsMobile } from "@/hooks/use-mobile";
import { createClient } from "@/lib/supabase/client";
import { getNotificationRoute, type UserRole } from "@/lib/notification-routes";
import { resolveNotificationLink } from "@/lib/notification-links";
import type { NotificationType } from "@/lib/notifications";

interface NotificationData {
    id: string;
    title: string;
    message: string;
    type: string;
    is_read: boolean;
    created_at: string;
    entity_id: string | null;
    entity_type?: string | null;
    link_url?: string | null;
}

/** An icon for the kind of notification, so a list can be scanned at a glance. */
function iconFor(type: string, entityType?: string | null) {
    const t = type.toUpperCase();
    if (t === "STAFF_MESSAGE") {
        const kind = kindFromEntityType(entityType);
        return kind ? KIND_META[kind].icon : Megaphone;
    }
    if (t.includes("SWAP") || t.includes("TRANSFER") || t.includes("POOL")) return ArrowLeftRight;
    if (t.includes("LEAVE")) return Umbrella;
    if (t.includes("ORDER")) return ShoppingCart;
    if (t.includes("CHECKLIST") || t.includes("COMPLIANCE") || t.includes("TASK")) return ClipboardCheck;
    if (t.includes("TIMESHEET") || t.includes("CLOCK") || t.includes("ATTENDANCE")) return Clock;
    if (t.includes("PAY")) return Wallet;
    if (t.includes("SHIFT") || t.includes("ROSTER") || t.includes("AVAILAB")) return CalendarClock;
    return Bell;
}

/**
 * notifications.created_at is `timestamp without time zone` filled by the
 * database's now(), i.e. UTC with no marker. `new Date()` would read it as the
 * viewer's local time and be off by their UTC offset, so mark it as UTC.
 */
function parseCreatedAt(value: string): Date {
    const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value);
    return new Date(hasZone ? value : `${value.replace(" ", "T")}Z`);
}

/** "Just now", "5m ago", "3h ago", "Yesterday", else "3 Sep". */
function relativeTime(iso: string): string {
    const then = parseCreatedAt(iso);
    const mins = Math.round((Date.now() - then.getTime()) / 60000);
    if (mins < 1) return "Just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    if (hours < 48) return "Yesterday";
    return then.toLocaleDateString([], { day: "numeric", month: "short" });
}

export function NotificationBell() {
    const { user } = useAuth();
    const [open, setOpen] = useState(false);
    const [filter, setFilter] = useState<"all" | "unread">("all");
    const [expandedId, setExpandedId] = useState<string | null>(null);
    // Phone: the notification whose full text is open in the bottom sheet.
    const [selected, setSelected] = useState<NotificationData | null>(null);
    // A staff message open in the viewer (from the bell, or a push link's ?message=<id>).
    const [viewingMessageId, setViewingMessageId] = useState<string | null>(null);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const bellRef = useRef<HTMLButtonElement>(null);
    const [confirm, confirmDialog] = useConfirm();
    // While "Clear read" is being confirmed, a tap or Escape in that dialog
    // must not also close the notifications panel behind it.
    const confirmingRef = useRef(false);
    const queryClient = useQueryClient();
    const router = useRouter();
    const pathname = usePathname();
    const isPhone = useIsMobile();
    const reduceMotion = useReducedMotion();

    // Fetch Notifications
    const { data: notifications = [] } = useQuery<NotificationData[]>({
        queryKey: ["notifications", user?.user_id],
        queryFn: async () => {
            const res = await fetch("/api/notifications?limit=20");
            if (!res.ok) throw new Error("Network response was not ok");
            const result = await res.json();
            return result.data || [];
        },
        enabled: !!user,
    });

    // Real-time listener for notifications
    useEffect(() => {
        if (!user) return;
        const supabase = createClient();
        const channel = supabase
            .channel('notifications-realtime')
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'notifications',
                    filter: `user_id=eq.${user.user_id}`
                },
                () => {
                    queryClient.invalidateQueries({ queryKey: ["notifications", user.user_id] });
                }
            )
            .subscribe();

        return () => {
            supabase.removeChannel(channel);
        };
    }, [user, queryClient]);

    const unreadCount = notifications.filter(n => !n.is_read).length;

    // Close when clicking outside (desktop dropdown only — the phone panel
    // covers the screen and has its own back button).
    useEffect(() => {
        if (isPhone) return;
        function handleClickOutside(e: MouseEvent) {
            if (confirmingRef.current) return;
            if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
                setOpen(false);
            }
        }
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, [isPhone]);

    // Close on navigation, and with Escape.
    const [lastPath, setLastPath] = useState(pathname);
    if (pathname !== lastPath) {
        setLastPath(pathname);
        setOpen(false);
    }
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !selected && !confirmingRef.current) setOpen(false); };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [open, selected]);

    // The phone panel is full screen: stop the page behind it scrolling, and
    // hand focus back to the bell when it closes.
    useEffect(() => {
        if (!open || !isPhone) return;
        const previous = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        const bell = bellRef.current;
        return () => {
            document.body.style.overflow = previous;
            bell?.focus();
        };
    }, [open, isPhone]);


    // A push notification for a staff message opens `<dashboard>?message=<id>`:
    // show it on arrival, then drop the parameter so a refresh does not reopen it.
    // Read from window rather than useSearchParams, which would force every
    // statically rendered page that shows the bell into a Suspense boundary.
    useEffect(() => {
        if (!user) return;
        const params = new URLSearchParams(window.location.search);
        const id = params.get("message");
        if (!id) return;
        params.delete("message");
        const rest = params.toString();
        // Deferred a tick: the URL is outside React, so this is syncing from it.
        const t = setTimeout(() => {
            setViewingMessageId(id);
            router.replace(`${window.location.pathname}${rest ? `?${rest}` : ""}`, { scroll: false });
        }, 0);
        return () => clearTimeout(t);
    }, [pathname, user, router]);

    // Mutation to mark as read
    const markAsReadMutation = useMutation({
        mutationFn: async (ids?: string[]) => {
            const res = await fetch("/api/notifications/read", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ notification_ids: ids }),
            });
            if (!res.ok) throw new Error("Failed to mark as read");
        },
        onMutate: async (ids) => {
            await queryClient.cancelQueries({ queryKey: ["notifications", user?.user_id] });
            const previousNotifications = queryClient.getQueryData<NotificationData[]>(["notifications", user?.user_id]);

            if (previousNotifications) {
                queryClient.setQueryData<NotificationData[]>(["notifications", user?.user_id], (old) => {
                    if (!old) return [];
                    return old.map(n => {
                        if (!ids || ids.includes(n.id)) {
                            return { ...n, is_read: true };
                        }
                        return n;
                    });
                });
            }

            return { previousNotifications };
        },
        onError: (err, ids, context) => {
            if (context?.previousNotifications) {
                queryClient.setQueryData(["notifications", user?.user_id], context.previousNotifications);
            }
        },
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: ["notifications", user?.user_id] });
        }
    });

    // Mutation to delete notifications
    const deleteReadMutation = useMutation({
        mutationFn: async (id?: string) => {
            const url = id ? `/api/notifications?id=${id}` : "/api/notifications";
            const res = await fetch(url, {
                method: "DELETE",
            });
            if (!res.ok) throw new Error("Failed to delete notifications");
        },
        onMutate: async (id) => {
            await queryClient.cancelQueries({ queryKey: ["notifications", user?.user_id] });
            const previousNotifications = queryClient.getQueryData<NotificationData[]>(["notifications", user?.user_id]);

            if (previousNotifications) {
                queryClient.setQueryData<NotificationData[]>(["notifications", user?.user_id], (old) => {
                    if (!old) return [];
                    if (id) {
                        return old.filter(n => n.id !== id);
                    }
                    return old.filter(n => !n.is_read);
                });
            }

            return { previousNotifications };
        },
        onError: (err, variables, context) => {
            if (context?.previousNotifications) {
                queryClient.setQueryData(["notifications", user?.user_id], context.previousNotifications);
            }
        },
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: ["notifications", user?.user_id] });
        }
    });

    const handleMarkAllRead = (e: React.MouseEvent) => {
        e.stopPropagation();
        markAsReadMutation.mutate(undefined);
    };

    const handleDeleteRead = async (e: React.MouseEvent) => {
        e.stopPropagation();
        const readCount = notifications.filter(n => n.is_read).length;
        confirmingRef.current = true;
        const ok = await confirm({
            title: "Clear read notifications?",
            description: `${readCount} read ${readCount === 1 ? "notification" : "notifications"} will be removed from your list. This cannot be undone.`,
            confirmLabel: "Clear notifications",
            variant: "warning",
        });
        // Let the closing tap or keypress finish (pointerdown, mousedown, click)
        // before the panel listens again.
        setTimeout(() => { confirmingRef.current = false; }, 300);
        if (!ok) return;
        deleteReadMutation.mutate(undefined);
    };

    const handleDeleteOne = (e: React.MouseEvent, id: string) => {
        e.stopPropagation();
        deleteReadMutation.mutate(id);
    };

    /** The page this notification leads to for THIS reader, or null. */
    const routeFor = (n: NotificationData): string | null => {
        // Explicit link_url first, then the per-type route. Either way the link
        // is resolved to a page THIS reader's role actually has (ROSTER_AUDIT
        // 9.21): swapping the first segment for the role produced /owner/shifts
        // and /supervisor/shifts, which do not exist.
        if (n.link_url) return resolveNotificationLink(n.link_url, user?.role);
        if (!user?.role) return null;
        const route = getNotificationRoute(n.type as NotificationType, n.entity_id, user.role as UserRole);
        return route ? resolveNotificationLink(route, user.role) : null;
    };

    /** A staff message always opens in the message viewer (read + acknowledge). */
    const openStaffMessage = (n: NotificationData) => {
        if (n.type !== "STAFF_MESSAGE" || !n.entity_id) return false;
        if (!n.is_read) markAsReadMutation.mutate([n.id]);
        setOpen(false);
        setViewingMessageId(n.entity_id);
        return true;
    };

    const handleNotificationClick = (n: NotificationData) => {
        if (openStaffMessage(n)) return;
        if (!n.is_read) {
            markAsReadMutation.mutate([n.id]);
        }
        const route = routeFor(n);
        if (route) {
            setOpen(false);
            router.push(route);
            return;
        }
        // Nothing to open: show the whole message in place instead.
        setExpandedId(id => (id === n.id ? null : n.id));
    };

    /**
     * Phone: a notification that links somewhere goes straight there; one
     * that does not opens in a bottom sheet so the whole message can be read.
     */
    const openFromPanel = (n: NotificationData) => {
        if (openStaffMessage(n)) return;
        if (!n.is_read) markAsReadMutation.mutate([n.id]);
        const route = routeFor(n);
        if (route) goTo(route);
        else setSelected(n);
    };

    const goTo = (route: string) => {
        setSelected(null);
        setOpen(false);
        router.push(route);
    };

    const visible = filter === "unread" ? notifications.filter(n => !n.is_read) : notifications;

    const bell = (
        <button
            ref={bellRef}
            onClick={() => {
                if (!open) { setExpandedId(null); setFilter("all"); setSelected(null); }
                setOpen(!open);
            }}
            aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
            aria-expanded={open}
            aria-haspopup="dialog"
            className={cn(
                "relative flex h-9 w-9 items-center justify-center rounded-full text-[hsl(var(--muted-foreground))] transition-all duration-150 ring-offset-[hsl(var(--background))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] focus-visible:ring-offset-2",
                open ? "bg-[hsl(var(--muted))] text-[hsl(var(--foreground))]" : "hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]"
            )}
        >
            <Bell size={20} aria-hidden="true" />
            {unreadCount > 0 && (
                <span aria-hidden="true" className="absolute right-1 top-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-red-500 text-[10px] font-bold text-white shadow-sm">
                    {unreadCount > 99 ? '99+' : unreadCount}
                </span>
            )}
        </button>
    );

    // ── Phone: a full-screen panel of cards ──────────────────────────────────
    // Rendered into <body>: the top bar uses backdrop-blur, which would make a
    // `fixed` child position against the 64px bar instead of the screen.
    const phonePanel = (
        <AnimatePresence>
            {open && (
                <motion.div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="notifications-panel-title"
                    initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 24 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 24 }}
                    transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                    className="fixed inset-0 z-90 flex flex-col bg-[hsl(var(--background))]"
                    style={{ paddingTop: "env(safe-area-inset-top)" }}
                >
                    {/* Header */}
                    <div className="flex h-14 shrink-0 items-center gap-1 border-b border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2">
                        <button
                            onClick={() => setOpen(false)}
                            aria-label="Close notifications"
                            autoFocus
                            className="flex h-11 w-11 items-center justify-center rounded-lg text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                        >
                            <ChevronLeft size={22} aria-hidden="true" />
                        </button>
                        <h2 id="notifications-panel-title" className="flex-1 text-lg font-semibold tracking-tight text-[hsl(var(--foreground))]">
                            Notifications
                        </h2>
                        {unreadCount > 0 && (
                            <button
                                onClick={handleMarkAllRead}
                                disabled={markAsReadMutation.isPending}
                                className="flex h-11 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-[hsl(var(--brand))] hover:bg-[hsl(var(--muted))] disabled:opacity-50"
                            >
                                <CheckCheck size={16} aria-hidden="true" />
                                Mark all read
                            </button>
                        )}
                    </div>

                    {/* Filter */}
                    <div className="shrink-0 px-4 pt-3">
                        <div role="tablist" aria-label="Filter notifications" className="grid grid-cols-2 gap-1 rounded-lg bg-[hsl(var(--muted))] p-1">
                            {([["all", `All (${notifications.length})`], ["unread", `Unread (${unreadCount})`]] as const).map(([key, label]) => (
                                <button
                                    key={key}
                                    role="tab"
                                    aria-selected={filter === key}
                                    onClick={() => setFilter(key)}
                                    className={cn(
                                        "h-9 rounded-md text-sm font-medium transition-colors",
                                        filter === key
                                            ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                            : "text-[hsl(var(--muted-foreground))]"
                                    )}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Cards */}
                    <div
                        className="flex-1 overflow-y-auto overscroll-contain px-4 pt-3"
                        style={{ paddingBottom: "calc(24px + env(safe-area-inset-bottom))" }}
                    >
                        {visible.length === 0 ? (
                            <div className="flex flex-col items-center justify-center gap-3 px-6 py-20 text-center">
                                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[hsl(var(--muted))]">
                                    <Bell className="h-7 w-7 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                </div>
                                <p className="text-base font-semibold text-[hsl(var(--foreground))]">
                                    {filter === "unread" ? "You're all caught up" : "No notifications yet"}
                                </p>
                                <p className="text-sm text-[hsl(var(--muted-foreground))]">
                                    {filter === "unread"
                                        ? "Nothing new since you last looked."
                                        : "Shift changes, swap requests and approvals will show up here."}
                                </p>
                            </div>
                        ) : (
                            <ul className="flex flex-col gap-2.5">
                                {visible.map((n) => {
                                    const Icon = iconFor(n.type, n.entity_type);
                                    return (
                                        <li key={n.id} className="relative">
                                            <button
                                                onClick={() => openFromPanel(n)}
                                                aria-haspopup={routeFor(n) ? undefined : "dialog"}
                                                className={cn(
                                                    "flex w-full items-start gap-3 rounded-xl border bg-[hsl(var(--card))] p-3.5 pr-12 text-left transition-colors active:bg-[hsl(var(--muted))]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                                                    n.is_read
                                                        ? "border-[hsl(var(--border))]"
                                                        : "border-[hsl(var(--brand))]/30 bg-[hsl(var(--brand))]/4"
                                                )}
                                            >
                                                <span className={cn(
                                                    "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full",
                                                    n.is_read
                                                        ? "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
                                                        : "bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))]"
                                                )}>
                                                    <Icon size={18} aria-hidden="true" />
                                                </span>
                                                <span className="min-w-0 flex-1">
                                                    <span className="flex items-center gap-2">
                                                        {!n.is_read && (
                                                            <span className="h-2 w-2 shrink-0 rounded-full bg-[hsl(var(--brand))]">
                                                                <span className="sr-only">Unread</span>
                                                            </span>
                                                        )}
                                                        <span className={cn(
                                                            "text-base leading-snug text-[hsl(var(--foreground))]",
                                                            n.is_read ? "font-medium" : "font-semibold"
                                                        )}>
                                                            {n.title}
                                                        </span>
                                                    </span>
                                                    <span className="mt-1 text-sm leading-relaxed text-[hsl(var(--muted-foreground))] line-clamp-2">
                                                        {n.message}
                                                    </span>
                                                    <span className="mt-2 flex items-center gap-1 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                                                        <time dateTime={n.created_at}>{relativeTime(n.created_at)}</time>
                                                    </span>
                                                </span>
                                            </button>
                                            {/* Always visible: a phone has no hover to reveal it. */}
                                            <button
                                                onClick={(e) => handleDeleteOne(e, n.id)}
                                                aria-label={`Delete notification: ${n.title}`}
                                                className="absolute right-1.5 top-1.5 flex h-10 w-10 items-center justify-center rounded-lg text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--destructive))]/10 hover:text-[hsl(var(--destructive))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                                            >
                                                <Trash2 size={16} aria-hidden="true" />
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}

                        {notifications.some(n => n.is_read) && visible.length > 0 && (
                            <button
                                onClick={handleDeleteRead}
                                disabled={deleteReadMutation.isPending}
                                className="mx-auto mt-5 flex h-11 items-center gap-2 rounded-lg px-4 text-sm font-medium text-[hsl(var(--destructive))] hover:bg-[hsl(var(--destructive))]/10 disabled:opacity-50"
                            >
                                <Trash2 size={16} aria-hidden="true" />
                                Clear read notifications
                            </button>
                        )}
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    );

    return (
        <div ref={dropdownRef} className="relative">
            {bell}
            <MessageViewer messageId={viewingMessageId} onClose={() => setViewingMessageId(null)} />
            {confirmDialog}

            {isPhone ? (
                <>
                    {createPortal(phonePanel, document.body)}

                    {/* Phone: a tapped notification opens here, as the usual bottom sheet. */}
                    <Dialog open={!!selected} onOpenChange={(v) => { if (!v) setSelected(null); }}>
                        <DialogContent variant="sheet" className="sm:max-w-lg">
                            {selected && (() => {
                                const Icon = iconFor(selected.type);
                                return (
                                    <>
                                        <DialogHeader>
                                            <div className="flex items-start gap-3">
                                                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))]">
                                                    <Icon size={18} aria-hidden="true" />
                                                </span>
                                                <div className="min-w-0">
                                                    <DialogTitle className="leading-snug">{selected.title}</DialogTitle>
                                                    <DialogDescription className="mt-1 text-xs">
                                                        {parseCreatedAt(selected.created_at).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                                                        {" · "}
                                                        {relativeTime(selected.created_at)}
                                                    </DialogDescription>
                                                </div>
                                            </div>
                                        </DialogHeader>
                                        <DialogBody style={{ paddingBottom: "calc(24px + env(safe-area-inset-bottom))" }}>
                                            <p className="whitespace-pre-line text-sm leading-relaxed text-[hsl(var(--foreground))]">
                                                {selected.message || "No further details."}
                                            </p>
                                        </DialogBody>
                                    </>
                                );
                            })()}
                        </DialogContent>
                    </Dialog>
                </>
            ) : (
            <AnimatePresence>
                {open && (
                    <motion.div
                        initial={{ opacity: 0, y: -4, scale: 0.97 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -4, scale: 0.97 }}
                        transition={{ duration: 0.15, ease: [0.4, 0, 0.2, 1] }}
                        className="absolute right-0 top-full w-80 overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-xl shadow-black/10 origin-top-right z-150"
                    >
                        {/* Header */}
                        <div className="flex items-center justify-between border-b border-[hsl(var(--border))] px-4 py-3">
                            <h3 className="font-semibold text-[hsl(var(--foreground))]">Notifications</h3>
                            <div className="flex items-center gap-3">
                                {unreadCount > 0 && (
                                    <button
                                        onClick={handleMarkAllRead}
                                        className="text-[10px] uppercase font-bold text-[hsl(var(--brand))] hover:opacity-80 transition-opacity cursor-pointer"
                                        disabled={markAsReadMutation.isPending}
                                    >
                                        Mark all read
                                    </button>
                                )}
                                {notifications.some(n => n.is_read) && (
                                    <button
                                        onClick={handleDeleteRead}
                                        className="text-[10px] uppercase font-bold text-red-500 hover:opacity-80 transition-opacity cursor-pointer"
                                        disabled={deleteReadMutation.isPending}
                                    >
                                        Clear read
                                    </button>
                                )}
                            </div>
                        </div>

                        {/* List */}
                        <div className="max-h-[310px] overflow-y-auto">
                            {notifications.length === 0 ? (
                                <div className="flex flex-col items-center justify-center space-y-2 px-4 py-8 text-center">
                                    <Bell className="h-8 w-8 text-[hsl(var(--muted-foreground))]/50" />
                                    <p className="text-sm text-[hsl(var(--muted-foreground))]">You have no notifications.</p>
                                </div>
                            ) : (
                                <div className="flex flex-col">
                                    {notifications.map((notification) => (
                                        <div
                                            key={notification.id}
                                            onClick={() => handleNotificationClick(notification)}
                                            className={cn(
                                                "group relative cursor-pointer border-b border-[hsl(var(--border))]/50 px-4 py-3 last:border-0 hover:bg-[hsl(var(--muted))]/50 transition-colors",
                                                !notification.is_read ? "bg-[hsl(var(--muted))]/30" : "opacity-75"
                                            )}
                                        >
                                            <button
                                                onClick={(e) => handleDeleteOne(e, notification.id)}
                                                className="absolute top-2 right-2 p-1 rounded-md text-[hsl(var(--muted-foreground))] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[hsl(var(--destructive))]/10 hover:text-[hsl(var(--destructive))] transition-all z-10"
                                                title="Delete notification"
                                                aria-label={`Delete notification: ${notification.title}`}
                                            >
                                                <X size={14} />
                                            </button>
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="min-w-0 flex-1">
                                                    <div className="flex items-start justify-between gap-4 mb-0.5">
                                                        <p className={cn(
                                                            "text-sm pr-4",
                                                            !notification.is_read ? "font-semibold text-[hsl(var(--foreground))]" : "font-medium text-[hsl(var(--foreground))]"
                                                        )}>
                                                            {notification.title}
                                                        </p>
                                                        <span className="text-[10px] text-[hsl(var(--muted-foreground))] whitespace-nowrap pt-0.5">
                                                            {parseCreatedAt(notification.created_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true })}
                                                        </span>
                                                    </div>
                                                    <p className={cn(
                                                        "text-xs text-[hsl(var(--muted-foreground))]",
                                                        expandedId !== notification.id && "line-clamp-2"
                                                    )}>
                                                        {notification.message}
                                                    </p>
                                                </div>
                                                {!notification.is_read && (
                                                    <div className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[hsl(var(--brand))]" />
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
            )}
        </div>
    );
}
