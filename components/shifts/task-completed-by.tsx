"use client";

import { cn } from "@/lib/utils";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { formatInTimezone } from "@/lib/timezone-utils";

/**
 * "Done by Alex · 3 Sep, 2:15 pm" under a ticked shift task.
 *
 * A shift can change hands (reassign, swap, open-shift claim) after some of its
 * tasks were ticked. Those ticks are kept, so the list says who ticked them
 * rather than leaving the new person to wonder why their task is already done.
 *
 * The time it was ticked (2026-12-16) is shown in the business's own timezone,
 * like the roster, so a manager in another city reads the shop's clock.
 */
const VERB: Record<string, string> = {
    done: "Done",
    not_done: "Marked not done",
    not_applicable: "Marked N/A",
};

/** "3 Sep, 2:15 pm" in the business timezone; null when the time is missing or bad. */
export function taskTickedAt(completedAt: string | null | undefined, timeZone: string): string | null {
    if (!completedAt || isNaN(new Date(completedAt).getTime())) return null;
    const day = formatInTimezone(completedAt, { day: "numeric", month: "short" }, timeZone);
    const time = formatInTimezone(completedAt, { hour: "numeric", minute: "2-digit", hour12: true }, timeZone).toLowerCase();
    return `${day}, ${time}`;
}

export function TaskCompletedBy({
    task,
    className = "",
}: {
    task: { status?: string; completed_by_name?: string | null; completed_at?: string | null };
    className?: string;
}) {
    const { businessTimezone } = useBusinessTimezone();
    const verb = task.status ? VERB[task.status] : undefined;
    const when = taskTickedAt(task.completed_at, businessTimezone);
    // Nothing to say without a name or a time (older ticks may have neither).
    if (!verb || (!task.completed_by_name && !when)) return null;

    return (
        <p className={cn("text-[10px] font-medium text-slate-400 mt-0.5", className)}>
            {verb}
            {task.completed_by_name ? ` by ${task.completed_by_name}` : ""}
            {when && (
                <>
                    {" · "}
                    <time dateTime={task.completed_at ?? undefined}>{when}</time>
                </>
            )}
        </p>
    );
}
