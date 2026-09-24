"use client";

/**
 * The period view shared by the employee profile's "Roster & attendance" and
 * "Timesheets" tabs: a Week / Fortnight / Month switch, ‹ › to step, Today, a
 * one-line summary, and the period drawn either as a day list (week and
 * fortnight) or a calendar (month).
 *
 * Each tab supplies only its own rows — a shift, a timesheet — and the dots for
 * the calendar. Everything that decides what a period IS, how it moves and how
 * it looks lives here, so the two tabs cannot drift apart.
 *
 * Times are 24-hour ("08:00–17:00") throughout, matching the roster and the
 * attendance screens.
 */

import React, { useEffect, useMemo, useState } from "react";
import {
    addDays, addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, isSameMonth,
    startOfMonth, startOfWeek,
} from "date-fns";
import { CalendarDays, ChevronLeft, ChevronRight, RotateCw } from "lucide-react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

export type Period = "week" | "fortnight" | "month";

const PERIODS: { value: Period; label: string }[] = [
    { value: "week", label: "Week" },
    { value: "fortnight", label: "Fortnight" },
    { value: "month", label: "Month" },
];

// ── Dates ────────────────────────────────────────────────────────────────────
// Local calendar dates only: built from y/m/d, formatted, never treated as an
// instant. "Today" is always the BUSINESS's today, passed in.

export const ymd = (d: Date) => format(d, "yyyy-MM-dd");
export const fromYmd = (s: string) => new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
const daysInclusive = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;

/** The first and last day of the period containing `anchor`. Weeks start Monday. */
export function periodRange(period: Period, anchor: Date): { from: Date; to: Date } {
    if (period === "month") return { from: startOfMonth(anchor), to: endOfMonth(anchor) };
    const from = startOfWeek(anchor, { weekStartsOn: 1 });
    return { from, to: addDays(from, period === "week" ? 6 : 13) };
}

export function stepAnchor(period: Period, anchor: Date, dir: 1 | -1): Date {
    if (period === "month") return addMonths(anchor, dir);
    return addDays(anchor, dir * (period === "week" ? 7 : 14));
}

function rangeLabel(period: Period, from: Date, to: Date): string {
    if (period === "month") return format(from, "MMMM yyyy");
    const sameMonth = from.getMonth() === to.getMonth();
    return `${format(from, sameMonth ? "d" : "d MMM")} – ${format(to, "d MMM yyyy")}`;
}

// ── Formatting ───────────────────────────────────────────────────────────────

/**
 * 24-hour clock time from any of the shapes the data arrives in:
 * "2026-09-24T08:05" (local), "08:05:00" (a TIME column) or "08:05".
 */
export function time24(value: string | null | undefined): string {
    if (!value) return "—";
    const t = value.includes("T") ? value.slice(11, 16) : value.slice(0, 5);
    return /^\d{2}:\d{2}$/.test(t) ? t : "—";
}

/** 90 -> "1h 30m", 480 -> "8h". */
export function duration(minutes: number): string {
    const safe = Math.max(0, Math.round(minutes));
    const h = Math.floor(safe / 60);
    const m = safe % 60;
    if (h === 0) return `${m}m`;
    return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

// ── State ────────────────────────────────────────────────────────────────────

export function usePeriodNav(today: string) {
    const [period, setPeriod] = useState<Period>("week");
    const [anchor, setAnchor] = useState<Date>(() => fromYmd(today));
    const [selected, setSelected] = useState<string | null>(today);

    const { from, to } = periodRange(period, anchor);
    const fromKey = ymd(from);
    const toKey = ymd(to);

    return {
        period, from, to, fromKey, toKey, selected, setSelected,
        isCurrent: today >= fromKey && today <= toKey,
        /** The neighbouring periods, for prefetching. */
        neighbours: ([-1, 1] as const).map((dir) => {
            const r = periodRange(period, stepAnchor(period, anchor, dir));
            return { fromKey: ymd(r.from), toKey: ymd(r.to) };
        }),
        choose: (next: Period) => { setPeriod(next); setAnchor(fromYmd(today)); setSelected(today); },
        step: (dir: 1 | -1) => { setAnchor((a) => stepAnchor(period, a, dir)); setSelected(null); },
        goToday: () => { setAnchor(fromYmd(today)); setSelected(today); },
    };
}

export type PeriodNav = ReturnType<typeof usePeriodNav>;

// ── Pieces ───────────────────────────────────────────────────────────────────

export function PeriodControls({ nav }: { nav: PeriodNav }) {
    return (
        <div className="flex flex-col gap-3 border-b border-[hsl(var(--border))] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div role="radiogroup" aria-label="Period" className="inline-flex w-full rounded-lg bg-[hsl(var(--muted))] p-1 sm:w-auto">
                {PERIODS.map((p) => (
                    <button
                        key={p.value}
                        type="button"
                        role="radio"
                        aria-checked={nav.period === p.value}
                        onClick={() => nav.choose(p.value)}
                        className={cn(
                            "flex-1 rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors sm:flex-none",
                            "focus:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--brand))]/30",
                            nav.period === p.value
                                ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-xs"
                                : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                        )}
                    >
                        {p.label}
                    </button>
                ))}
            </div>

            <div className="flex items-center justify-between gap-2 sm:justify-end">
                <Button variant="outline" size="sm" className="w-8 px-0" onClick={() => nav.step(-1)} aria-label={`Previous ${nav.period}`}>
                    <ChevronLeft size={16} aria-hidden="true" />
                </Button>
                <p className="min-w-40 text-center text-sm font-semibold tabular-nums text-[hsl(var(--foreground))]" aria-live="polite">
                    {rangeLabel(nav.period, nav.from, nav.to)}
                </p>
                <Button variant="outline" size="sm" className="w-8 px-0" onClick={() => nav.step(1)} aria-label={`Next ${nav.period}`}>
                    <ChevronRight size={16} aria-hidden="true" />
                </Button>
                <Button variant="ghost" size="sm" disabled={nav.isCurrent} onClick={nav.goToday}>
                    Today
                </Button>
            </div>
        </div>
    );
}

/** One figure in the summary line: "21h 45m rostered". */
export function Stat({ value, label }: { value: React.ReactNode; label: string }) {
    return (
        <span>
            <b className="font-semibold tabular-nums">{value}</b>{" "}
            <span className="text-[hsl(var(--muted-foreground))]">{label}</span>
        </span>
    );
}

/** Written out in full: Tailwind only generates classes it can see as whole strings. */
const TONE_CHIP = {
    warning: "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]",
    danger: "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",
    success: "bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]",
    info: "bg-[hsl(var(--info-light))] text-[hsl(var(--info-fg))]",
} as const;

/** A counted status in the summary line — only drawn when there is one. */
export function StatChip({ count, label, tone }: { count: number; label: string; tone: keyof typeof TONE_CHIP }) {
    if (count <= 0) return null;
    return (
        <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", TONE_CHIP[tone])}>
            {count} {label}
        </span>
    );
}

export function SummaryBar({ children, isFetching }: { children: React.ReactNode; isFetching: boolean }) {
    return (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-[hsl(var(--border))] px-4 py-2.5 text-sm sm:px-5">
            {children}
            {isFetching && <span className="ml-auto text-xs text-[hsl(var(--muted-foreground))]">Updating…</span>}
        </div>
    );
}

/** A day as a tab hands it over: its rows, and the dots for the calendar. */
export interface PeriodDay {
    date: string;
    /** Null for a day with nothing on it — folded into an "Off" run in lists. */
    content: React.ReactNode | null;
    /** One dot per item, coloured by how it went. `label` shows beside it on wide screens. */
    marks: { key: string; dotClass: string; label?: string }[];
}

function DateBlock({ date, today }: { date: string; today: string }) {
    const d = fromYmd(date);
    const isToday = date === today;
    return (
        <div className="w-12 shrink-0 text-center">
            <p className={cn("text-xs font-medium", isToday ? "text-[hsl(var(--brand))]" : "text-[hsl(var(--muted-foreground))]")}>
                {isToday ? "Today" : format(d, "EEE")}
            </p>
            <p className={cn("text-lg font-bold tabular-nums leading-tight", isToday ? "text-[hsl(var(--brand))]" : "text-[hsl(var(--foreground))]")}>
                {format(d, "d")}
            </p>
        </div>
    );
}

/**
 * Days as rows. A run of consecutive empty days folds into ONE quiet line —
 * "21–22 · Off · 2 days" — so a fortnight with four entries reads as four rows
 * and a few gaps, not fourteen rows of mostly nothing.
 */
export function AgendaDays({ days, today, emptyTodayText }: { days: PeriodDay[]; today: string; emptyTodayText: string }) {
    type Block = { kind: "day"; day: PeriodDay } | { kind: "off"; from: string; to: string };
    const blocks: Block[] = [];
    for (const day of days) {
        const last = blocks[blocks.length - 1];
        if (day.content === null && day.date !== today) {
            if (last?.kind === "off") last.to = day.date;
            else blocks.push({ kind: "off", from: day.date, to: day.date });
        } else {
            blocks.push({ kind: "day", day });
        }
    }

    return (
        <ul className="divide-y divide-[hsl(var(--border))]">
            {blocks.map((block) =>
                block.kind === "off" ? (
                    <li key={`off-${block.from}`} className="flex items-center gap-4 px-4 py-2.5 text-xs text-[hsl(var(--muted-foreground))] sm:px-5">
                        <span className="w-12 shrink-0 text-center font-medium tabular-nums">
                            {block.from === block.to
                                ? format(fromYmd(block.from), "EEE d")
                                : `${format(fromYmd(block.from), "d")}–${format(fromYmd(block.to), "d")}`}
                        </span>
                        <span>{block.from === block.to ? "Off" : `Off · ${daysInclusive(block.from, block.to)} days`}</span>
                    </li>
                ) : (
                    <li
                        key={block.day.date}
                        className={cn("flex gap-4 px-4 py-3.5 sm:px-5", block.day.date === today && "bg-[hsl(var(--brand-light))]/40")}
                    >
                        <DateBlock date={block.day.date} today={today} />
                        <div className="min-w-0 flex-1 space-y-3 self-center">
                            {block.day.content ?? <p className="text-sm text-[hsl(var(--muted-foreground))]">{emptyTodayText}</p>}
                        </div>
                    </li>
                )
            )}
        </ul>
    );
}

/** One entry in a tab's colour key. */
export interface LegendItem {
    label: string;
    /** Same class the dots use, so the key and the calendar cannot disagree. */
    dotClass: string;
}

/**
 * What each colour means, under the period. Written out once per tab from the
 * same style table the dots and chips are drawn from.
 */
export function PeriodLegend({ items }: { items: LegendItem[] }) {
    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[hsl(var(--border))] px-4 py-3 text-xs text-[hsl(var(--muted-foreground))] sm:px-5">
            <span className="font-medium text-[hsl(var(--foreground))]">Key</span>
            {items.map((item) => (
                <span key={item.label} className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className={cn("h-2 w-2 shrink-0 rounded-full", item.dotClass)} />
                    {item.label}
                </span>
            ))}
        </div>
    );
}

/**
 * The day's details on hover, for a mouse. Anchored to the cell rather than
 * triggered by it, so a click still just selects the day (and opens the same
 * details underneath, which is how touch gets them). Rendered in a portal, so
 * the card's rounded clipping cannot cut it off.
 */
type HoverHandlers = Pick<React.HTMLAttributes<HTMLElement>, "onPointerEnter" | "onPointerLeave" | "onPointerDown">;

function DayHover({ day, children }: { day: PeriodDay | undefined; children: (handlers: HoverHandlers) => React.ReactElement }) {
    const [open, setOpen] = useState(false);
    // Where the mouse is. The card follows with a short delay — opening after
    // 180ms so sweeping across the grid does not flash a card per cell,
    // closing after 120ms so the pointer can travel from the cell into the card.
    const [overCell, setOverCell] = useState(false);
    const [overCard, setOverCard] = useState(false);
    const wanted = overCell || overCard;
    useEffect(() => {
        const t = window.setTimeout(() => setOpen(wanted), wanted ? 180 : 120);
        return () => window.clearTimeout(t);
    }, [wanted]);

    if (!day || day.content === null) return children({});

    const show = (e: React.PointerEvent) => { if (e.pointerType === "mouse") setOverCell(true); };
    const hide = () => setOverCell(false);
    // A click selects the day and shows it underneath; the card gets out of the way.
    const closeNow = () => { setOverCell(false); setOverCard(false); setOpen(false); };

    return (
        <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
            {/* The cell itself is the anchor — the card is positioned against its box. */}
            <PopoverPrimitive.Anchor asChild>
                {children({ onPointerEnter: show, onPointerLeave: hide, onPointerDown: closeNow })}
            </PopoverPrimitive.Anchor>
            <PopoverPrimitive.Portal>
                <PopoverPrimitive.Content
                    side="top"
                    align="center"
                    sideOffset={6}
                    collisionPadding={12}
                    onOpenAutoFocus={(e) => e.preventDefault()}
                    onCloseAutoFocus={(e) => e.preventDefault()}
                    onPointerEnter={() => setOverCard(true)}
                    onPointerLeave={() => setOverCard(false)}
                    className="z-50 w-80 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3.5 shadow-2xl outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
                >
                    <p className="mb-2.5 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                        {format(fromYmd(day.date), "EEEE d MMMM")}
                    </p>
                    <div className="space-y-3">{day.content}</div>
                </PopoverPrimitive.Content>
            </PopoverPrimitive.Portal>
        </PopoverPrimitive.Root>
    );
}

/**
 * The month as a calendar. Each day shows its dots (and, on wide screens, a
 * short label). Hovering a day shows its details; choosing one opens them
 * underneath in the same form as the week list, so the grid stays scannable.
 */
export function MonthCalendar({
    days, from, today, selected, onSelect, emptyTodayText,
}: {
    days: PeriodDay[];
    from: Date;
    today: string;
    selected: string | null;
    onSelect: (date: string) => void;
    emptyTodayText: string;
}) {
    const byDate = useMemo(() => new Map(days.map((d) => [d.date, d])), [days]);
    const cells = eachDayOfInterval({
        start: startOfWeek(from, { weekStartsOn: 1 }),
        end: endOfWeek(endOfMonth(from), { weekStartsOn: 1 }),
    });
    const selectedDay = selected ? byDate.get(selected) : undefined;

    return (
        <div>
            <div className="grid grid-cols-7 border-b border-[hsl(var(--border))] text-center text-xs font-medium text-[hsl(var(--muted-foreground))]">
                {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
                    <div key={d} className="py-2">
                        <span className="sm:hidden">{d[0]}</span>
                        <span className="hidden sm:inline">{d}</span>
                    </div>
                ))}
            </div>
            <div className="grid grid-cols-7" role="group" aria-label={format(from, "MMMM yyyy")}>
                {cells.map((cell) => {
                    const key = ymd(cell);
                    const inMonth = isSameMonth(cell, from);
                    const day = byDate.get(key);
                    const isToday = key === today;
                    const isSelected = key === selected;
                    const count = day?.marks.length ?? 0;
                    return (
                        <DayHover key={key} day={inMonth ? day : undefined}>
                        {(hover) => (
                        <button
                            {...hover}
                            type="button"
                            disabled={!inMonth}
                            onClick={() => onSelect(key)}
                            aria-pressed={isSelected}
                            aria-label={`${format(cell, "EEEE d MMMM")}${count ? `, ${count} item${count > 1 ? "s" : ""}` : ""}`}
                            className={cn(
                                "flex min-h-14 flex-col items-stretch gap-1 border-b border-r border-[hsl(var(--border))] p-1.5 text-left transition-colors sm:min-h-24 sm:p-2 nth-[7n]:border-r-0",
                                inMonth ? "hover:bg-[hsl(var(--muted))]/50" : "cursor-default bg-[hsl(var(--muted))]/30",
                                isSelected && "bg-[hsl(var(--brand-light))] hover:bg-[hsl(var(--brand-light))]",
                                "focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[hsl(var(--brand))]/40"
                            )}
                        >
                            <span
                                className={cn(
                                    "flex h-6 w-6 items-center justify-center self-center rounded-full text-xs font-semibold tabular-nums sm:self-start",
                                    !inMonth && "text-[hsl(var(--muted-foreground))]/50",
                                    inMonth && !isToday && "text-[hsl(var(--foreground))]",
                                    isToday && "bg-[hsl(var(--brand))] text-white"
                                )}
                            >
                                {format(cell, "d")}
                            </span>
                            {inMonth && count > 0 && (
                                <span className="flex flex-col gap-0.5">
                                    {day!.marks.map((mark) => (
                                        <span key={mark.key} className="flex items-center justify-center gap-1 sm:justify-start">
                                            <span aria-hidden="true" className={cn("h-2 w-2 shrink-0 rounded-full", mark.dotClass)} />
                                            {mark.label && (
                                                <span className="hidden truncate text-[11px] tabular-nums text-[hsl(var(--foreground))] sm:inline">
                                                    {mark.label}
                                                </span>
                                            )}
                                        </span>
                                    ))}
                                </span>
                            )}
                        </button>
                        )}
                        </DayHover>
                    );
                })}
            </div>

            <div className="border-t border-[hsl(var(--border))]">
                {selectedDay ? (
                    <AgendaDays days={[selectedDay]} today={today} emptyTodayText={emptyTodayText} />
                ) : (
                    <p className="px-5 py-4 text-sm text-[hsl(var(--muted-foreground))]">Choose a day to see it in full.</p>
                )}
            </div>
        </div>
    );
}

/** The loading, error and empty states every period body goes through. */
export function PeriodBody({
    isLoading, isError, isFetching, refetch, isEmpty, period, emptyTitle, emptyHint, children,
}: {
    isLoading: boolean;
    isError: boolean;
    isFetching: boolean;
    refetch: () => void;
    isEmpty: boolean;
    period: Period;
    emptyTitle: string;
    emptyHint?: React.ReactNode;
    children: React.ReactNode;
}) {
    return (
        <div className={cn("transition-opacity duration-150", isFetching && !isLoading && "opacity-60")}>
            {isLoading ? (
                <div className="space-y-px" aria-busy="true" aria-label="Loading">
                    {[0, 1, 2, 3].map((i) => (
                        <div key={i} className="flex gap-4 px-5 py-4">
                            <div className="skeleton h-10 w-12 rounded-md" />
                            <div className="flex-1 space-y-2">
                                <div className="skeleton h-4 w-1/3 rounded" />
                                <div className="skeleton h-3 w-1/2 rounded" />
                            </div>
                        </div>
                    ))}
                </div>
            ) : isError ? (
                <div className="px-5 py-10 text-center">
                    <p className="text-sm font-medium text-[hsl(var(--foreground))]">Couldn&rsquo;t load this {period}</p>
                    <Button variant="outline" size="sm" className="mt-3" onClick={refetch}>
                        <RotateCw size={14} className="mr-1.5" aria-hidden="true" /> Try again
                    </Button>
                </div>
            ) : isEmpty && period !== "month" ? (
                <div className="px-5 py-12 text-center">
                    <CalendarDays size={28} aria-hidden="true" className="mx-auto text-[hsl(var(--muted-foreground))]/60" />
                    <p className="mt-3 text-sm font-medium text-[hsl(var(--foreground))]">{emptyTitle}</p>
                    {emptyHint && <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">{emptyHint}</p>}
                </div>
            ) : (
                children
            )}
        </div>
    );
}

/** The card both tabs sit in. */
export function PeriodCard({ children }: { children: React.ReactNode }) {
    return (
        <div className="-mx-4 overflow-hidden border-y border-[hsl(var(--border))] bg-[hsl(var(--card))] sm:mx-0 sm:rounded-xl sm:border-x">
            {children}
        </div>
    );
}
