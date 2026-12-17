"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { apiGet } from "@/lib/api-client";
import { describeDueTime } from "@/lib/scheduled-tasks";

/**
 * "No one is rostered at 12:00 pm on Sun 21 Dec, so the fridge check can't
 * be done." Shown above a template's tasks in Task Management when one of its
 * timed checks falls in the next 7 days at a time nobody is working
 * (Task_Scheduling_Plan.md). Nothing is shown when every check is covered.
 */
type Gap = { date: string; time: string; task_text: string };

const dayLabel = (date: string) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export function TemplateCoverageWarning({ templateId }: { templateId: string }) {
    const { data } = useQuery({
        queryKey: ["template-coverage", templateId],
        queryFn: () => apiGet<{ days: number; gaps: Gap[] }>(`/checklist-templates/${templateId}/coverage`),
        staleTime: 60_000,
    });
    const gaps = data?.gaps ?? [];
    if (gaps.length === 0) return null;
    const shown = gaps.slice(0, 4);

    return (
        <div role="status" className="mx-3 mt-3 shrink-0 rounded-xl border border-[hsl(var(--warning))]/40 bg-[hsl(var(--warning-light))] p-3 text-xs text-[hsl(var(--warning-fg))] sm:mx-4">
            <p className="flex items-center gap-1.5 font-bold">
                <AlertTriangle size={14} aria-hidden="true" />
                Nobody is rostered for {gaps.length === 1 ? "a check" : `${gaps.length} checks`} in the next {data?.days ?? 7} days
            </p>
            <ul className="mt-1.5 space-y-0.5 pl-5">
                {shown.map((g) => (
                    <li key={`${g.date}-${g.time}-${g.task_text}`} className="list-disc">
                        No one at {describeDueTime(g.time)} on {dayLabel(g.date)}, so “{g.task_text}” can&apos;t be done.
                    </li>
                ))}
                {gaps.length > shown.length && <li className="list-disc">and {gaps.length - shown.length} more.</li>}
            </ul>
            <p className="mt-1.5">Add a shift that covers the time on the roster, or change the check&apos;s time.</p>
        </div>
    );
}
