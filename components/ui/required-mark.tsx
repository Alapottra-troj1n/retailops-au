"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * The `*` beside a required field label.
 *
 * Red while the field is still empty, normal foreground colour once it has a
 * value. The asterisk is there to say "you still owe me this" — leaving it red
 * after the field is filled trains people to ignore it, which is exactly when
 * you need them to notice the one they missed.
 *
 * Usage:  <Label>Visitor name <RequiredMark filled={name.trim() !== ""} /></Label>
 */
export function RequiredMark({
    filled,
    className,
}: {
    filled: boolean;
    className?: string;
}) {
    return (
        <span
            aria-hidden="true"
            className={cn(
                "transition-colors",
                filled ? "text-[hsl(var(--foreground))]" : "text-rose-500",
                className
            )}
        >
            *
        </span>
    );
}
