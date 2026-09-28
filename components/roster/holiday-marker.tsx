"use client";

import { useCallback, useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import { PartyPopper } from "lucide-react";
import { apiGet } from "@/lib/api-client";
import { localDateOf } from "@/lib/business-time";
import { cn } from "@/lib/utils";

/**
 * Public holidays on the roster's day headers (ROSTER_AUDIT.md 9.25), read
 * from GET /api/holidays — the business's synced/manual PublicHoliday rows.
 * Shared by the owner and manager roster pages.
 */

interface PublicHolidayRow {
    date: string;
    name: string;
}

export interface HolidayInfo {
    date: string;
    names: string[];
}

/** Holidays for every year the range [from, to] touches, looked up by date. */
export function usePublicHolidays(from: string, to: string) {
    const years = useMemo(() => {
        const a = Number(String(from).slice(0, 4));
        const b = Number(String(to).slice(0, 4));
        if (!a || !b) return [] as number[];
        return a === b ? [a] : [a, b];
    }, [from, to]);

    const results = useQueries({
        queries: years.map((year) => ({
            queryKey: ["public-holidays", year],
            queryFn: () => apiGet<PublicHolidayRow[]>("/holidays", { year: String(year) }),
            staleTime: 60 * 60 * 1000,
        })),
    });

    const byDate = useMemo(() => {
        const map = new Map<string, string[]>();
        for (const r of results) {
            for (const h of (r.data ?? []) as PublicHolidayRow[]) {
                const d = localDateOf(h.date);
                const list = map.get(d) ?? [];
                if (h.name && !list.includes(h.name)) list.push(h.name);
                map.set(d, list);
            }
        }
        return map;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [results.map((r) => r.dataUpdatedAt).join(",")]);

    const holidayOn = useCallback((date: string): HolidayInfo | null => {
        const names = byDate.get(localDateOf(date));
        return names && names.length > 0 ? { date: localDateOf(date), names } : null;
    }, [byDate]);

    return { holidayOn };
}

/** A small "Public holiday" tag for a day header. */
export function HolidayMarker({ holiday, compact = false, className }: { holiday: HolidayInfo; compact?: boolean; className?: string }) {
    const label = holiday.names.join(", ");
    return (
        <span
            title={`Public holiday: ${label}`}
            aria-label={`Public holiday: ${label}`}
            className={cn(
                "inline-flex max-w-full items-center gap-0.5 rounded-md border border-purple-200 bg-purple-50 font-bold text-purple-700",
                compact ? "px-0.5 py-0" : "px-1 py-0.5 text-[10px]",
                className
            )}
        >
            <PartyPopper size={compact ? 8 : 10} className="shrink-0" aria-hidden="true" />
            {!compact && <span className="truncate">{label}</span>}
        </span>
    );
}
