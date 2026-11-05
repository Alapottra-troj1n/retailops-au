"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, GraduationCap } from "lucide-react";
import { cn } from "@/lib/utils";
import { apiGet } from "@/lib/api-client";
import { MY_TRAINING_KEY, type MyTrainingData } from "@/components/training/types";

/**
 * "Required training" on a shift and on the dashboard (PDF §6: "Shift → Shift
 * Tasks, and optionally show Required Training based on Staff Role").
 *
 * Reads the same /api/training/me as My Training (one cache entry), and shows
 * nothing at all when the person has nothing outstanding — or when training
 * cannot be read — so it never gets in the way of the shift itself.
 */
export function TrainingDueBanner({ href = "/employee/training", className }: { href?: string; className?: string }) {
    const { data } = useQuery<MyTrainingData>({
        queryKey: MY_TRAINING_KEY,
        queryFn: () => apiGet<MyTrainingData>("/training/me"),
        staleTime: 60_000,
        retry: false,
    });

    const overdue = data?.overdue.length ?? 0;
    const todo = overdue + (data?.required.length ?? 0);
    if (todo === 0) return null;

    const next = data?.overdue[0] ?? data?.required[0];

    return (
        <Link
            href={href}
            className={cn(
                "flex items-center gap-3 rounded-xl border p-3.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                overdue > 0
                    ? "border-[hsl(var(--danger))]/30 bg-[hsl(var(--danger-light))] hover:bg-[hsl(var(--danger-light))]/70"
                    : "border-[hsl(var(--border))] bg-[hsl(var(--card))] hover:bg-[hsl(var(--muted))]/40",
                className
            )}
        >
            <span className={cn(
                "flex h-10 w-10 shrink-0 items-center justify-center rounded-full",
                overdue > 0 ? "bg-white/70 text-[hsl(var(--danger-fg))]" : "bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))]"
            )} aria-hidden="true">
                <GraduationCap size={18} />
            </span>
            <span className="min-w-0 flex-1">
                <span className={cn("block text-sm font-semibold", overdue > 0 ? "text-[hsl(var(--danger-fg))]" : "text-[hsl(var(--foreground))]")}>
                    Required training: {todo} to do{overdue > 0 ? `, ${overdue} overdue` : ""}
                </span>
                {next && <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">Next: {next.title}</span>}
            </span>
            <ChevronRight size={18} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
        </Link>
    );
}
