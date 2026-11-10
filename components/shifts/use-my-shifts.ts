"use client";

/**
 * Data for the two "My Shifts" pages (app/employee/shifts, app/manager/shifts).
 *
 * WHY THIS EXISTS (ROSTER_AUDIT 9.4, 9.5, 9.6, 9.7, 9.11)
 * - The business's "now" used to be part of every query key, so each minute
 *   produced brand-new queries: the list blanked, reloaded, and the checklist
 *   briefly showed as locked. Keys now hold only things that change what is
 *   fetched (the business date, the page size, the grid range); "now" is read
 *   when a request is made, and ongoing / upcoming / history are re-sorted on
 *   the client from a ticking business clock.
 * - The shift whose tasks unlock was picked from whatever period the grid was
 *   showing, so paging to next week unlocked next week's tasks. It is now
 *   picked from its own yesterday-to-tomorrow fetch (activeShiftWindow).
 * - Weeks, "today" and started/ended are business-timezone answers, never the
 *   browser's.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { apiGet } from "@/lib/api-client";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { useClientNow } from "@/hooks/use-client-now";
import { businessNow } from "@/lib/business-time";
import { createBusinessTimestamp } from "@/lib/timezone-utils";
import {
    MAX_EARLY_START_MS,
    activeShiftWindow,
    sortMyShiftTabs,
    detectRosterPeriod,
    pickActiveShift,
    rosterPeriodDates,
    type RosterPeriod,
} from "@/lib/shift-utils";

/* eslint-disable @typescript-eslint/no-explicit-any -- shift rows are untyped API payloads on these pages */

type Paged = { shifts: any[]; hasMore: boolean };

const PAGE_SIZE = 10;

function dedupe(lists: any[][]): any[] {
    const byId = new Map<string, any>();
    for (const list of lists) for (const s of list) if (s?.shift_id) byId.set(String(s.shift_id), s);
    return Array.from(byId.values());
}

export function useMyShifts({ viewMode, isClockedIn }: { viewMode: "list" | "grid"; isClockedIn: boolean }) {
    const { businessTimezone } = useBusinessTimezone();

    // null until the browser runs the page (hydration-safe, see use-client-now).
    const now = useClientNow(10_000);
    const nowLocal = useMemo(() => (now ? businessNow(businessTimezone, now) : ""), [now, businessTimezone]);
    const today = nowLocal.slice(0, 10);

    // ── Grid period (9.7) ────────────────────────────────────────────────────
    // `null` = the person has not picked one; the roster-length guess below
    // applies only then, and only once.
    const [chosenPeriod, setChosenPeriod] = useState<RosterPeriod | null>(null);
    // "none" = looked once, no usable roster: stay on weekly and stop looking.
    const [detectedPeriod, setDetectedPeriod] = useState<RosterPeriod | "none" | null>(null);
    const rosterPeriod: RosterPeriod = chosenPeriod ?? (detectedPeriod && detectedPeriod !== "none" ? detectedPeriod : "weekly");
    const [weekOffset, setWeekOffset] = useState(0);
    const choosePeriod = useCallback((p: RosterPeriod) => {
        setChosenPeriod(p);
        setWeekOffset(0);
    }, []);

    const rosterDates = useMemo(() => rosterPeriodDates(today, rosterPeriod, weekOffset), [today, rosterPeriod, weekOffset]);
    const fromDate = rosterDates[0] ?? "";
    const toDate = rosterDates[rosterDates.length - 1] ?? "";

    // ── Queries ──────────────────────────────────────────────────────────────
    // "now" is read inside each queryFn, at request time, not put in the key.
    const readNow = useCallback(() => businessNow(businessTimezone), [businessTimezone]);
    const ready = !!today;

    const ongoingQuery = useQuery({
        queryKey: ["my-shifts", "ongoing", today],
        queryFn: () => {
            const n = readNow();
            return apiGet<any[]>("/shifts/me", { tab: "ongoing", today: n.slice(0, 10), nowLocal: n });
        },
        refetchInterval: 60_000,
        placeholderData: keepPreviousData,
        enabled: ready,
    });

    const [upcomingLimit, setUpcomingLimit] = useState(PAGE_SIZE);
    const upcomingQuery = useQuery({
        queryKey: ["my-shifts", "upcoming", today, upcomingLimit],
        queryFn: () => {
            const n = readNow();
            return apiGet<Paged>("/shifts/me", { tab: "upcoming", today: n.slice(0, 10), nowLocal: n, limit: upcomingLimit, offset: 0 });
        },
        placeholderData: keepPreviousData,
        enabled: ready,
    });

    const [historyLimit, setHistoryLimit] = useState(PAGE_SIZE);
    const historyQuery = useQuery({
        queryKey: ["my-shifts", "history", today, historyLimit],
        queryFn: () => {
            const n = readNow();
            return apiGet<Paged>("/shifts/me", { tab: "history", today: n.slice(0, 10), nowLocal: n, limit: historyLimit, offset: 0 });
        },
        placeholderData: keepPreviousData,
        enabled: ready,
    });

    const gridQuery = useQuery({
        queryKey: ["my-shifts", "grid", fromDate, toDate],
        queryFn: () => apiGet<any[]>("/shifts/me", { from: fromDate, to: toDate }),
        placeholderData: keepPreviousData,
        enabled: viewMode === "grid" && !!fromDate && !!toDate,
    });

    // The shifts that decide which one is active — independent of the grid (9.6).
    const activeRange = useMemo(() => (today ? activeShiftWindow(today) : null), [today]);
    const activeWindowQuery = useQuery({
        queryKey: ["my-shifts", "active-window", activeRange?.from, activeRange?.to],
        queryFn: () => apiGet<any[]>("/shifts/me", { from: activeRange!.from, to: activeRange!.to }),
        refetchInterval: 60_000,
        placeholderData: keepPreviousData,
        enabled: !!activeRange,
    });

    const ongoingRaw = useMemo(() => ongoingQuery.data ?? [], [ongoingQuery.data]);
    const upcomingRaw = useMemo(() => upcomingQuery.data?.shifts ?? [], [upcomingQuery.data]);
    const historyRaw = useMemo(() => historyQuery.data?.shifts ?? [], [historyQuery.data]);
    const gridShifts = useMemo(() => gridQuery.data ?? [], [gridQuery.data]);
    const windowShifts = useMemo(() => activeWindowQuery.data ?? [], [activeWindowQuery.data]);

    // The yesterday-to-tomorrow shifts are part of the list too (2026-11-10).
    // Only "ongoing" and the active window refetch every minute; "history" is
    // fetched once and the app never refetches on focus. So when a shift
    // passed its end time with the page open, the ongoing refetch dropped it
    // and the stale history did not have it yet: it vanished from every tab,
    // and the top of History was YESTERDAY's identical shift, whose sales were
    // closed — the person could neither enter sales nor clock out. The window
    // refetches every minute, so today's shift is always in the list.
    const listShifts = useMemo(
        () => dedupe([windowShifts, ongoingRaw, upcomingRaw, historyRaw]),
        [windowShifts, ongoingRaw, upcomingRaw, historyRaw]
    );
    const shifts = viewMode === "grid" ? gridShifts : listShifts;

    const parseShiftTime = useCallback((isoStr: string): Date => {
        if (!isoStr) return new Date(0);
        if (isoStr.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(isoStr)) return new Date(isoStr);
        const [datePart, timePart] = isoStr.replace(" ", "T").split("T");
        return new Date(createBusinessTimestamp(datePart, (timePart || "00:00").substring(0, 5), businessTimezone));
    }, [businessTimezone]);

    const activeShift = useMemo(
        () => (now ? pickActiveShift(windowShifts, now, isClockedIn, parseShiftTime, { maxLeadMs: MAX_EARLY_START_MS }) : undefined),
        [windowShifts, now, isClockedIn, parseShiftTime]
    );

    // Re-sorted on every tick of the business clock, no refetch needed. A
    // shift run past its end while still clocked in stays under Ongoing.
    const { ongoing, upcoming, past } = useMemo(
        () => sortMyShiftTabs([listShifts], nowLocal, activeShift, isClockedIn),
        [listShifts, nowLocal, isClockedIn, activeShift]
    );

    // First load only: match the grid to the roster length, unless they chose.
    // Settled during render (React's "adjust state when data arrives" pattern),
    // once: later data never changes it again.
    const rosterGuess = useMemo(() => {
        const withRoster = [...windowShifts, ...listShifts].find((s: any) => s?.Roster);
        return withRoster ? (detectRosterPeriod(withRoster.Roster) ?? "none") : null;
    }, [windowShifts, listShifts]);
    if (detectedPeriod === null && rosterGuess !== null) setDetectedPeriod(rosterGuess);

    return {
        now,
        nowLocal,
        today,
        // grid
        rosterPeriod,
        choosePeriod,
        weekOffset,
        setWeekOffset,
        rosterDates,
        isGridLoading: gridQuery.isLoading,
        // list
        shifts,
        ongoing,
        upcoming,
        past,
        ongoingInitialLoading: ongoingQuery.isLoading,
        upcomingInitialLoading: upcomingQuery.isLoading,
        historyInitialLoading: historyQuery.isLoading,
        upcomingHasMore: upcomingQuery.data?.hasMore ?? false,
        historyHasMore: historyQuery.data?.hasMore ?? false,
        isFetchingUpcoming: upcomingQuery.isFetching,
        isFetchingHistory: historyQuery.isFetching,
        loadMoreUpcoming: () => setUpcomingLimit((n) => n + PAGE_SIZE),
        loadMoreHistory: () => setHistoryLimit((n) => n + PAGE_SIZE),
        // active shift (task unlock)
        activeShift,
        isActiveShiftLoading: activeWindowQuery.isLoading,
    };
}

/**
 * `?shiftId=` from a notification opens that shift ONCE (9.5). Closing the
 * dialog removes the parameter, and refetches, realtime updates and "Shift
 * Actions" never reopen it. `?tab=` is applied once per value too, so a data
 * refresh no longer snaps the tab back.
 */
export function useShiftDeepLink({
    candidates,
    open,
    onTab,
}: {
    candidates: any[];
    open: (shift: any) => void;
    onTab?: (tab: string) => void;
}) {
    const searchParams = useSearchParams();
    const router = useRouter();
    const pathname = usePathname();
    const shiftIdParam = searchParams.get("shiftId") || searchParams.get("shift_id");
    const tabParam = searchParams.get("tab");

    const [handledShiftId, setHandledShiftId] = useState<string | null>(null);
    // Once the parameter is gone, the same link may open the shift again.
    if (!shiftIdParam && handledShiftId !== null) setHandledShiftId(null);
    const pending = !!shiftIdParam && handledShiftId !== shiftIdParam;

    const { data: fetched } = useQuery({
        queryKey: ["my-shifts", "detail", shiftIdParam],
        queryFn: () => apiGet<any[]>("/shifts/me", { shiftId: shiftIdParam }),
        enabled: pending,
    });

    // Settled during render, once per link: opening marks it handled, so no
    // later refetch or re-render can open it again. (When the answer came back
    // empty — not theirs, or no longer published — it is marked handled too.)
    const found = pending
        ? (candidates.find((s: any) => String(s?.shift_id) === String(shiftIdParam)) ?? fetched?.[0])
        : undefined;
    if (pending && shiftIdParam && (found || fetched)) {
        setHandledShiftId(shiftIdParam);
        if (found) open(found);
    }

    const handledTab = useRef<string | null>(null);
    useEffect(() => {
        if (!tabParam || handledTab.current === tabParam) return;
        handledTab.current = tabParam;
        onTab?.(tabParam);
    }, [tabParam, onTab]);

    /** Call when the shift dialog closes: drops ?shiftId so it can't reopen. */
    const clearShiftParam = useCallback(() => {
        if (!shiftIdParam) return;
        const next = new URLSearchParams(searchParams.toString());
        next.delete("shiftId");
        next.delete("shift_id");
        const qs = next.toString();
        router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    }, [shiftIdParam, searchParams, router, pathname]);

    return { clearShiftParam };
}
