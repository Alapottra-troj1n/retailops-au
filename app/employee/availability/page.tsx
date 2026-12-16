"use client";

import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, sheetHeaderClass,
} from "@/components/ui/dialog";
import { TIME_OPTIONS } from "@/components/ui/time-field";
import { apiGet, apiPost } from "@/lib/api-client";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/use-confirm";
import { ChevronLeft, ChevronRight, Check, X, Plus, Repeat, Clock, CalendarDays, Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useClientNow } from "@/hooks/use-client-now";
import { cn } from "@/lib/utils";

/*
 * My Availability — week by week, one form for every change.
 *
 * Structure pinned by the user: weeks rather than a grid of date cards, and a
 * single form with Available / Unavailable buttons of the same shape, a date,
 * an "All day" checkbox with start and end times, and a "Repeat" checkbox
 * with its options. The roster reads exactly what this writes: `is_available`
 * per date, plus `available_from` / `available_to` when hours were set.
 *
 * Available is the default state of every day and is never stored until the
 * employee says something about it — so the list is quiet by default and the
 * exceptions (days off, set hours) are what stand out.
 */

interface AvailabilityRecord {
    availability_id: string;
    date: string;
    is_available: boolean;
    available_from: string | null;
    available_to: string | null;
    reason: string | null;
}

type Status = "available" | "unavailable";
type Period = "weekly" | "fortnightly" | "monthly";

const PERIODS: { key: Period; label: string; noun: string }[] = [
    { key: "weekly", label: "Week", noun: "week" },
    { key: "fortnightly", label: "Fortnight", noun: "fortnight" },
    { key: "monthly", label: "Month", noun: "month" },
];
const PERIOD_STORAGE_KEY = "availability-period";
const DEFAULT_PERIOD: Period = "fortnightly";

// The remembered view, as a tiny external store: localStorage is the value,
// and setting it notifies every subscriber so the page re-renders.
const periodListeners = new Set<() => void>();
const isPeriod = (v: unknown): v is Period => v === "weekly" || v === "fortnightly" || v === "monthly";
function readStoredPeriod(): Period {
    try {
        const v = window.localStorage.getItem(PERIOD_STORAGE_KEY);
        return isPeriod(v) ? v : DEFAULT_PERIOD;
    } catch {
        return DEFAULT_PERIOD;
    }
}
function storePeriod(next: Period) {
    try { window.localStorage.setItem(PERIOD_STORAGE_KEY, next); } catch { /* private mode: not remembered */ }
    periodListeners.forEach((l) => l());
}
function subscribeToPeriod(listener: () => void) {
    periodListeners.add(listener);
    window.addEventListener("storage", listener);
    return () => {
        periodListeners.delete(listener);
        window.removeEventListener("storage", listener);
    };
}
const REPEAT_OPTIONS = [2, 4, 8, 12] as const;
const QUICK_REASONS = ["Uni", "Other job", "Family", "Appointment", "Sick", "Other"] as const;

// ── Local-date helpers (no UTC round trips: a date key is a calendar day) ──

const toKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const fromKey = (key: string) => {
    const [y, m, d] = key.split("-").map(Number);
    return new Date(y, m - 1, d);
};

const addDays = (key: string, n: number) => {
    const d = fromKey(key);
    d.setDate(d.getDate() + n);
    return toKey(d);
};

/** The Monday of the week holding `d`. */
const mondayOf = (d: Date) => {
    const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const day = copy.getDay();
    copy.setDate(copy.getDate() - day + (day === 0 ? -6 : 1));
    return copy;
};

const shortDate = (key: string) =>
    fromKey(key).toLocaleDateString("en-AU", { day: "numeric", month: "short" });

const hhmm = (t: string | null | undefined) => (t ? t.substring(0, 5) : "");

/**
 * Every date a form submission covers: the chosen day (or range), repeated
 * weekly when asked. Deduplicated and sorted; the API caps it at 120.
 */
function expandDates(input: {
    date: string; multiDay: boolean; endDate: string; repeat: boolean; repeatWeeks: number;
}): string[] {
    if (!input.date) return [];
    const base: string[] = [];
    const last = input.multiDay && input.endDate >= input.date ? input.endDate : input.date;
    for (let k = input.date; k <= last && base.length < 31; k = addDays(k, 1)) base.push(k);

    const weeks = input.repeat ? input.repeatWeeks : 1;
    const all = new Set<string>();
    for (let w = 0; w < weeks; w++) for (const k of base) all.add(addDays(k, 7 * w));
    return Array.from(all).sort();
}

/** The words the list shows for a day. */
function describe(record: AvailabilityRecord | undefined): { text: string; tone: "default" | "hours" | "off" } {
    if (!record) return { text: "Available · All day", tone: "default" };
    if (!record.is_available) {
        return { text: record.reason ? `Unavailable · ${record.reason}` : "Unavailable", tone: "off" };
    }
    if (record.available_from && record.available_to) {
        return { text: `Available · ${hhmm(record.available_from)} – ${hhmm(record.available_to)}`, tone: "hours" };
    }
    return { text: "Available · All day", tone: "default" };
}

// ── Page ──────────────────────────────────────────────────────────────────

export default function EmployeeAvailabilityPage() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const employeeId = user?.employee_id;

    // null on the server and during hydration, so the week strip is built in
    // the browser only — the day that is "today" differs between the two.
    const now = useClientNow(60_000);
    const todayKey = now ? toKey(now) : null;

    // Week, fortnight or month at a time. The choice is remembered on this
    // device. Read through useSyncExternalStore so the server render and the
    // hydrating render agree on the default, and the stored choice lands in
    // the very next render — no effect, no flash of the wrong view.
    const period = useSyncExternalStore(subscribeToPeriod, readStoredPeriod, () => DEFAULT_PERIOD);
    const [windowOffset, setWindowOffset] = useState(0);
    const [sheet, setSheet] = useState<{ date: string; record?: AvailabilityRecord } | null>(null);

    const choosePeriod = (next: Period) => {
        storePeriod(next);
        setWindowOffset(0);
    };

    /**
     * The weeks on screen. Weekly and fortnightly windows roll from this
     * week; the monthly window is the calendar month, padded to whole weeks so
     * every row is still a Monday-to-Sunday week.
     */
    const view = useMemo(() => {
        if (!now) return { weeks: [] as { monday: string; days: string[] }[], monthKey: null as string | null, title: "" };

        if (period === "monthly") {
            const first = new Date(now.getFullYear(), now.getMonth() + windowOffset, 1);
            const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
            const start = mondayOf(first);
            const weeks: { monday: string; days: string[] }[] = [];
            for (let d = new Date(start); d <= last; d.setDate(d.getDate() + 7)) {
                const monday = toKey(d);
                weeks.push({ monday, days: Array.from({ length: 7 }, (_, i) => addDays(monday, i)) });
            }
            return {
                weeks,
                monthKey: toKey(first).slice(0, 7),
                title: first.toLocaleDateString("en-AU", { month: "long", year: "numeric" }),
            };
        }

        const count = period === "weekly" ? 1 : 2;
        const start = mondayOf(now);
        start.setDate(start.getDate() + windowOffset * 7 * count);
        const weeks = Array.from({ length: count }, (_, w) => {
            const monday = toKey(new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7));
            return { monday, days: Array.from({ length: 7 }, (_, i) => addDays(monday, i)) };
        });
        const end = addDays(weeks[count - 1].monday, 6);
        return { weeks, monthKey: null, title: `${shortDate(weeks[0].monday)} – ${shortDate(end)}` };
    }, [now, period, windowOffset]);

    const { weeks, monthKey } = view;
    const thisMonday = now ? toKey(mondayOf(now)) : null;
    const rangeStart = weeks[0]?.monday ?? "";
    const rangeEnd = weeks.length ? addDays(weeks[weeks.length - 1].monday, 6) : "";

    const { data: availability = [], isLoading } = useQuery({
        queryKey: ["availability", employeeId, rangeStart, rangeEnd],
        queryFn: () => apiGet<AvailabilityRecord[]>("/availability", { employee_id: employeeId, from: rangeStart, to: rangeEnd }),
        enabled: !!employeeId && !!rangeStart,
        staleTime: 0,
        refetchOnWindowFocus: true,
    });

    const byDate = useMemo(() => {
        const map = new Map<string, AvailabilityRecord>();
        for (const r of availability) map.set(String(r.date).slice(0, 10), r);
        return map;
    }, [availability]);

    const saveMutation = useMutation({
        mutationFn: (payload: {
            dates: string[]; is_available: boolean; reason?: string | null;
            available_from?: string | null; available_to?: string | null;
        }) => apiPost<{ count: number }>("/availability", { ...payload, employee_id: employeeId }),
        onSuccess: (data, variables) => {
            const n = data?.count ?? variables.dates.length;
            toast.success(n === 1 ? "Availability saved" : `Availability saved for ${n} days`);
            setSheet(null);
        },
        onError: (err: Error) => toast.error(err.message),
        onSettled: () => queryClient.invalidateQueries({ queryKey: ["availability"] }),
    });

    // "Available every day this fortnight except 2 days." Days padded in
    // from a neighbouring month do not count against this month.
    const offCount = useMemo(
        () => weeks
            .flatMap((w) => w.days)
            .filter((k) => !monthKey || k.slice(0, 7) === monthKey)
            .filter((k) => byDate.get(k)?.is_available === false)
            .length,
        [weeks, byDate, monthKey]
    );

    const periodNoun = PERIODS.find((p) => p.key === period)?.noun ?? "period";

    const weekLabel = (monday: string) => {
        if (thisMonday && monday === thisMonday) return "This week";
        if (thisMonday && monday === addDays(thisMonday, 7)) return "Next week";
        if (thisMonday && monday === addDays(thisMonday, -7)) return "Last week";
        return `Week of ${shortDate(monday)}`;
    };

    const openFor = (date: string) => setSheet({ date, record: byDate.get(date) });

    return (
        <DashboardLayout
            role="employee"
            pageTitle="My Availability"
            pageDescription="Tell the roster which days and hours you can work"
            actions={
                <Button onClick={() => openFor(todayKey ?? "")} disabled={!todayKey} className="gap-1.5">
                    <Plus size={16} aria-hidden="true" /> Set availability
                </Button>
            }
        >
            {/* Window toolbar. The list is capped at a reading width on desktop:
                a 1,300px row puts the day, its setting and its stamp too far
                apart to read as one line. */}
            <div className="mb-4 max-w-3xl space-y-3">
                {/* Week | Fortnight | Month */}
                <div role="radiogroup" aria-label="View" className="grid grid-cols-3 gap-1 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 p-1 sm:inline-grid sm:w-auto sm:min-w-72">
                    {PERIODS.map((p) => (
                        <button
                            key={p.key}
                            type="button"
                            role="radio"
                            aria-checked={period === p.key}
                            onClick={() => choosePeriod(p.key)}
                            className={cn(
                                "h-9 rounded-lg px-3 text-sm font-semibold transition-colors",
                                period === p.key
                                    ? "bg-[hsl(var(--card))] text-[hsl(var(--brand))] shadow-xs"
                                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                            )}
                        >
                            {p.label}
                        </button>
                    ))}
                </div>

                <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[hsl(var(--foreground))]">
                            {view.title || " "}
                        </p>
                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                            {/* The count waits for the data; the rows never do (a day with
                                no record is simply available), so no "loading" copy sits
                                over a list that is already showing. */}
                            {!rangeStart || isLoading
                                ? `This ${periodNoun}`
                                : offCount === 0
                                    ? `Available every day this ${periodNoun}`
                                    : `Available every day this ${periodNoun} except ${offCount} ${offCount === 1 ? "day" : "days"}`}
                        </p>
                    </div>
                    <div className="flex shrink-0 items-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                        <Button variant="ghost" size="icon" className="h-9 w-9 rounded-none rounded-l-lg" aria-label={`Previous ${periodNoun}`} onClick={() => setWindowOffset((o) => o - 1)}>
                            <ChevronLeft size={16} />
                        </Button>
                        <Button variant="ghost" size="sm" className="h-9 rounded-none border-x border-[hsl(var(--border))] px-3 text-xs font-bold uppercase tracking-wider" onClick={() => setWindowOffset(0)} disabled={windowOffset === 0}>
                            Today
                        </Button>
                        <Button variant="ghost" size="icon" className="h-9 w-9 rounded-none rounded-r-lg" aria-label={`Next ${periodNoun}`} onClick={() => setWindowOffset((o) => o + 1)}>
                            <ChevronRight size={16} />
                        </Button>
                    </div>
                </div>
            </div>

            {/* Weeks */}
            <div className="max-w-3xl space-y-6">
                {weeks.length === 0
                    ? Array.from({ length: 2 }).map((_, i) => <WeekSkeleton key={i} />)
                    : weeks.map((week) => (
                        <section key={week.monday} aria-label={weekLabel(week.monday)}>
                            <div className="mb-2 flex items-baseline gap-2 px-1">
                                <h2 className="text-sm font-semibold text-[hsl(var(--foreground))]">
                                    {weekLabel(week.monday)}
                                </h2>
                                <span className="text-xs tabular-nums text-[hsl(var(--muted-foreground))]">
                                    {shortDate(week.monday)} – {shortDate(addDays(week.monday, 6))}
                                </span>
                            </div>

                            <div className="overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] divide-y divide-[hsl(var(--border))]">
                                {week.days.map((key) => {
                                    const record = byDate.get(key);
                                    const { text, tone } = describe(record);
                                    const isToday = key === todayKey;
                                    const isPast = !!todayKey && key < todayKey;
                                    // In the month view the padding days from the
                                    // neighbouring months are shown, quieter.
                                    const outsideMonth = !!monthKey && key.slice(0, 7) !== monthKey;
                                    const d = fromKey(key);

                                    return (
                                        <button
                                            key={key}
                                            type="button"
                                            disabled={isPast}
                                            onClick={() => openFor(key)}
                                            aria-label={`${d.toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" })}: ${text}`}
                                            className={cn(
                                                "group flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors sm:px-4",
                                                isPast
                                                    ? "cursor-default opacity-50"
                                                    : "hover:bg-[hsl(var(--brand))]/5 focus-visible:outline-none focus-visible:bg-[hsl(var(--brand))]/5",
                                                outsideMonth && !isPast && "opacity-60",
                                                // Today: the full wash plus an inset ring, so it reads on a
                                                // phone in daylight — the 40% wash alone did not.
                                                isToday && "bg-[hsl(var(--brand-light))] ring-1 ring-inset ring-[hsl(var(--brand))]/40"
                                            )}
                                        >
                                            {/* Day */}
                                            <div className="w-14 shrink-0 sm:w-16">
                                                <p className={cn(
                                                    "text-xs font-semibold leading-none",
                                                    isToday ? "text-[hsl(var(--brand))]" : "text-[hsl(var(--muted-foreground))]"
                                                )}>
                                                    {isToday ? "Today" : d.toLocaleDateString("en-AU", { weekday: "short" })}
                                                </p>
                                                <p className="mt-1 text-base font-bold leading-none tabular-nums text-[hsl(var(--foreground))]">
                                                    {d.getDate()}
                                                    <span className="ml-1 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                                                        {d.toLocaleDateString("en-AU", { month: "short" })}
                                                    </span>
                                                </p>
                                            </div>

                                            {/* Setting, in words */}
                                            <p className={cn(
                                                "min-w-0 flex-1 truncate text-sm",
                                                tone === "default" && "text-[hsl(var(--muted-foreground))]",
                                                tone === "hours" && "font-medium text-[hsl(var(--foreground))]",
                                                tone === "off" && "font-medium text-[hsl(var(--foreground))]"
                                            )}>
                                                {text}
                                            </p>

                                            {/* Stamp */}
                                            <span className="shrink-0">
                                                {tone === "off" && (
                                                    <span className="inline-flex items-center gap-1 rounded-full bg-[hsl(var(--danger-light))] px-2.5 py-0.5 text-xs font-semibold text-[hsl(var(--danger-fg))]">
                                                        <X size={12} aria-hidden="true" /> Off
                                                    </span>
                                                )}
                                                {tone === "hours" && (
                                                    <span className="inline-flex items-center gap-1 rounded-full bg-[hsl(var(--brand-light))] px-2.5 py-0.5 text-xs font-semibold tabular-nums text-[hsl(var(--brand))]">
                                                        <Clock size={12} aria-hidden="true" /> Hours
                                                    </span>
                                                )}
                                                {tone === "default" && !isPast && (
                                                    <Check size={16} aria-hidden="true" className="text-[hsl(var(--success))]/70 group-hover:text-[hsl(var(--brand))]" />
                                                )}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        </section>
                    ))}
            </div>

            <p className="mt-6 max-w-2xl text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
                You are available every day unless you say otherwise. Tap a day to mark it unavailable or to set the hours you can work; managers see it on the roster straight away.
            </p>

            {sheet && (
                <AvailabilityForm
                    key={sheet.date}
                    initialDate={sheet.date}
                    todayKey={todayKey}
                    record={sheet.record}
                    saving={saveMutation.isPending}
                    onClose={() => setSheet(null)}
                    onSubmit={(payload) => saveMutation.mutate(payload)}
                />
            )}
        </DashboardLayout>
    );
}

function WeekSkeleton() {
    return (
        <div>
            <div className="mb-2 h-3 w-24 rounded skeleton" />
            <div className="overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] divide-y divide-[hsl(var(--border))]">
                {Array.from({ length: 7 }).map((_, i) => (
                    <div key={i} className="flex items-center gap-3 px-4 py-3">
                        <div className="h-8 w-14 rounded skeleton" />
                        <div className="h-4 flex-1 rounded skeleton" />
                    </div>
                ))}
            </div>
        </div>
    );
}

// ── The form ──────────────────────────────────────────────────────────────

function AvailabilityForm({
    initialDate,
    todayKey,
    record,
    saving,
    onClose,
    onSubmit,
}: {
    initialDate: string;
    todayKey: string | null;
    record?: AvailabilityRecord;
    saving: boolean;
    onClose: () => void;
    onSubmit: (payload: {
        dates: string[]; is_available: boolean; reason?: string | null;
        available_from?: string | null; available_to?: string | null;
    }) => void;
}) {
    const [status, setStatus] = useState<Status>(record && !record.is_available ? "unavailable" : "available");
    const [date, setDate] = useState(initialDate);
    const [multiDay, setMultiDay] = useState(false);
    const [endDate, setEndDate] = useState(initialDate);
    const [allDay, setAllDay] = useState(!(record?.is_available && record.available_from));
    const [from, setFrom] = useState(hhmm(record?.available_from) || "09:00");
    const [to, setTo] = useState(hhmm(record?.available_to) || "17:00");
    const [reason, setReason] = useState(record?.reason ?? "");
    const [repeat, setRepeat] = useState(false);
    const [repeatWeeks, setRepeatWeeks] = useState<number>(4);
    const [confirm, confirmDialog] = useConfirm();

    const dates = useMemo(
        () => expandDates({ date, multiDay, endDate, repeat, repeatWeeks }),
        [date, multiDay, endDate, repeat, repeatWeeks]
    );

    // A control the person just revealed must not appear below the footer on
    // a phone: the sheet is at full height by the time Repeat is ticked.
    const repeatRef = useRef<HTMLDivElement>(null);
    const hoursRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (repeat) repeatRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, [repeat]);
    useEffect(() => {
        if (!allDay) hoursRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, [allDay]);

    const timesInvalid = status === "available" && !allDay && to <= from;
    const rangeInvalid = multiDay && endDate < date;
    const canSave = !!date && dates.length > 0 && !timesInvalid && !rangeInvalid && !saving;

    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!canSave) return;
        onSubmit({
            dates,
            is_available: status === "available",
            reason: status === "unavailable" ? (reason.trim() || null) : null,
            available_from: status === "available" && !allDay ? from : null,
            available_to: status === "available" && !allDay ? to : null,
        });
    };

    const resetToDefault = async () => {
        const dayLabel = date ? fromKey(date).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }) : "this day";
        if (!(await confirm({
            title: `Reset ${dayLabel} to default?`,
            description: "This day goes back to available all day, and any hours or reason you set are cleared. It saves straight away.",
            confirmLabel: "Reset day",
            variant: "warning",
        }))) return;
        onSubmit({ dates: [date], is_available: true, reason: null, available_from: null, available_to: null });
    };

    const summary = (() => {
        const what = status === "unavailable"
            ? "Unavailable"
            : allDay ? "Available all day" : `Available ${from} – ${to}`;
        if (dates.length <= 1) return `${what} on ${date ? fromKey(date).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }) : "…"}`;
        return `${what} on ${dates.length} days`;
    })();

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-lg">
                <form onSubmit={submit} className="contents">
                    <DialogHeader className={sheetHeaderClass}>
                        <DialogTitle className="flex items-center gap-2">
                            <CalendarDays size={18} aria-hidden="true" className="text-[hsl(var(--brand))]" />
                            {record ? "Change availability" : "Set availability"}
                        </DialogTitle>
                        <DialogDescription>
                            <span className="text-xs">{summary}</span>
                        </DialogDescription>
                    </DialogHeader>

                    <DialogBody className="space-y-5 py-4">
                        {/* Available | Unavailable — two halves of one control */}
                        <div role="radiogroup" aria-label="Availability" className="grid grid-cols-2 gap-1 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 p-1">
                            <button
                                type="button"
                                role="radio"
                                aria-checked={status === "available"}
                                onClick={() => setStatus("available")}
                                className={cn(
                                    "flex h-11 items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-colors",
                                    status === "available"
                                        ? "bg-[hsl(var(--card))] text-[hsl(var(--success-fg))] shadow-xs"
                                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                )}
                            >
                                <Check size={16} aria-hidden="true" /> Available
                            </button>
                            <button
                                type="button"
                                role="radio"
                                aria-checked={status === "unavailable"}
                                onClick={() => { setStatus("unavailable"); setAllDay(true); }}
                                className={cn(
                                    "flex h-11 items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-colors",
                                    status === "unavailable"
                                        ? "bg-[hsl(var(--card))] text-[hsl(var(--danger-fg))] shadow-xs"
                                        : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                )}
                            >
                                <X size={16} aria-hidden="true" /> Unavailable
                            </button>
                        </div>

                        {/* Date, optionally a range */}
                        <div className="space-y-3">
                            <div className={cn("grid gap-3", multiDay ? "grid-cols-2" : "grid-cols-1")}>
                                <DateField
                                    id="avail-date"
                                    label={multiDay ? "From date" : "Date"}
                                    value={date}
                                    min={todayKey ?? undefined}
                                    onChange={(v) => { setDate(v); if (endDate < v) setEndDate(v); }}
                                />
                                {multiDay && (
                                    <DateField
                                        id="avail-end-date"
                                        label="To date"
                                        value={endDate}
                                        min={date || undefined}
                                        onChange={setEndDate}
                                        error={rangeInvalid ? "End date is before the start" : undefined}
                                    />
                                )}
                            </div>
                            <CheckRow checked={multiDay} onChange={(v) => { setMultiDay(v); if (v && endDate < date) setEndDate(date); }} label="Multiple days" hint="Apply the same setting to a run of days" />
                        </div>

                        {/* All day, or hours */}
                        <div className="space-y-3">
                            {status === "unavailable" ? (
                                // Not a disabled checkbox with an apology: an unavailable
                                // day is simply the whole day, stated once.
                                <p className="flex items-start gap-2 rounded-lg bg-[hsl(var(--muted))]/50 px-3 py-2 text-xs text-[hsl(var(--muted-foreground))]">
                                    <Clock size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
                                    <span><span className="font-semibold text-[hsl(var(--foreground))]">Whole day.</span> For part of a day, choose Available and set the hours you can work.</span>
                                </p>
                            ) : (
                                <CheckRow
                                    checked={allDay}
                                    onChange={setAllDay}
                                    label="All day"
                                    hint="Untick to set the hours you can work"
                                />
                            )}
                            {status === "available" && !allDay && (
                                <div ref={hoursRef} className="grid grid-cols-2 gap-3">
                                    <div className="space-y-1.5">
                                        <label className="text-sm font-medium" htmlFor="avail-from">Start</label>
                                        <NativeSelect id="avail-from" value={from} onChange={(e) => setFrom(e.target.value)} className="h-10 text-sm tabular-nums">
                                            {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
                                        </NativeSelect>
                                    </div>
                                    <div className="space-y-1.5">
                                        <label className="text-sm font-medium" htmlFor="avail-to">End</label>
                                        <NativeSelect id="avail-to" value={to} onChange={(e) => setTo(e.target.value)} className="h-10 text-sm tabular-nums">
                                            {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
                                        </NativeSelect>
                                        {timesInvalid && (
                                            <p className="text-xs text-[hsl(var(--danger))]">End must be after start</p>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Reason — unavailable only */}
                        {status === "unavailable" && (
                            <div className="space-y-2">
                                <p className="text-sm font-medium">Reason <span className="font-normal text-[hsl(var(--muted-foreground))]">(optional, your manager sees it)</span></p>
                                <div className="flex flex-wrap gap-1.5">
                                    {QUICK_REASONS.map((r) => (
                                        <button
                                            key={r}
                                            type="button"
                                            onClick={() => setReason(reason === r ? "" : r)}
                                            aria-pressed={reason === r}
                                            className={cn(
                                                "rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
                                                reason === r
                                                    ? "border-[hsl(var(--brand))]/40 bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                                                    : "border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                                            )}
                                        >
                                            {r}
                                        </button>
                                    ))}
                                </div>
                                <Input
                                    value={reason}
                                    onChange={(e) => setReason(e.target.value)}
                                    placeholder="Add a note, e.g. Uni exam until 2pm"
                                    maxLength={120}
                                    className="h-10 text-sm"
                                />
                            </div>
                        )}

                        {/* Repeat */}
                        <div className="space-y-3">
                            <CheckRow
                                checked={repeat}
                                onChange={setRepeat}
                                label="Repeat"
                                hint={multiDay ? "Repeat these days every week" : `Repeat on this weekday every week`}
                                icon={<Repeat size={14} aria-hidden="true" />}
                            />
                            {repeat && (
                                <div ref={repeatRef} className="space-y-1.5">
                                    <label className="text-sm font-medium" htmlFor="avail-repeat">Repeat options</label>
                                    <NativeSelect id="avail-repeat" value={String(repeatWeeks)} onChange={(e) => setRepeatWeeks(Number(e.target.value))} className="h-10 text-sm">
                                        {REPEAT_OPTIONS.map((w) => (
                                            <option key={w} value={w}>Every week for {w} weeks</option>
                                        ))}
                                    </NativeSelect>
                                </div>
                            )}
                        </div>
                    </DialogBody>

                    <DialogFooter className="border-t border-[hsl(var(--border))] pt-3">
                        {record && (
                            <Button type="button" variant="ghost" className="h-11 sm:mr-auto" onClick={resetToDefault} disabled={saving}>
                                Reset to default
                            </Button>
                        )}
                        <Button type="button" variant="outline" className="h-11" onClick={onClose} disabled={saving}>Cancel</Button>
                        <Button type="submit" className="h-11 gap-1.5" disabled={!canSave}>
                            {saving && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
                            {dates.length > 1 ? `Save · ${dates.length} days` : "Save"}
                        </Button>
                    </DialogFooter>
                </form>
                {confirmDialog}
            </DialogContent>
        </Dialog>
    );
}

/**
 * A date field that shows the product's own format.
 *
 * The native picker stays (it is the best date input a phone has), but its
 * visible value follows the browser locale — "09/04/2026" under a summary
 * reading "Fri, 4 Sept" in an Australian product. The real input sits
 * invisible over a styled display that spells the date out; taps and focus go
 * to the input, the eye gets the words.
 */
function DateField({
    id, label, value, min, onChange, error,
}: {
    id: string; label: string; value: string; min?: string; onChange: (v: string) => void; error?: string;
}) {
    const display = value
        ? fromKey(value).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric" })
        : "Pick a date";
    return (
        <div className="w-full space-y-1.5">
            <label htmlFor={id} className="text-sm font-medium text-[hsl(var(--foreground))]">{label}</label>
            <div className="relative">
                {/* At rest the native input is invisible and the display below
                    speaks for it. The moment it has focus it becomes the visible
                    control — otherwise the caret and the day/month/year segment
                    highlight were hidden while someone was typing into it. */}
                <input
                    id={id}
                    type="date"
                    lang="en-AU"
                    value={value}
                    min={min}
                    required
                    onChange={(e) => onChange(e.target.value)}
                    className={cn(
                        "peer absolute inset-0 z-10 h-10 w-full cursor-pointer rounded-lg border bg-[hsl(var(--card))] px-3 text-sm opacity-0 transition-opacity",
                        "focus:opacity-100 focus:outline-none focus:border-[hsl(var(--brand))] focus:ring-2 focus:ring-[hsl(var(--ring))]/20",
                        error ? "border-[hsl(var(--danger))]" : "border-[hsl(var(--input))]"
                    )}
                />
                <div
                    aria-hidden="true"
                    className={cn(
                        "flex h-10 w-full items-center gap-2 rounded-lg border bg-[hsl(var(--card))] px-3 text-sm transition-all peer-focus:invisible",
                        error ? "border-[hsl(var(--danger))]" : "border-[hsl(var(--input))]",
                        value ? "text-[hsl(var(--foreground))]" : "text-[hsl(var(--muted-foreground))]"
                    )}
                >
                    <CalendarDays size={15} aria-hidden="true" className="shrink-0 text-[hsl(var(--muted-foreground))]" />
                    <span className="truncate">{display}</span>
                </div>
            </div>
            {error && <p className="text-xs text-[hsl(var(--danger))]">{error}</p>}
        </div>
    );
}

/** A labelled checkbox row in the app's own tokens (there is no shared primitive yet). */
function CheckRow({
    checked, onChange, label, hint, disabled, icon,
}: {
    checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean; icon?: React.ReactNode;
}) {
    return (
        <label className={cn("flex items-start gap-3 rounded-lg", disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer")}>
            <input
                type="checkbox"
                checked={checked}
                disabled={disabled}
                onChange={(e) => onChange(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 rounded border-[hsl(var(--border))] accent-[hsl(var(--brand))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/30"
            />
            <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-sm font-medium text-[hsl(var(--foreground))]">{icon}{label}</span>
                {hint && <span className="mt-0.5 block text-xs text-[hsl(var(--muted-foreground))]">{hint}</span>}
            </span>
        </label>
    );
}
