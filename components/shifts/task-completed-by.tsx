"use client";

import * as React from "react";
import { CalendarClock, Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { formatInTimezone, getDateInTimezone, getTimeInTimezone } from "@/lib/timezone-utils";
import { businessNow } from "@/lib/business-time";
import { describeDueTime, describeLateness, shopTaskState, type ShopTaskKind } from "@/lib/scheduled-tasks";

/**
 * "Done by Alex · 3 Sep, 2:15 pm" under a ticked shift task.
 *
 * A shift can change hands (reassign, swap, open-shift claim) after some of its
 * tasks were ticked. Those ticks are kept, so the list says who ticked them
 * rather than leaving the new person to wonder why their task is already done.
 *
 * The time it was ticked (2026-12-16) is shown in the business's own timezone,
 * like the roster, so a manager in another city reads the shop's clock.
 *
 * Shared tasks (migration 069, 2026-12-17) also get a line saying when they
 * are due — "Due 12:00 pm", "Overdue · was due 12:00 pm", "Monthly · due
 * 15 Dec" — and, once done, whether it was on time and the late reason.
 * Rendered wherever this line already was: My Shifts, roster and attendance.
 */
const VERB: Record<string, string> = {
    done: "Done",
    not_done: "Marked not done",
    not_applicable: "Marked N/A",
};

/** What the task list API adds to a shared task's copy (GET /api/shift/[id]/checklist). */
export interface ShopInfo {
    kind: ShopTaskKind;
    occurrence_key: string;
    opens_local: string;
    due_local: string;
    overdue_local: string;
    late_reason?: string | null;
}

/** "3 Sep, 2:15 pm" in the business timezone; null when the time is missing or bad. */
export function taskTickedAt(completedAt: string | null | undefined, timeZone: string): string | null {
    if (!completedAt || isNaN(new Date(completedAt).getTime())) return null;
    const day = formatInTimezone(completedAt, { day: "numeric", month: "short" }, timeZone);
    const time = formatInTimezone(completedAt, { hour: "numeric", minute: "2-digit", hour12: true }, timeZone).toLowerCase();
    return `${day}, ${time}`;
}

/** The shop's clock, "YYYY-MM-DDTHH:mm:ss", ticking every 30 seconds so "Due now" turns "Overdue" on its own. */
export function useBusinessClock(): string {
    const { businessTimezone } = useBusinessTimezone();
    const [now, setNow] = React.useState(() => businessNow(businessTimezone));
    React.useEffect(() => {
        const tick = () => setNow(businessNow(businessTimezone));
        tick();
        const id = window.setInterval(tick, 30_000);
        return () => window.clearInterval(id);
    }, [businessTimezone]);
    return now;
}

const dayLabel = (local: string) =>
    new Date(`${local.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
const clockOf = (local: string) => describeDueTime(String(local).replace(" ", "T").slice(11, 16));

/** The due line for a shared task. Exported for screens that show it on its own (kiosk, audit). */
export function TaskScheduleTag({ shop, status, reason, className = "" }: { shop: ShopInfo; status?: string; reason?: string | null; className?: string }) {
    const now = useBusinessClock();
    const state = shopTaskState({ ...shop, status: status ?? "pending", reason }, now);
    const due = shop.kind === "monthly" ? `${dayLabel(shop.due_local)}, ${clockOf(shop.due_local)}` : clockOf(shop.due_local);
    const name = shop.kind === "monthly" ? "Monthly" : shop.occurrence_key === "start" ? `Start of day (${due})` : `${due} check`;
    const Icon = shop.kind === "monthly" ? CalendarClock : Clock;

    let text: string;
    let tone: string;
    if (state === "done" || state === "answered") {
        text = shop.kind === "monthly" ? `Monthly · was due ${due}` : name;
        tone = "text-[hsl(var(--muted-foreground))]";
    } else if (state === "overdue") {
        text = shop.kind === "monthly" ? `Monthly · overdue since ${dayLabel(shop.due_local)}` : `Overdue · was due ${due}`;
        tone = "text-[hsl(var(--danger))] font-bold";
    } else if (state === "upcoming") {
        text = shop.kind === "monthly" ? `Monthly · opens ${dayLabel(shop.opens_local)}` : `${name} · opens ${clockOf(shop.opens_local)}`;
        tone = "text-[hsl(var(--muted-foreground))]";
    } else if (now >= shop.due_local.replace(" ", "T")) {
        text = `Due now · ${due}`;
        tone = "text-[hsl(var(--warning-fg))] font-bold";
    } else {
        text = shop.kind === "monthly" ? `Monthly · due ${due}` : `Due ${due}`;
        tone = "text-[hsl(var(--brand))] font-semibold";
    }

    return (
        <p className={cn("mt-0.5 flex items-center gap-1 text-[10px]", tone, className)}>
            <Icon size={11} aria-hidden="true" className="shrink-0" />
            <span>{text}</span>
            {state !== "done" && state !== "answered" && <span className="font-normal text-[hsl(var(--muted-foreground))]">· shared, once for the shop</span>}
        </p>
    );
}

export function TaskCompletedBy({
    task,
    className = "",
}: {
    task: { status?: string; completed_by_name?: string | null; completed_at?: string | null; reason?: string | null; shop?: ShopInfo | null };
    className?: string;
}) {
    const { businessTimezone } = useBusinessTimezone();
    const verb = task.status ? VERB[task.status] : undefined;
    const when = taskTickedAt(task.completed_at, businessTimezone);
    const shop = task.shop ?? null;

    // A done shared task also says whether it was on time.
    let lateness: string | null = null;
    if (shop && task.status === "done" && task.completed_at) {
        const doneLocal = `${getDateInTimezone(task.completed_at, businessTimezone)}T${getTimeInTimezone(task.completed_at, businessTimezone)}:00`;
        lateness = describeLateness(shop.due_local.replace(" ", "T"), doneLocal);
    }

    const tag = shop ? <TaskScheduleTag shop={shop} status={task.status} reason={task.reason} /> : null;
    // Nothing to say without a name or a time (older ticks may have neither).
    if (!verb || (!task.completed_by_name && !when)) return tag;

    return (
        <>
            {tag}
            <p className={cn("text-[10px] font-medium text-slate-400 mt-0.5", className)}>
                {verb}
                {task.completed_by_name ? ` by ${task.completed_by_name}` : ""}
                {when && (
                    <>
                        {" · "}
                        <time dateTime={task.completed_at ?? undefined}>{when}</time>
                    </>
                )}
                {lateness && (
                    <span className={lateness === "on time" ? "" : "font-semibold text-[hsl(var(--warning-fg))]"}>{` · ${lateness}`}</span>
                )}
            </p>
            {shop?.late_reason && (
                <p className="text-[10px] italic text-slate-500">Late reason: “{shop.late_reason}”</p>
            )}
        </>
    );
}
