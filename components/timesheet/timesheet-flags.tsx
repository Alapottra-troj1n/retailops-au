"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
    AlertTriangle,
    CalendarOff,
    Clock,
    Info,
    LogIn,
    LogOut,
    Wand2,
} from "lucide-react";

/* ============================================
   TimesheetFlags — the engine's warnings, made legible

   `lib/timesheet-engine.ts` writes `flags` as a comma-joined string
   ("Late Clock-in, 2.00h Over Roster"). Every page split that inline and
   printed the raw text, inside a panel that only opened on tap — so on a phone
   the warnings were invisible. They exist precisely to be seen.
   ============================================ */

type Severity = "danger" | "warning" | "info" | "neutral";

interface FlagSpec {
    severity: Severity;
    Icon: React.ComponentType<{ size?: number | string; className?: string }>;
    /** Shown on hover/focus. Says what to DO, not just what happened. */
    hint: string;
}

/**
 * Matched longest-prefix-first so `"2.00h Over Roster"` resolves without needing
 * an entry per value.
 */
const FLAG_SPECS: Array<[string, FlagSpec]> = [
    ["Absent", {
        severity: "danger",
        Icon: AlertTriangle,
        hint: "Rostered but no attendance recorded. Check whether they worked.",
    }],
    ["No Pay Rate Set", {
        severity: "danger",
        Icon: AlertTriangle,
        hint: "This employee has no pay rate on file, so the hours cannot be valued. Add a rate on their profile.",
    }],
    ["Rate Outside Effective Range", {
        severity: "warning",
        Icon: Info,
        hint: "No pay rate covers this date, so the earliest on file was used. Check the rate's effective dates.",
    }],
    ["On Leave", {
        severity: "info",
        Icon: CalendarOff,
        hint: "Approved leave. Recorded here for completeness and paid through payroll, not from this timesheet.",
    }],
    ["Split Across Days", {
        severity: "info",
        Icon: Info,
        hint: "This shift crossed midnight, so each part was paid at its own day's rate.",
    }],
    ["Auto-filled Clock-out", {
        severity: "warning",
        Icon: Wand2,
        hint: "No clock-out was recorded, so the rostered finish time was used. Confirm before approving.",
    }],
    ["Forgot Clock-out", {
        severity: "danger",
        Icon: AlertTriangle,
        hint: "No clock-out and no rostered finish, so no hours could be calculated.",
    }],
    ["Late Clock-in", { severity: "warning", Icon: LogIn, hint: "Started more than 5 minutes after the rostered time." }],
    ["Early Clock-in", { severity: "neutral", Icon: LogIn, hint: "Started more than 5 minutes before the rostered time." }],
    ["Late Clock-out", { severity: "neutral", Icon: LogOut, hint: "Finished more than 5 minutes after the rostered time." }],
    ["Early Clock-out", { severity: "warning", Icon: LogOut, hint: "Finished more than 5 minutes before the rostered time." }],
    ["Unscheduled Work", { severity: "warning", Icon: Clock, hint: "Worked without a rostered shift." }],
    ["Over Rostered Hours", {
        severity: "neutral",
        Icon: Clock,
        hint: "Worked longer than rostered. Paid at ordinary rates — this is not award overtime.",
    }],
    ["Over Roster", {
        severity: "neutral",
        Icon: Clock,
        hint: "Hours beyond the roster, paid at ordinary rates.",
    }],
    ["Evening Rate", { severity: "info", Icon: Clock, hint: "Part of this shift fell inside the evening window." }],
];

/** Unknown flags still render — a future engine flag must never show as nothing. */
const FALLBACK: FlagSpec = { severity: "neutral", Icon: Info, hint: "" };

function specFor(flag: string): FlagSpec {
    const match = FLAG_SPECS.find(([key]) => flag.includes(key));
    return match ? match[1] : FALLBACK;
}

const VARIANT: Record<Severity, "danger" | "warning" | "default" | "secondary"> = {
    danger: "danger",
    warning: "warning",
    info: "default",
    neutral: "secondary",
};

/** Most serious first, so a truncated list keeps what matters. */
const SEVERITY_ORDER: Record<Severity, number> = { danger: 0, warning: 1, info: 2, neutral: 3 };

export function parseFlags(flags: string | null | undefined): string[] {
    if (!flags) return [];
    return flags
        .split(",")
        .map(f => f.trim())
        .filter(Boolean)
        .sort((a, b) => SEVERITY_ORDER[specFor(a).severity] - SEVERITY_ORDER[specFor(b).severity]);
}

export function hasWarning(flags: string | null | undefined): boolean {
    return parseFlags(flags).some(f => {
        const s = specFor(f).severity;
        return s === "danger" || s === "warning";
    });
}

interface TimesheetFlagsProps {
    flags: string | null | undefined;
    /** Cap shown on dense surfaces; the rest collapse into a `+n` chip. */
    max?: number;
    className?: string;
}

export function TimesheetFlags({ flags, max, className }: TimesheetFlagsProps) {
    const parsed = parseFlags(flags);
    if (parsed.length === 0) return null;

    const shown = max ? parsed.slice(0, max) : parsed;
    const hidden = parsed.length - shown.length;

    return (
        // Wraps rather than truncating: a warning cut off mid-word is worse than
        // a taller row, and these must survive 200% text zoom.
        <div className={cn("flex flex-wrap items-center gap-1", className)}>
            {shown.map(flag => {
                const { severity, Icon, hint } = specFor(flag);
                return (
                    <Badge
                        key={flag}
                        variant={VARIANT[severity]}
                        className="gap-1 py-1 max-w-full"
                        title={hint || undefined}
                    >
                        {/* Icon plus text, never colour alone — colour is not
                            available to every reader. */}
                        <Icon size={11} className="shrink-0" aria-hidden="true" />
                        <span className="truncate">{flag}</span>
                    </Badge>
                );
            })}

            {hidden > 0 && (
                // Not a silent truncation: the count is stated, and the full list
                // is one tap away in the detail dialog.
                <Badge variant="secondary" className="py-1" title={parsed.slice(shown.length).join(", ")}>
                    +{hidden} more
                </Badge>
            )}
        </div>
    );
}


/* ── Compact: one chip per row ──────────────────────────── */

/** Chip colours by severity: the wash with its -fg text tone (Text-Tone Rule). */
const CHIP_TONE: Record<Severity, string> = {
    danger: "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",
    warning: "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]",
    info: "bg-[hsl(var(--info-light))] text-[hsl(var(--info-fg))]",
    // Same darker neutral as the secondary Badge: muted-foreground is 4.3:1 here.
    neutral: "bg-[hsl(var(--muted))] text-[hsl(215_20%_40%)]",
};

/** The icon colour inside the popover list: the raw accent, as icons may use it. */
const ICON_TONE: Record<Severity, string> = {
    danger: "text-[hsl(var(--danger))]",
    warning: "text-[hsl(var(--warning))]",
    info: "text-[hsl(var(--info))]",
    neutral: "text-[hsl(var(--muted-foreground))]",
};

/**
 * The Notes cell on the desktop table.
 *
 * The full chips ran two flags plus "+n more" across the row, which made Notes
 * the widest column and pushed the table into a horizontal scroll. This keeps
 * one chip: the most serious flag's icon and a short label, plus a count when
 * there is more than one. Pressing it opens the full list with what to do
 * about each, so nothing is hidden, only folded.
 *
 * Stops propagation: the row's onClick opens the detail sheet, and opening the
 * list must not open that on top of it.
 */
export function TimesheetFlagsCompact({ flags }: { flags: string | null | undefined }) {
    const parsed = parseFlags(flags);
    if (parsed.length === 0) {
        return <span className="text-[hsl(var(--muted-foreground))]" aria-label="No notes">—</span>;
    }

    const top = specFor(parsed[0]);
    const TopIcon = top.Icon;
    const more = parsed.length - 1;

    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    onClick={e => e.stopPropagation()}
                    aria-label={`${parsed.length} note${parsed.length === 1 ? "" : "s"}: ${parsed.join(", ")}`}
                    title={parsed.join(", ")}
                    className={cn(
                        "inline-flex h-7 max-w-[10.5rem] items-center gap-1 rounded-full px-2 text-xs font-medium transition-[filter] hover:brightness-95 xl:px-2.5",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/20 focus-visible:ring-offset-2",
                        CHIP_TONE[top.severity]
                    )}
                >
                    <TopIcon size={12} className="shrink-0" aria-hidden="true" />
                    {/* Below xl the label folds away: icon and count only, so the
                        column holds at laptop width. The name is in aria-label,
                        the tooltip and the list this opens. */}
                    <span className="hidden truncate xl:inline">{parsed[0]}</span>
                    {more > 0 && <span className="shrink-0 tabular-nums font-semibold">+{more}</span>}
                </button>
            </PopoverTrigger>
            <PopoverContent
                align="start"
                onClick={e => e.stopPropagation()}
                className="w-80 rounded-xl border-[hsl(var(--border))] bg-[hsl(var(--card))] p-0 text-[hsl(var(--foreground))] shadow-lg"
            >
                <p className="border-b border-[hsl(var(--border))] px-4 py-2.5 text-sm font-semibold">
                    {parsed.length === 1 ? "1 note" : `${parsed.length} notes`}
                </p>
                <ul className="max-h-72 divide-y divide-[hsl(var(--border))] overflow-y-auto">
                    {parsed.map(flag => {
                        const { severity, Icon, hint } = specFor(flag);
                        return (
                            <li key={flag} className="flex gap-2.5 px-4 py-2.5">
                                <Icon size={14} className={cn("mt-0.5 shrink-0", ICON_TONE[severity])} aria-hidden="true" />
                                <div className="min-w-0">
                                    <p className="text-sm font-medium">{flag}</p>
                                    {hint && <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">{hint}</p>}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            </PopoverContent>
        </Popover>
    );
}
