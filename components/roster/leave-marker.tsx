"use client";

import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Luggage } from "lucide-react";
import { apiGet } from "@/lib/api-client";
import { useRealtimeInvalidator } from "@/hooks/use-realtime-invalidator";
import { dateKey as key } from "@/lib/leave-dates";
import { cn } from "@/lib/utils";

/**
 * Approved leave on the roster grid.
 *
 * The API already refuses a shift on a day someone is on approved leave.
 * Before this the roster gave no hint of that: the cell looked free, the
 * manager filled it in, and the refusal arrived after the fact. Now the cell
 * says so up front, in the same place an unavailable day says "N/A" — and it
 * says *which* leave, because "Annual Leave" and "Sick Leave" mean different
 * things to someone planning cover.
 *
 * Shared by the owner and manager roster pages (DESIGN.md: twins move
 * together). Approved leave only — a pending request is a question, not an
 * absence, and whether it should warn here is still an open decision
 * (LEAVE_REPORT.md §6).
 */

export interface ApprovedLeaveDay {
    request_id: string;
    /** The leave type's name, e.g. "Annual Leave". */
    name: string;
    start_date: string;
    end_date: string;
}

interface ApprovedLeaveRow {
    request_id: string;
    employee_id: string;
    start_date: string;
    end_date: string;
    status: string;
    LeaveType?: { name?: string } | null;
}

export function useApprovedLeave() {
    const { data = [] } = useQuery({
        queryKey: ["approved-leave"],
        // scope=roster: a supervisor (or any roster reader) sees colleagues'
        // approved leave as names and dates only, not just their own.
        queryFn: () => apiGet<ApprovedLeaveRow[]>("/leave", { status: "approved", scope: "roster" }),
        // Decided on someone else's screen; never serve it from the 2-minute cache.
        staleTime: 0,
    });

    // An approval on the Leave page must show here without a reload.
    useRealtimeInvalidator({ table: "LeaveRequest", queryKeys: [["approved-leave"]] });

    const byEmployee = useMemo(() => {
        const map = new Map<string, ApprovedLeaveRow[]>();
        for (const row of data) {
            if (row.status !== "approved") continue;
            const list = map.get(row.employee_id) ?? [];
            list.push(row);
            map.set(row.employee_id, list);
        }
        return map;
    }, [data]);

    const leaveOn = useCallback((employeeId: string, dateStr: string): ApprovedLeaveDay | null => {
        const day = key(dateStr);
        const hit = byEmployee.get(employeeId)?.find(r => key(r.start_date) <= day && key(r.end_date) >= day);
        if (!hit) return null;
        return {
            request_id: hit.request_id,
            name: hit.LeaveType?.name ?? "Leave",
            start_date: key(hit.start_date),
            end_date: key(hit.end_date),
        };
    }, [byEmployee]);

    return { leaveOn };
}

/** What a click or drop on a leave day should say. */
export function leaveBlockMessage(leave: ApprovedLeaveDay): string {
    return `On approved ${leave.name} — cancel the leave first, or roster someone else.`;
}

/** The cell content for a day the person is on approved leave. */
export function LeaveCellMarker({ leave, compact = false }: { leave: ApprovedLeaveDay; compact?: boolean }) {
    return (
        <div
            className={cn(
                "flex w-fit max-w-full items-center gap-1 rounded-md border border-[hsl(var(--info))]/25 bg-[hsl(var(--info-light))] text-[hsl(var(--info-fg))]",
                compact ? "px-1 py-0.5" : "mt-1 mb-0.5 px-1.5 py-1"
            )}
            aria-label={`On approved ${leave.name}`}
        >
            <Luggage size={compact ? 10 : 12} className="shrink-0" aria-hidden="true" />
            {compact ? (
                <span className="text-[10px] font-bold uppercase tracking-wide leading-none">Leave</span>
            ) : (
                <span className="flex flex-col leading-none">
                    <span className="text-[10px] font-black uppercase tracking-widest opacity-80">On leave</span>
                    <span className="mt-0.5 truncate text-[11px] font-semibold">{leave.name}</span>
                </span>
            )}
        </div>
    );
}
