"use client";

import { Bell, Copy, ListChecks, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ShiftSelectionBarProps {
    count: number;
    onCopy: () => void;
    /** Omit when the current user may not delete shifts. */
    onDelete?: () => void;
    /** Number of drafts in the selection; the Publish action shows only when > 0. */
    draftCount?: number;
    /** Omit when the current user may not publish shifts. */
    onPublish?: () => void;
    onClear: () => void;
    busy?: boolean;
}

/**
 * Floating action bar shown while shifts are selected on the roster.
 *
 * Phone: docked above the bottom navigation, kept clear of the floating
 * "add shift" button on the right. Larger screens: centred pill at the bottom.
 */
export function ShiftSelectionBar({ count, onCopy, onDelete, draftCount = 0, onPublish, onClear, busy }: ShiftSelectionBarProps) {
    if (count === 0) return null;

    return (
        <div
            role="toolbar"
            aria-label="Selected shifts"
            className="fixed left-3 right-[4.5rem] bottom-[5.5rem] z-50 sm:left-1/2 sm:right-auto sm:bottom-6 sm:-translate-x-1/2 animate-in fade-in slide-in-from-bottom-2 duration-200"
        >
            <div className="flex items-center gap-2 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2 shadow-2xl sm:px-4">
                <span className="flex shrink-0 items-center gap-1.5 border-r border-[hsl(var(--border))] pr-3 text-xs font-bold text-[hsl(var(--foreground))]">
                    <ListChecks size={14} className="text-[hsl(var(--brand))]" />
                    <span className="tabular-nums">{count}</span>
                    <span className="hidden sm:inline">selected</span>
                </span>

                <Button
                    size="sm"
                    variant="outline"
                    onClick={onCopy}
                    disabled={busy}
                    className="h-9 flex-1 rounded-xl text-xs font-bold sm:flex-none"
                >
                    <Copy size={12} /> Copy to…
                </Button>

                {onPublish && draftCount > 0 && (
                    <Button
                        size="sm"
                        onClick={onPublish}
                        disabled={busy}
                        className="h-9 flex-1 rounded-xl text-xs font-bold bg-[hsl(var(--brand))] text-white hover:bg-[hsl(var(--brand-hover))] sm:flex-none"
                    >
                        <Bell size={12} /> Publish {draftCount}
                    </Button>
                )}

                {onDelete && (
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={onDelete}
                        disabled={busy}
                        className="h-9 flex-1 rounded-xl text-xs font-bold text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700 hover:border-red-300 sm:flex-none"
                    >
                        <Trash2 size={12} /> Delete
                    </Button>
                )}

                <Button
                    size="sm"
                    variant="ghost"
                    onClick={onClear}
                    disabled={busy}
                    aria-label="Clear selection"
                    className="h-9 w-9 shrink-0 rounded-xl p-0"
                >
                    <X size={14} />
                </Button>
            </div>
        </div>
    );
}
