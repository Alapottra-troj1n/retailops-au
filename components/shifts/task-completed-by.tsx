"use client";

import { cn } from "@/lib/utils";

/**
 * "Done by Alex · 3 Sep" under a ticked shift task.
 *
 * A shift can change hands (reassign, swap, open-shift claim) after some of its
 * tasks were ticked. Those ticks are kept, so the list says who ticked them
 * rather than leaving the new person to wonder why their task is already done.
 */
const VERB: Record<string, string> = {
    done: "Done",
    not_done: "Marked not done",
    not_applicable: "Marked N/A",
};

export function TaskCompletedBy({
    task,
    className = "",
}: {
    task: { status?: string; completed_by_name?: string | null; completed_at?: string | null };
    className?: string;
}) {
    const verb = task.status ? VERB[task.status] : undefined;
    if (!verb || !task.completed_by_name) return null;

    const when = task.completed_at
        ? new Date(task.completed_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })
        : null;

    return (
        <p className={cn("text-[10px] font-medium text-slate-400 mt-0.5", className)}>
            {verb} by {task.completed_by_name}
            {when ? ` · ${when}` : ""}
        </p>
    );
}
