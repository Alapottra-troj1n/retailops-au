"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import {
    type CalendarPeriod, type WeekStartDay, PERIOD_LABELS, generateDateRange, getRangeLabel, shiftAnchor,
} from "@/lib/calendar-period";

/* ============================================
   TimesheetRangePicker — the lens bar above both timesheet views

   The calendar always had Week / Fortnight / Month with arrows; the list had
   nothing, and showed every timesheet ever fetched. This control is owned by
   the PAGE and drawn above both views, so the list, the calendar and the
   overview cards all describe the same span — and switching views keeps it.

   It is one bar with three fixed zones — period · dates · view — because all
   three answer the same question, "how am I looking at this?", and a manager
   reads them together before reading a single number. The zones keep their
   width whatever mode is chosen: Custom swaps the arrows for two date fields
   of the same footprint, so nothing else on the row moves.

   "Custom" is the date-to-date range the owner asked for. It is a fourth
   period rather than a separate control so there is exactly one place the
   span is set.
   ============================================ */

export type TimesheetPeriod = CalendarPeriod | "custom";

const PERIODS: TimesheetPeriod[] = ["week", "fortnight", "month", "custom"];

const LABELS: Record<TimesheetPeriod, string> = { ...PERIOD_LABELS, custom: "Custom" };

/**
 * "This week" / "Last fortnight" / "Next month" when the visible span is the
 * one around today or its neighbours; otherwise nothing, and the dates speak.
 */
export function relativePeriodLabel(
    period: TimesheetPeriod,
    dates: string[],
    weekStartsOn: WeekStartDay
): string | null {
    if (period === "custom" || dates.length === 0) return null;
    const today = new Date();
    const same = (anchor: Date) => generateDateRange(anchor, period, weekStartsOn)[0] === dates[0];
    if (same(today)) return `This ${period}`;
    if (same(shiftAnchor(today, period, -1))) return `Last ${period}`;
    if (same(shiftAnchor(today, period, 1))) return `Next ${period}`;
    return null;
}

interface TimesheetRangePickerProps {
    period: TimesheetPeriod;
    onPeriodChange: (p: TimesheetPeriod) => void;
    anchor: Date;
    onAnchorChange: (d: Date) => void;
    customFrom: string;
    customTo: string;
    onCustomChange: (from: string, to: string) => void;
    weekStartsOn: WeekStartDay;
    /** The dates the page resolved from the above — what the label describes. */
    dates: string[];
    /**
     * The bar's third zone, on the right: the page's List / Calendar toggle.
     * Drawn here from `lg` up so the whole "lens" is one row; below that the
     * page draws it in its own row, where the phone's Generate button lives.
     */
    trailing?: React.ReactNode;
    className?: string;
}

const dateFieldClass =
    "h-9 w-[8.75rem] rounded-lg border border-[hsl(var(--input))] bg-[hsl(var(--card))] px-2 text-sm font-medium text-[hsl(var(--foreground))] tabular-nums transition-all focus:border-[hsl(var(--brand))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/20";

const navButtonClass =
    "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]";

export function TimesheetRangePicker({
    period,
    onPeriodChange,
    anchor,
    onAnchorChange,
    customFrom,
    customTo,
    onCustomChange,
    weekStartsOn,
    dates,
    trailing,
    className,
}: TimesheetRangePickerProps) {
    const relative = relativePeriodLabel(period, dates, weekStartsOn);
    const rangeLabel = getRangeLabel(dates);
    const inverted = period === "custom" && !!customFrom && !!customTo && customFrom > customTo;
    const isCurrent = relative?.startsWith("This") ?? false;

    return (
        <div
            className={cn(
                // A flat strip on a hairline, per the card rule: the bar is a
                // surface the controls sit on, not a control itself.
                "rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-2",
                // Three zones from lg: period | dates (centred) | view. Below
                // that the zones stack, each full width, in the same order.
                "grid grid-cols-1 gap-2 lg:grid-cols-[auto_1fr_auto] lg:items-center lg:gap-3",
                className
            )}
        >
            {/* Zone 1 — period. Four equal cells on a phone so the tap targets
                are the same size and the row reads as one control; natural
                width from sm up. */}
            <div
                role="group"
                aria-label="Period"
                className="grid grid-cols-4 rounded-lg bg-[hsl(var(--muted))] p-0.5 sm:inline-grid sm:w-fit sm:auto-cols-max sm:grid-flow-col"
            >
                {PERIODS.map(p => (
                    <button
                        key={p}
                        type="button"
                        onClick={() => onPeriodChange(p)}
                        aria-pressed={period === p}
                        className={cn(
                            "h-9 rounded-md px-3 text-xs font-semibold transition-all",
                            period === p
                                ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                        )}
                    >
                        {LABELS[p]}
                    </button>
                ))}
            </div>

            {/* Zone 2 — the dates. Centred in the bar, and the same height in
                both modes so switching to Custom moves nothing else. */}
            <div className="flex min-h-9 items-center justify-center">
                {period === "custom" ? (
                    // Two native date fields — the OS picker on a phone, the
                    // browser's on a desktop. "To" is bounded by "From" so an end
                    // before the start is prevented rather than reported.
                    <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1.5">
                        <label className="flex items-center gap-1.5 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                            <span className="sr-only sm:not-sr-only">From</span>
                            <input
                                type="date"
                                value={customFrom}
                                max={customTo || undefined}
                                onChange={e => onCustomChange(e.target.value, customTo)}
                                aria-label="Range start"
                                aria-invalid={inverted || undefined}
                                className={dateFieldClass}
                            />
                        </label>
                        <span aria-hidden="true" className="text-xs text-[hsl(var(--muted-foreground))]">–</span>
                        <label className="flex items-center gap-1.5 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                            <span className="sr-only sm:not-sr-only">To</span>
                            <input
                                type="date"
                                value={customTo}
                                min={customFrom || undefined}
                                onChange={e => onCustomChange(customFrom, e.target.value)}
                                aria-label="Range end"
                                aria-invalid={inverted || undefined}
                                className={dateFieldClass}
                            />
                        </label>
                        <span role="status" className="w-full text-center text-xs text-[hsl(var(--muted-foreground))] tabular-nums sm:w-auto sm:text-left">
                            {inverted
                                ? <span className="font-semibold text-[hsl(var(--danger-fg))]">End is before start</span>
                                : dates.length > 0
                                    ? `${dates.length} day${dates.length === 1 ? "" : "s"}`
                                    : "Pick both dates"}
                        </span>
                    </div>
                ) : (
                    <div className="flex w-full items-center justify-between gap-1 sm:w-auto sm:justify-center">
                        <button
                            type="button"
                            onClick={() => onAnchorChange(shiftAnchor(anchor, period, -1))}
                            aria-label={`Previous ${period}`}
                            className={navButtonClass}
                        >
                            <ChevronLeft size={18} aria-hidden="true" />
                        </button>

                        {/* The dates are the fact; "This week" is the orientation.
                            Fixed width so the arrows never shift as the label
                            changes length between "1 – 7 Sep" and "28 Sep – 4 Oct". */}
                        <span className="flex min-w-0 flex-col items-center text-center leading-tight sm:w-56">
                            <span className="truncate text-sm font-semibold tabular-nums text-[hsl(var(--foreground))]">
                                {rangeLabel}
                            </span>
                            {relative && (
                                <span className={cn(
                                    "text-[11px] font-medium",
                                    isCurrent ? "text-[hsl(var(--brand))]" : "text-[hsl(var(--muted-foreground))]"
                                )}>
                                    {relative}
                                </span>
                            )}
                        </span>

                        <button
                            type="button"
                            onClick={() => onAnchorChange(shiftAnchor(anchor, period, 1))}
                            aria-label={`Next ${period}`}
                            className={navButtonClass}
                        >
                            <ChevronRight size={18} aria-hidden="true" />
                        </button>

                        {/* A way back, not an action: outline, and disabled once
                            you are already here. The page's one blue button is
                            Generate. */}
                        <button
                            type="button"
                            onClick={() => onAnchorChange(new Date())}
                            disabled={isCurrent}
                            className={cn(
                                "ml-1 h-9 shrink-0 rounded-lg border border-[hsl(var(--border))] px-3 text-xs font-semibold transition-colors",
                                "text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]",
                                "disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
                            )}
                        >
                            Today
                        </button>
                    </div>
                )}
            </div>

            {/* Zone 3 — view. Only from lg; the page owns it below that. */}
            {trailing && <div className="hidden lg:flex lg:justify-end">{trailing}</div>}
        </div>
    );
}
