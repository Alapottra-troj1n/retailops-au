"use client";

/**
 * The owner dashboard's one filter row. Every card below it reads the same
 * range, so there are no per-card period pills.
 */

import React, { useState } from "react";
import { ChevronLeft, ChevronRight, CalendarRange } from "lucide-react";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
    DASHBOARD_PERIODS,
    DASHBOARD_PERIOD_LABELS,
    normaliseCustomRange,
    type DashboardPeriod,
} from "@/lib/dashboard-period";
import { MAX_CUSTOM_RANGE_DAYS } from "@/lib/calendar-period";

export interface PeriodFilterValue {
    period: DashboardPeriod;
    /** A date inside the wanted period; null means "the period containing today". */
    anchor: string | null;
    customFrom: string;
    customTo: string;
}

export function PeriodFilter({
    value,
    onChange,
    title,
    isCurrent,
    onStep,
    busy,
}: {
    value: PeriodFilterValue;
    onChange: (next: PeriodFilterValue) => void;
    /** The resolved range as words, from the report ("3–9 Nov 2026"). */
    title: string | null;
    /** The selected period contains today. */
    isCurrent: boolean;
    onStep: (dir: 1 | -1) => void;
    busy: boolean;
}) {
    const [customOpen, setCustomOpen] = useState(false);
    const [draftFrom, setDraftFrom] = useState(value.customFrom);
    const [draftTo, setDraftTo] = useState(value.customTo);

    // Seed the drafts each time the picker opens, so a cancelled edit is dropped.
    const openCustom = (open: boolean) => {
        if (open) {
            setDraftFrom(value.customFrom);
            setDraftTo(value.customTo);
        }
        setCustomOpen(open);
    };

    const draftRange = normaliseCustomRange(draftFrom, draftTo);
    const isCustom = value.period === "custom";

    const pick = (period: DashboardPeriod) => {
        if (period === "custom") {
            openCustom(true);
            return;
        }
        onChange({ ...value, period });
    };

    const applyCustom = () => {
        if (!draftRange) return;
        onChange({ ...value, period: "custom", customFrom: draftRange.from, customTo: draftRange.to });
        setCustomOpen(false);
    };

    return (
        <div className="mb-4 flex flex-col gap-3 sm:mb-6 lg:flex-row lg:items-center lg:justify-between">
            {/* Period picker. Phone: a 4-column grid so all seven options are on
                screen at a thumb-sized 40px (a sideways-scrolling strip hid
                Yearly and Custom). From 640px: one segmented row. */}
            <div
                role="radiogroup"
                aria-label="Report period"
                className="grid grid-cols-4 gap-1 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/50 p-1 sm:inline-flex sm:self-start"
            >
                {DASHBOARD_PERIODS.filter((p) => p !== "custom").map((p) => (
                    <button
                        key={p}
                        type="button"
                        role="radio"
                        aria-checked={value.period === p}
                        onClick={() => pick(p)}
                        className={cn(
                                "inline-flex min-h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-semibold transition-colors sm:min-h-8 sm:px-3",
                                value.period === p ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-xs"
                                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                            )}
                    >
                        {DASHBOARD_PERIOD_LABELS[p]}
                    </button>
                ))}

                <Popover open={customOpen} onOpenChange={openCustom}>
                    <PopoverTrigger asChild>
                        <button
                            type="button"
                            role="radio"
                            aria-checked={isCustom}
                            className={cn(
                                "inline-flex min-h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-semibold transition-colors sm:min-h-8 sm:px-3",
                                isCustom ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-xs"
                                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                            )}
                        >
                            <CalendarRange size={13} aria-hidden />
                            Custom
                        </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" collisionPadding={16} className="w-[min(18rem,calc(100vw-2rem))] rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4 shadow-xl">
                        <p className="mb-3 text-sm font-semibold text-[hsl(var(--foreground))]">Custom date range</p>
                        <div className="space-y-3">
                            <Input label="From" type="date" value={draftFrom} onChange={(e) => setDraftFrom(e.target.value)} />
                            <Input label="To" type="date" value={draftTo} onChange={(e) => setDraftTo(e.target.value)} />
                        </div>
                        <p className="mt-2 text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
                            Up to {MAX_CUSTOM_RANGE_DAYS} days. Up to 31 days shows a bar per day, up to 92 a bar per week, and longer a bar per month.
                        </p>
                        <div className="mt-4 grid grid-cols-2 gap-2 sm:flex sm:justify-end">
                            <Button variant="ghost" className="h-11 sm:h-8" size="sm" onClick={() => setCustomOpen(false)}>Cancel</Button>
                            <Button className="h-11 sm:h-8" size="sm" onClick={applyCustom} disabled={!draftRange}>Apply</Button>
                        </div>
                    </PopoverContent>
                </Popover>
            </div>

            {/* Range title with prev / next: full width on a phone, arrows at the edges. */}
            <div className="flex items-center gap-2">
                {!isCustom && (
                    <Button variant="outline" size="icon" className="h-10 w-10 shrink-0" onClick={() => onStep(-1)} aria-label="Previous period">
                        <ChevronLeft size={18} />
                    </Button>
                )}
                <div className="min-w-0 flex-1 text-center lg:min-w-44" aria-live="polite">
                    <p className={cn("truncate text-sm font-semibold text-[hsl(var(--foreground))]", busy && "opacity-60")}>
                        {title ?? "—"}
                    </p>
                    {!isCustom && !isCurrent && (
                        <button
                            type="button"
                            onClick={() => onChange({ ...value, anchor: null })}
                            className="text-xs font-semibold text-[hsl(var(--brand))] hover:text-[hsl(var(--brand-hover))]"
                        >
                            Back to today
                        </button>
                    )}
                </div>
                {!isCustom && (
                    <Button variant="outline" size="icon" className="h-10 w-10 shrink-0" onClick={() => onStep(1)} aria-label="Next period">
                        <ChevronRight size={18} />
                    </Button>
                )}
            </div>
        </div>
    );
}
