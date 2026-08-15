"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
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
