"use client";

import React from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Clock, CheckCircle2, AlertCircle, HelpCircle, Timer, Trash2 } from "lucide-react";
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
    onDelete?: (e: React.MouseEvent) => void;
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
    href,
    onDelete,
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
        <Link href={href} className="block h-full transition-all hover:scale-[1.01] active:scale-[0.99]">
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

                        {/* Status Icon & Delete Button */}
                        <div className="flex items-center gap-2">
                            {onDelete && (
                                <button
                                    onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        onDelete(e);
                                    }}
                                    className="p-1.5 text-muted-foreground hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/20 rounded-lg transition-colors"
                                    title="Delete Checklist Category"
                                >
                                    <Trash2 className="h-4 w-4" />
                                </button>
                            )}
                            {isCompleted && !hasIssues ? (
                                <CheckCircle2 className="h-6 w-6 text-green-500 fill-green-50 dark:fill-green-950/20" />
                            ) : hasIssues ? (
                                <AlertCircle className="h-6 w-6 text-amber-500 fill-amber-50 dark:fill-amber-950/20" />
                            ) : (
                                <HelpCircle className="h-6 w-6 text-blue-500 fill-blue-50 dark:fill-blue-950/20" />
                            )}
                        </div>
                    </div>

                    {/* Item Count Label */}
                    <div className="text-xs font-semibold text-muted-foreground flex items-center justify-between">
                        <span>Items Count</span>
                        <span className="text-foreground font-extrabold">{totalItems} items</span>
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
