"use client";

import * as React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A styled native <select>.
 *
 * Deliberately native rather than the Radix <Select> in select.tsx: on a phone
 * a native select opens the OS picker — a big, thumb-sized wheel or list that
 * people already know — while a custom listbox renders a cramped floating menu
 * that has to be scrolled with the same finger that is covering it. Every
 * filter and option list in the visitor log and compliance modules is a plain
 * choice from a short list, which is exactly what the native control is for.
 *
 * The parts worth keeping consistent are the ones that were wrong before:
 * a 44px touch target and a 16px font on mobile. iOS zooms the whole viewport
 * in when a focused control's text is under 16px, and it does not zoom back
 * out, which is what made the old text-xs filters knock the page sideways.
 */
export const NativeSelect = React.forwardRef<
    HTMLSelectElement,
    React.SelectHTMLAttributes<HTMLSelectElement>
>(function NativeSelect({ className, children, ...props }, ref) {
    return (
        <div className="relative w-full">
            <select
                ref={ref}
                className={cn(
                    "h-11 w-full appearance-none rounded-xl border border-[hsl(var(--border))]",
                    "bg-[hsl(var(--background))] pl-3 pr-9 text-base sm:h-9 sm:text-sm",
                    "transition-all focus:border-[hsl(var(--brand))] focus:outline-none",
                    "focus:ring-2 focus:ring-[hsl(var(--ring))]/20",
                    "disabled:cursor-not-allowed disabled:opacity-50",
                    className
                )}
                {...props}
            >
                {children}
            </select>
            <ChevronDown
                aria-hidden
                className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[hsl(var(--muted-foreground))]"
            />
        </div>
    );
});
