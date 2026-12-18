"use client";

import { CalendarClock, Info } from "lucide-react";
import { NewFeatureBadge } from "@/components/sales-entry/sales-entry-badges";
import { cn } from "@/lib/utils";
import { describeDueTime } from "@/lib/scheduled-tasks";

/* ============================================
   When a Monthly template runs (Task_Scheduling_Plan.md phase 4) — one block
   for the create and edit template dialogs on both Task Management pages.

     On one day      the old way: its tasks go on every shift on that day of
                     the month.
     By a deadline   new (migration 069): any day from day X to day Y, due by
                     a time on day Y. Shared — done once for the shop — shown
                     on every shift in the window, carried over (overdue)
                     until done, never blocks clock-out.
   ============================================ */

export interface MonthlyWindowDraft {
    mode: "day" | "window";
    start_day: number;
    due_day: number;
    due_time: string;
}

export const DEFAULT_MONTHLY_WINDOW: MonthlyWindowDraft = { mode: "day", start_day: 1, due_day: 15, due_time: "17:00" };

/** The draft from a stored template (a window means "By a deadline"). */
export function windowDraftOf(t: { window_start_day?: number | null; window_due_day?: number | null; window_due_time?: string | null } | null | undefined): MonthlyWindowDraft {
    if (t?.window_start_day && t.window_due_day && t.window_due_time) {
        return { mode: "window", start_day: t.window_start_day, due_day: t.window_due_day, due_time: String(t.window_due_time).slice(0, 5) };
    }
    return DEFAULT_MONTHLY_WINDOW;
}

/** What the template API wants for the draft: the window, or nulls for "On one day". */
export function windowPayload(d: MonthlyWindowDraft) {
    return d.mode === "window"
        ? { window_start_day: d.start_day, window_due_day: d.due_day, window_due_time: d.due_time }
        : { window_start_day: null, window_due_day: null, window_due_time: null };
}

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;
const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);
const SELECT = "w-full rounded-xl border border-[hsl(var(--border))] bg-transparent p-2.5 text-sm focus:ring-2 focus:ring-[hsl(var(--brand))]/20 focus:border-[hsl(var(--brand))] outline-none font-bold";
const LABEL = "text-xs font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-widest block";

export function MonthlyScheduleFields({
    day,
    onDayChange,
    window: w,
    onWindowChange,
    idPrefix,
}: {
    day: string;
    onDayChange: (day: string) => void;
    window: MonthlyWindowDraft;
    onWindowChange: (next: MonthlyWindowDraft) => void;
    idPrefix: string;
}) {
    const set = (patch: Partial<MonthlyWindowDraft>) => {
        const next = { ...w, ...patch };
        // Keep the window the right way round.
        if (next.due_day < next.start_day) {
            if (patch.start_day !== undefined) next.due_day = next.start_day;
            else next.start_day = next.due_day;
        }
        onWindowChange(next);
    };

    return (
        <div className="space-y-3 animate-in fade-in duration-200">
            <div role="radiogroup" aria-label="How this monthly template runs" className="grid grid-cols-2 gap-2">
                {([
                    { mode: "day", title: "On one day", hint: "Every shift on that day" },
                    { mode: "window", title: "By a deadline", hint: "Once for the shop, any day in a window" },
                ] as const).map((o) => (
                    <button
                        key={o.mode}
                        type="button"
                        role="radio"
                        aria-checked={w.mode === o.mode}
                        onClick={() => onWindowChange({ ...w, mode: o.mode })}
                        className={cn(
                            "rounded-xl border p-2.5 text-left transition-colors",
                            w.mode === o.mode
                                ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand))]/10"
                                : "border-[hsl(var(--border))] hover:bg-[hsl(var(--muted))]/40",
                        )}
                    >
                        <span className="flex items-center gap-1.5 text-sm font-bold text-[hsl(var(--foreground))]">
                            {o.title} {o.mode === "window" && <NewFeatureBadge feature="monthly_window" />}
                        </span>
                        <span className="block text-xs text-[hsl(var(--muted-foreground))]">{o.hint}</span>
                    </button>
                ))}
            </div>

            {w.mode === "day" ? (
                <div className="space-y-1.5">
                    <label htmlFor={`${idPrefix}-day`} className={LABEL}>Scheduled Day of Month</label>
                    <select id={`${idPrefix}-day`} value={day} onChange={(e) => onDayChange(e.target.value)} className={SELECT}>
                        {DAYS.map((d) => <option key={d} value={d.toString()}>{ordinal(d)}</option>)}
                    </select>
                </div>
            ) : (
                <>
                    <div className="grid grid-cols-3 gap-2">
                        <div className="space-y-1.5">
                            <label htmlFor={`${idPrefix}-from`} className={LABEL}>From day</label>
                            <select id={`${idPrefix}-from`} value={w.start_day} onChange={(e) => set({ start_day: Number(e.target.value) })} className={SELECT}>
                                {DAYS.map((d) => <option key={d} value={d}>{ordinal(d)}</option>)}
                            </select>
                        </div>
                        <div className="space-y-1.5">
                            <label htmlFor={`${idPrefix}-due`} className={LABEL}>Due day</label>
                            <select id={`${idPrefix}-due`} value={w.due_day} onChange={(e) => set({ due_day: Number(e.target.value) })} className={SELECT}>
                                {DAYS.map((d) => <option key={d} value={d}>{ordinal(d)}</option>)}
                            </select>
                        </div>
                        <div className="space-y-1.5">
                            <label htmlFor={`${idPrefix}-time`} className={LABEL}>Due by</label>
                            <input
                                id={`${idPrefix}-time`}
                                type="time"
                                value={w.due_time}
                                onChange={(e) => e.target.value && set({ due_time: e.target.value })}
                                className={SELECT}
                            />
                        </div>
                    </div>
                    <div className="flex gap-2 rounded-xl bg-[hsl(var(--info-light))] p-3 text-xs leading-relaxed text-[hsl(var(--info-fg))]">
                        <Info size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                        <div className="space-y-1">
                            <p className="flex items-center gap-1 font-semibold">
                                <CalendarClock size={13} aria-hidden="true" />
                                From the {ordinal(w.start_day)} to the {ordinal(w.due_day)}, due by {describeDueTime(w.due_time)} on the {ordinal(w.due_day)}
                                {w.due_day >= 29 ? " (or the month's last day)" : ""}.
                            </p>
                            <p>Each task is done <strong>once for the shop</strong>: it shows on every shift in the window until someone does it.</p>
                            <p>Not done by the deadline? It stays on shifts as <strong>overdue</strong> until it is, and you get an alert, then a daily reminder. It never stops anyone clocking out.</p>
                            <p>Staff are reminded on the last 2 days of the window.</p>
                        </div>
                    </div>
                </>
            )}
        </div>
    );
}
