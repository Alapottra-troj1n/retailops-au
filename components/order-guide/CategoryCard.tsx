"use client";

import React from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Clock, CheckCircle2, AlertCircle, HelpCircle, Timer } from "lucide-react";
import Link from "next/link";
import { useCutoffCountdown } from "@/hooks/use-cutoff-countdown";
import { cn } from "@/lib/utils";

interface CategoryCardProps {
    categoryId: string;
    categoryName: string;
    defaultSupplierName?: string;
    cutoffTime?: string | null;
    totalItems: number;
    completedItems: number;
    issueCount: number;
    orderedCount?: number;
    notRequiredCount?: number;
    href: string;
}

export function CategoryCard({
    categoryId,
    categoryName,
    defaultSupplierName = "N/A",
    cutoffTime,
    totalItems,
    completedItems,
    issueCount,
    orderedCount = 0,
    notRequiredCount = 0,
    href
}: CategoryCardProps) {
    const percent = totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0;
    const orderedPercent = totalItems > 0 ? (orderedCount / totalItems) * 100 : 0;
    const issuePercent = totalItems > 0 ? (issueCount / totalItems) * 100 : 0;
    const notRequiredPercent = totalItems > 0 ? (notRequiredCount / totalItems) * 100 : 0;
    const isCompleted = completedItems === totalItems && totalItems > 0;
    const hasIssues = issueCount > 0;

    const cutoff = useCutoffCountdown(cutoffTime);

    const cutoffColorClass = {
        safe:    "text-green-600 dark:text-green-400",
        warning: "text-amber-600 dark:text-amber-400",
        urgent:  "text-red-600 dark:text-red-400 animate-pulse",
        passed:  "text-muted-foreground line-through",
        unknown: "text-muted-foreground",
    }[cutoff.status];

    const cutoffBgClass = {
        safe:    "bg-green-50/60 dark:bg-green-950/10 border-green-200 dark:border-green-900/30",
        warning: "bg-amber-50/60 dark:bg-amber-950/10 border-amber-200 dark:border-amber-900/30",
        urgent:  "bg-red-50/60 dark:bg-red-950/10 border-red-200 dark:border-red-900/30",
        passed:  "bg-muted/30 border-border",
        unknown: "bg-muted/30 border-border",
    }[cutoff.status];

    return (
        <Link href={href} className="block transition-all hover:scale-[1.01] active:scale-[0.99]">
            <Card className="h-full border border-[hsl(var(--border))] bg-[hsl(var(--card))] overflow-hidden hover:shadow-lg transition-shadow">
                <CardContent className="p-5 flex flex-col justify-between h-full space-y-4">
                    {/* Header */}
                    <div className="flex items-start justify-between">
                        <div className="space-y-1">
                            <h3 className="font-bold text-lg text-[hsl(var(--foreground))]">{categoryName}</h3>
                            <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                Supplier: <span className="font-medium text-foreground">{defaultSupplierName}</span>
                            </p>
                        </div>

                        {/* Status Icon */}
                        <div>
                            {isCompleted && !hasIssues ? (
                                <CheckCircle2 className="h-6 w-6 text-green-500 fill-green-50 dark:fill-green-950/20" />
                            ) : hasIssues ? (
                                <AlertCircle className="h-6 w-6 text-amber-500 fill-amber-50 dark:fill-amber-950/20" />
                            ) : (
                                <HelpCircle className="h-6 w-6 text-blue-500 fill-blue-50 dark:fill-blue-950/20" />
                            )}
                        </div>
                    </div>

                    {/* Progress Bar & Numbers */}
                    <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs font-semibold">
                            <span className="text-muted-foreground">Ordering Status</span>
                            <span className="text-foreground">
                                {isCompleted ? (
                                    <span>
                                        {orderedCount} ordered
                                        {issueCount > 0 && ` · ${issueCount} issue${issueCount > 1 ? 's' : ''}`}
                                        {notRequiredCount > 0 && ` · ${notRequiredCount} not needed`}
                                        {` (100% checked)`}
                                    </span>
                                ) : (
                                    <span>
                                        {completedItems} / {totalItems} items ({percent}% checked)
                                    </span>
                                )}
                            </span>
                        </div>
                        <div className="w-full h-2 bg-muted rounded-full overflow-hidden flex">
                            <div
                                className="h-full bg-green-500 transition-all duration-300"
                                style={{ width: `${orderedPercent}%` }}
                            />
                            <div
                                className="h-full bg-amber-500 transition-all duration-300"
                                style={{ width: `${issuePercent}%` }}
                            />
                            <div
                                className="h-full bg-slate-300 dark:bg-slate-700 transition-all duration-300"
                                style={{ width: `${notRequiredPercent}%` }}
                            />
                        </div>
                    </div>

                    {/* Footer Info */}
                    <div className="flex items-center justify-between pt-2 border-t">
                        {/* Live Cutoff Countdown Badge */}
                        <div className={cn(
                            "flex items-center gap-1.5 px-2 py-1 rounded-md border text-xs font-semibold",
                            cutoffBgClass,
                            cutoffColorClass
                        )}>
                            {cutoff.status === 'urgent' ? (
                                <Timer className="h-3.5 w-3.5 shrink-0" />
                            ) : (
                                <Clock className="h-3.5 w-3.5 shrink-0" />
                            )}
                            <span>
                                {cutoff.status === 'unknown'
                                    ? `Cutoff: ${cutoffTime ? cutoffTime.substring(0, 5) : 'N/A'}`
                                    : cutoff.status === 'passed'
                                    ? `Cutoff passed (${cutoffTime ? cutoffTime.substring(0, 5) : ''})`
                                    : `${cutoffTime ? cutoffTime.substring(0, 5) : ''} — ${cutoff.label}`
                                }
                            </span>
                        </div>

                        {hasIssues && (
                            <span className="text-red-500 font-medium text-xs">
                                {issueCount} blocked item{issueCount > 1 ? "s" : ""}
                            </span>
                        )}
                    </div>
                </CardContent>
            </Card>
        </Link>
    );
}

