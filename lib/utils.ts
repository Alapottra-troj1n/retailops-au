import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Utility function to merge Tailwind CSS classes
 * Addresses conditionally applied or conflicting classes
 */
export function cn(...inputs: ClassValue[]) {
    return twMerge(clsx(inputs));
}

/**
 * Formats decimal hours (e.g., 6.75) into a human-readable format (e.g., 2h25m or 20m).
 */
export function formatDecimalHours(decimal: number | null | undefined): string {
    if (decimal == null || isNaN(decimal) || decimal <= 0) return "0m";
    const totalMinutes = Math.round(decimal * 60);
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    
    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h${m}m`;
}

/**
 * Formats a dollar amount for display, Australian conventions.
 *
 * Pages previously each rolled their own — `$${x.toLocaleString("en-AU", ...)}`
 * inline in some, a locally-defined helper hard-coded to `en-US` in another —
 * which is how a payroll app ends up showing a US-formatted figure on one
 * screen and an AU-formatted one on the next.
 *
 * `dash` is what a null becomes. Missing money and zero money are different
 * things: a day with no trade and a day nobody has entered yet must not look
 * identical.
 */
export function formatCurrency(
    value: number | null | undefined,
    { dash = "—", signed = false }: { dash?: string; signed?: boolean } = {},
): string {
    if (value == null || Number.isNaN(Number(value))) return dash;

    const n = Number(value);
    const formatted = Math.abs(n).toLocaleString("en-AU", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });

    if (n < 0) return `-$${formatted}`;
    return signed && n > 0 ? `+$${formatted}` : `$${formatted}`;
}
