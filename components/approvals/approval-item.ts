import { Palmtree, ArrowLeftRight, Edit3, type LucideIcon } from "lucide-react";
import { shiftDateKey } from "@/lib/calendar-period";

/* ============================================
   One shape for three queues

   Leave, shift swaps and attendance edits arrive from three routes with three
   different field names for the same four ideas: who, when, what and what state
   is it in. The list view could live with that — each tab rendered its own card
   — but a calendar cannot: it has to place all three on a grid of employees and
   days, and it must not grow a branch per type to do it.

   So the types are normalised once, here, and every surface reads ApprovalItem.
   The original record travels along as `raw` for the few places that genuinely
   need a type-specific field.
   ============================================ */

export type ApprovalType = "leave" | "swap" | "attendance_edit";

/**
 * The three API row shapes, described only as far as the normalisers read them.
 *
 * The index signature is what makes them honest: these come off `apiGet` with
 * columns this file never touches, and pretending to have enumerated them would
 * be a worse lie than admitting the rest is `unknown`.
 */
interface Person {
    employee_id?: string | null;
    first_name?: string | null;
    last_name?: string | null;
}

export interface LeaveRow {
    request_id: string;
    employee_id?: string | null;
    Employee?: Person | null;
    LeaveType?: { name?: string | null } | null;
    start_date?: string | null;
    end_date?: string | null;
    total_hours?: number | null;
    reason?: string | null;
    status?: string | null;
    [key: string]: unknown;
}

export interface SwapRow {
    request_id: string;
    requester_id?: string | null;
    Requester?: Person | null;
    TargetEmployee?: Person | null;
    target_shift_id?: string | null;
    Shift?: { start_time?: string | null; end_time?: string | null } | null;
    reason?: string | null;
    status?: string | null;
    [key: string]: unknown;
}

export interface EditRow {
    request_id: string;
    employee_id?: string | null;
    Employee?: Person | null;
    requested_actual_start?: string | null;
    requested_actual_end?: string | null;
    requested_break_hours?: number | null;
    created_at?: string | null;
    reason?: string | null;
    status?: string | null;
    [key: string]: unknown;
}

export interface ApprovalItem {
    id: string;
    type: ApprovalType;
    employeeId: string | null;
    employeeName: string;
    /**
     * Every calendar day this request occupies, as YYYY-MM-DD.
     *
     * An array rather than a single date because leave is a SPAN. A five-day
     * holiday that showed only on its first day would leave the other four
     * looking free on the one screen a manager checks before approving someone
     * else's — which is the question the calendar exists to answer.
     */
    dates: string[];
    /** Headline: what is being asked for. */
    title: string;
    /** Supporting line: the times, the dates, the amount. */
    detail: string;
    /** Free text the requester wrote, if any. */
    reason?: string | null;
    status: string;
    isPending: boolean;
    /** The untouched API record, for anything type-specific. */
    raw: Record<string, unknown>;
}

export const TYPE_META: Record<ApprovalType, { label: string; icon: LucideIcon }> = {
    leave: { label: "Leave", icon: Palmtree },
    swap: { label: "Shift Request", icon: ArrowLeftRight },
    attendance_edit: { label: "Attendance Edit", icon: Edit3 },
};

/** The `pending` spelling differs per table; this is the one place that knows. */
export function isPendingStatus(status: unknown): boolean {
    const s = String(status ?? "").toLowerCase();
    return s === "pending" || s === "pending_approval";
}

/**
 * A timestamp's calendar day in the READER's zone.
 *
 * `toISOString().slice(0,10)` would be the UTC day, which is the previous date
 * for anything before 10am in Australia — every early shift would land in the
 * wrong calendar column. Built from the local parts instead, which is also what
 * the list view's `toLocaleDateString` has always shown.
 */
function localDateKey(value: unknown): string | null {
    if (!value) return null;
    const d = new Date(String(value));
    if (Number.isNaN(d.getTime())) return null;
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${month}-${day}`;
}

/** Inclusive span, capped so one bad row cannot render a thousand columns. */
function dateSpan(start: unknown, end: unknown): string[] {
    const from = String(start ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return [];

    const to = String(end ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return [from];

    const out: string[] = [];
    let cursor = from;
    // 366 is a full year of leave — past that the data is wrong, not the loop.
    while (cursor <= to && out.length < 366) {
        out.push(cursor);
        cursor = shiftDateKey(cursor, 1);
    }
    return out;
}

const personName = (p: Person | null | undefined, fallback = "Unknown"): string => {
    if (!p) return fallback;
    return `${p.first_name ?? ""} ${p.last_name ?? ""}`.replace(/\s+/g, " ").trim() || fallback;
};

const shortDate = (value: unknown): string => {
    const d = new Date(String(value));
    return Number.isNaN(d.getTime())
        ? "—"
        : d.toLocaleDateString("en-AU", { day: "numeric", month: "short" });
};

const shortTime = (value: unknown): string => {
    const d = new Date(String(value));
    return Number.isNaN(d.getTime())
        ? "—"
        : d.toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false });
};

export function toLeaveItem(lr: LeaveRow): ApprovalItem {
    const dates = dateSpan(lr.start_date, lr.end_date);
    const days = dates.length;

    return {
        id: String(lr.request_id),
        type: "leave",
        employeeId: lr.employee_id ?? lr.Employee?.employee_id ?? null,
        employeeName: personName(lr.Employee),
        dates,
        title: lr.LeaveType?.name || "Leave",
        detail: `${shortDate(lr.start_date)} – ${shortDate(lr.end_date)} · ${days} day${days === 1 ? "" : "s"} · ${lr.total_hours ?? 0}h`,
        reason: lr.reason ?? null,
        status: String(lr.status ?? "pending"),
        isPending: isPendingStatus(lr.status),
        raw: lr,
    };
}

export function toSwapItem(swap: SwapRow): ApprovalItem {
    const date = localDateKey(swap.Shift?.start_time);
    // "Swap" trades two rostered shifts; "Transfer" hands one over. The two read
    // identically on a card without the word, and they are not the same decision.
    const isSwap = !!swap.target_shift_id;
    const target = swap.TargetEmployee ? personName(swap.TargetEmployee) : "the pool";

    return {
        id: String(swap.request_id),
        type: "swap",
        employeeId: swap.requester_id ?? swap.Requester?.employee_id ?? null,
        employeeName: personName(swap.Requester),
        dates: date ? [date] : [],
        title: isSwap ? `Swap with ${target}` : `Transfer to ${target}`,
        detail: swap.Shift?.start_time
            ? `${shortDate(swap.Shift.start_time)} · ${shortTime(swap.Shift.start_time)}–${shortTime(swap.Shift.end_time)}`
            : "Shift details unavailable",
        reason: swap.reason ?? null,
        status: String(swap.status ?? "pending_approval"),
        isPending: isPendingStatus(swap.status),
        raw: swap,
    };
}

export function toEditItem(edit: EditRow): ApprovalItem {
    // `requested_actual_start` is the day being corrected; `created_at` is only
    // when the request was raised. Falling back to the latter puts the request on
    // the wrong day in the calendar, so it is a last resort, not a default.
    const date = localDateKey(edit.requested_actual_start) ?? localDateKey(edit.created_at);

    const parts: string[] = [];
    if (edit.requested_actual_start) parts.push(`In ${shortTime(edit.requested_actual_start)}`);
    if (edit.requested_actual_end) parts.push(`Out ${shortTime(edit.requested_actual_end)}`);
    if (edit.requested_break_hours !== null && edit.requested_break_hours !== undefined) {
        parts.push(`Break ${edit.requested_break_hours}h`);
    }

    return {
        id: String(edit.request_id),
        type: "attendance_edit",
        employeeId: edit.employee_id ?? edit.Employee?.employee_id ?? null,
        employeeName: personName(edit.Employee),
        dates: date ? [date] : [],
        title: date ? `Correction for ${shortDate(date)}` : "Attendance correction",
        detail: parts.length > 0 ? parts.join(" · ") : "No times requested",
        reason: edit.reason ?? null,
        status: String(edit.status ?? "pending"),
        isPending: isPendingStatus(edit.status),
        raw: edit,
    };
}

/** The unique people in a set of items, for the calendar's row axis. */
export function employeesIn(items: ApprovalItem[]): Array<{ id: string; name: string }> {
    const map = new Map<string, string>();
    for (const item of items) {
        // Keyed by name when the id is absent, so a request with a broken join
        // still gets a row instead of collapsing everyone into one.
        const key = item.employeeId ?? `name:${item.employeeName}`;
        if (!map.has(key)) map.set(key, item.employeeName);
    }
    return Array.from(map, ([id, name]) => ({ id, name })).sort((a, b) =>
        a.name.localeCompare(b.name)
    );
}

/** The key `employeesIn` filed this item under. */
export function employeeKey(item: ApprovalItem): string {
    return item.employeeId ?? `name:${item.employeeName}`;
}
