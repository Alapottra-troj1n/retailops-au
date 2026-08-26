"use client";

import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Pencil, Trash2, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { apiGet, apiPost, apiDelete } from "@/lib/api-client";
import { formatCurrency, cn } from "@/lib/utils";
import type { ShiftRecord } from "./shift-form-panel";

/**
 * Every saved day in the period — ONE ROW PER TRADING DATE.
 *
 * It used to be one row per clerk, which meant a week of two-clerk days filled
 * fourteen rows to say seven things, and the date repeated down the column. A
 * trading day is the unit the owner actually thinks in, so it is the unit this
 * table lists.
 *
 * The per-clerk records still exist and are still individually correctable —
 * they are one click down, inside the day. Collapsing them away entirely would
 * have taken the edit and delete affordances with them, since a day's total is
 * a sum of several records and is the wrong thing to hang a delete off. A day
 * with a single clerk skips the expansion and carries its actions inline; there
 * is nothing to choose between.
 *
 * The grid above answers "how did the week go"; this answers "what exactly did
 * I enter, and let me fix it".
 */

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function dayLabel(dateKey: string): string {
    const [y, m, d] = dateKey.split("-").map(Number);
    const weekday = WEEKDAYS[new Date(y, m - 1, d).getDay()];
    return `${weekday} ${d}/${m}`;
}

function money(value: unknown): number {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

function round(value: number): number {
    return Math.round(value * 100) / 100;
}

/** Solid, so the sticky header does not let rows scroll through it. */
const STUCK = "bg-[hsl(var(--muted))]";

/** One trading date and the clerk records recorded against it. */
interface DayGroup {
    date: string;
    records: ShiftRecord[];
    cash: number;
    card: number;
    total: number;
    ids: string[];
}

/**
 * Collapse the flat record list into days.
 *
 * Insertion order is preserved rather than re-sorted: the API already decides
 * how the period is ordered, and imposing a second opinion here would make the
 * table disagree with the grid above it whenever that changes.
 */
function groupByDate(shifts: ShiftRecord[]): DayGroup[] {
    const byDate = new Map<string, ShiftRecord[]>();

    for (const shift of shifts) {
        const existing = byDate.get(shift.trading_date);
        if (existing) existing.push(shift);
        else byDate.set(shift.trading_date, [shift]);
    }

    return [...byDate.entries()].map(([date, records]) => {
        const cash = round(records.reduce((sum, r) => sum + money(r.cash_sales), 0));
        const card = round(records.reduce((sum, r) => sum + money(r.eftpos_sales), 0));
        return {
            date,
            records,
            cash,
            card,
            total: round(cash + card),
            ids: records.map((r) => r.shift_sale_id),
        };
    });
}

/** "Clerk 1 · Clerk 2", or a count once the names stop fitting. */
function clerksLabel(records: ShiftRecord[]): string {
    if (records.length === 1) return records[0].operator_label;
    const names = records.map((r) => r.operator_label).join(" · ");
    return names.length <= 40 ? names : `${records.length} clerks`;
}

interface ShiftsTableProps {
    from: string;
    to: string;
    onEdit: (shift: ShiftRecord) => void;
}

export function ShiftsTable({ from, to, onEdit }: ShiftsTableProps) {
    const queryClient = useQueryClient();
    const [selected, setSelected] = React.useState<Set<string>>(new Set());
    const [expanded, setExpanded] = React.useState<Set<string>>(new Set());
    const [pendingSingle, setPendingSingle] = React.useState<ShiftRecord | null>(null);
    const [pendingDay, setPendingDay] = React.useState<DayGroup | null>(null);
    const [confirmingBulk, setConfirmingBulk] = React.useState(false);

    const { data: shifts = [], isLoading } = useQuery({
        queryKey: ["sales-shifts", from, to],
        queryFn: () => apiGet<ShiftRecord[]>(`/sales/shifts?from=${from}&to=${to}`),
    });

    const days = React.useMemo(() => groupByDate(shifts), [shifts]);

    // A selection is only meaningful for rows still on screen; keeping ids that
    // have scrolled out of the period would delete records the user can no
    // longer see. Expansion resets for the same reason — a date from the old
    // period is not a date in this one.
    React.useEffect(() => {
        setSelected(new Set());
        setExpanded(new Set());
    }, [from, to]);

    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
        queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
        queryClient.invalidateQueries({ queryKey: ["sales"] });
    };

    const removeOne = useMutation({
        mutationFn: (id: string) => apiDelete(`/sales/shifts/${id}`),
        onSuccess: () => {
            toast.success("Sales entry deleted");
            invalidate();
            setPendingSingle(null);
        },
        onError: (err: Error) => {
            toast.error(err.message || "Could not delete the entry");
            setPendingSingle(null);
        },
    });

    const removeMany = useMutation({
        mutationFn: (ids: string[]) => apiPost("/sales/shifts/bulk", { shift_sale_ids: ids }),
        onSuccess: (_data, ids) => {
            toast.success(`Deleted ${ids.length} ${ids.length === 1 ? "entry" : "entries"}`);
            invalidate();
            setSelected(new Set());
            setConfirmingBulk(false);
            setPendingDay(null);
        },
        onError: (err: Error) => {
            toast.error(err.message || "Could not delete the entries");
            setConfirmingBulk(false);
            setPendingDay(null);
        },
    });

    const toggleExpanded = (date: string) => {
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(date)) next.delete(date);
            else next.add(date);
            return next;
        });
    };

    const toggleOne = (id: string) => {
        setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    /** A day's checkbox covers every record in it — that is what the row means. */
    const toggleDay = (day: DayGroup) => {
        const allOn = day.ids.every((id) => selected.has(id));
        setSelected((prev) => {
            const next = new Set(prev);
            for (const id of day.ids) {
                if (allOn) next.delete(id);
                else next.add(id);
            }
            return next;
        });
    };

    const allSelected = shifts.length > 0 && selected.size === shifts.length;
    const someSelected = selected.size > 0 && !allSelected;

    const toggleAll = () => {
        setSelected(allSelected ? new Set() : new Set(shifts.map((s) => s.shift_sale_id)));
    };

    if (isLoading) {
        return <p className="py-8 text-center text-sm text-muted-foreground">Loading sales…</p>;
    }

    if (shifts.length === 0) return null;

    const cell = "border-b border-border px-4 py-3";
    const headCell = cn("sticky top-0 z-20 border-b border-border px-4 py-3 font-medium", STUCK);

    return (
        <>
            <div className="rounded-lg border border-border">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
                    <h2 className="text-sm font-medium">
                        Saved sales
                        <span className="text-muted-foreground">
                            {" "}
                            · {days.length} {days.length === 1 ? "day" : "days"}
                        </span>
                    </h2>

                    {selected.size > 0 && (
                        <div className="flex items-center gap-3">
                            <span className="text-sm text-muted-foreground">
                                {selected.size} selected
                            </span>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setConfirmingBulk(true)}
                                disabled={removeMany.isPending}
                            >
                                <Trash2 size={14} /> Delete selected
                            </Button>
                        </div>
                    )}
                </div>

                <div className="max-h-[50vh] overflow-auto">
                    <table className="w-full min-w-160 border-separate border-spacing-0 text-sm">
                        <thead>
                            <tr className="text-left">
                                <th scope="col" className={cn("sticky top-0 z-20 border-b border-border px-4 py-3", STUCK)}>
                                    <input
                                        type="checkbox"
                                        aria-label="Select all sales"
                                        checked={allSelected}
                                        ref={(el) => {
                                            // Indeterminate is a property, not an
                                            // attribute — React cannot set it via JSX.
                                            if (el) el.indeterminate = someSelected;
                                        }}
                                        onChange={toggleAll}
                                        className="size-4 cursor-pointer align-middle accent-[hsl(var(--brand))]"
                                    />
                                </th>
                                <th scope="col" className={headCell}>Date</th>
                                <th scope="col" className={headCell}>Clerks</th>
                                <th scope="col" className={cn(headCell, "text-right")}>Cash</th>
                                <th scope="col" className={cn(headCell, "text-right")}>Card</th>
                                <th scope="col" className={cn(headCell, "text-right")}>Total</th>
                                <th scope="col" className={cn(headCell, "text-right")}>
                                    <span className="sr-only">Actions</span>
                                </th>
                            </tr>
                        </thead>

                        <tbody>
                            {days.map((day) => {
                                const single = day.records.length === 1;
                                const isOpen = expanded.has(day.date);
                                const daySelected = day.ids.every((id) => selected.has(id));
                                const dayPartly =
                                    !daySelected && day.ids.some((id) => selected.has(id));

                                return (
                                    <React.Fragment key={day.date}>
                                        <tr
                                            className={cn(
                                                "hover:bg-muted/50",
                                                (daySelected || dayPartly) && "bg-muted/40",
                                            )}
                                        >
                                            <td className={cell}>
                                                <input
                                                    type="checkbox"
                                                    aria-label={`Select all sales on ${dayLabel(day.date)}`}
                                                    checked={daySelected}
                                                    ref={(el) => {
                                                        if (el) el.indeterminate = dayPartly;
                                                    }}
                                                    onChange={() => toggleDay(day)}
                                                    className="size-4 cursor-pointer align-middle accent-[hsl(var(--brand))]"
                                                />
                                            </td>

                                            <td className={cn(cell, "whitespace-nowrap font-medium")}>
                                                {dayLabel(day.date)}
                                            </td>

                                            <td className={cell}>
                                                {single ? (
                                                    <>
                                                        <span>{day.records[0].operator_label}</span>
                                                        {typeof day.records[0].notes === "string" &&
                                                            day.records[0].notes && (
                                                                <span className="block text-xs text-muted-foreground">
                                                                    {day.records[0].notes}
                                                                </span>
                                                            )}
                                                    </>
                                                ) : (
                                                    <button
                                                        onClick={() => toggleExpanded(day.date)}
                                                        aria-expanded={isOpen}
                                                        className="flex items-center gap-1.5 text-left hover:text-[hsl(var(--brand))]"
                                                    >
                                                        <ChevronRight
                                                            size={14}
                                                            className={cn(
                                                                "shrink-0 transition-transform",
                                                                isOpen && "rotate-90",
                                                            )}
                                                        />
                                                        <span>{clerksLabel(day.records)}</span>
                                                        <span className="text-xs text-muted-foreground">
                                                            ({day.records.length})
                                                        </span>
                                                    </button>
                                                )}
                                            </td>

                                            <td className={cn(cell, "text-right tabular-nums")}>
                                                {formatCurrency(day.cash)}
                                            </td>
                                            <td className={cn(cell, "text-right tabular-nums")}>
                                                {formatCurrency(day.card)}
                                            </td>
                                            <td className={cn(cell, "text-right font-medium tabular-nums")}>
                                                {formatCurrency(day.total)}
                                            </td>

                                            <td className={cell}>
                                                <div className="flex items-center justify-end gap-1">
                                                    {single ? (
                                                        <>
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                aria-label={`Edit ${day.records[0].operator_label} on ${dayLabel(day.date)}`}
                                                                onClick={() => onEdit(day.records[0])}
                                                            >
                                                                <Pencil size={16} />
                                                            </Button>
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                aria-label={`Delete ${day.records[0].operator_label} on ${dayLabel(day.date)}`}
                                                                onClick={() => setPendingSingle(day.records[0])}
                                                            >
                                                                <Trash2 size={16} />
                                                            </Button>
                                                        </>
                                                    ) : (
                                                        // Several records behind this row, so the
                                                        // only whole-row action is removing the
                                                        // day. Editing is per clerk, one level down.
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            aria-label={`Delete all sales on ${dayLabel(day.date)}`}
                                                            onClick={() => setPendingDay(day)}
                                                        >
                                                            <Trash2 size={16} />
                                                        </Button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>

                                        {/* Per-clerk records for a multi-clerk day */}
                                        {!single &&
                                            isOpen &&
                                            day.records.map((record) => {
                                                const cash = money(record.cash_sales);
                                                const card = money(record.eftpos_sales);
                                                const isSelected = selected.has(record.shift_sale_id);

                                                return (
                                                    <tr
                                                        key={record.shift_sale_id}
                                                        className={cn(
                                                            "bg-muted/20 hover:bg-muted/50",
                                                            isSelected && "bg-muted/40",
                                                        )}
                                                    >
                                                        <td className={cell}>
                                                            <input
                                                                type="checkbox"
                                                                aria-label={`Select ${record.operator_label} on ${dayLabel(record.trading_date)}`}
                                                                checked={isSelected}
                                                                onChange={() => toggleOne(record.shift_sale_id)}
                                                                className="size-4 cursor-pointer align-middle accent-[hsl(var(--brand))]"
                                                            />
                                                        </td>
                                                        <td className={cell} />
                                                        <td className={cn(cell, "pl-10")}>
                                                            <span>{record.operator_label}</span>
                                                            {typeof record.notes === "string" && record.notes && (
                                                                <span className="block text-xs text-muted-foreground">
                                                                    {record.notes}
                                                                </span>
                                                            )}
                                                        </td>
                                                        <td className={cn(cell, "text-right tabular-nums text-muted-foreground")}>
                                                            {formatCurrency(cash)}
                                                        </td>
                                                        <td className={cn(cell, "text-right tabular-nums text-muted-foreground")}>
                                                            {formatCurrency(card)}
                                                        </td>
                                                        <td className={cn(cell, "text-right tabular-nums text-muted-foreground")}>
                                                            {formatCurrency(round(cash + card))}
                                                        </td>
                                                        <td className={cell}>
                                                            <div className="flex items-center justify-end gap-1">
                                                                <Button
                                                                    variant="ghost"
                                                                    size="icon"
                                                                    aria-label={`Edit ${record.operator_label} on ${dayLabel(record.trading_date)}`}
                                                                    onClick={() => onEdit(record)}
                                                                >
                                                                    <Pencil size={16} />
                                                                </Button>
                                                                <Button
                                                                    variant="ghost"
                                                                    size="icon"
                                                                    aria-label={`Delete ${record.operator_label} on ${dayLabel(record.trading_date)}`}
                                                                    onClick={() => setPendingSingle(record)}
                                                                >
                                                                    <Trash2 size={16} />
                                                                </Button>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                    </React.Fragment>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>

            <ConfirmationModal
                isOpen={!!pendingSingle}
                onClose={() => setPendingSingle(null)}
                onConfirm={() => pendingSingle && removeOne.mutate(pendingSingle.shift_sale_id)}
                title="Delete this entry?"
                description={
                    pendingSingle ? (
                        <>
                            {pendingSingle.operator_label} on {dayLabel(pendingSingle.trading_date)},
                            totalling{" "}
                            {formatCurrency(money(pendingSingle.cash_sales) + money(pendingSingle.eftpos_sales))}.
                            The day&rsquo;s totals will be recalculated without it.
                        </>
                    ) : null
                }
                confirmLabel="Delete entry"
                isLoading={removeOne.isPending}
            />

            <ConfirmationModal
                isOpen={!!pendingDay}
                onClose={() => setPendingDay(null)}
                onConfirm={() => pendingDay && removeMany.mutate(pendingDay.ids)}
                title="Delete this day's sales?"
                description={
                    pendingDay ? (
                        <>
                            All {pendingDay.records.length} clerk{" "}
                            {pendingDay.records.length === 1 ? "entry" : "entries"} on{" "}
                            {dayLabel(pendingDay.date)}, totalling {formatCurrency(pendingDay.total)}.
                            This cannot be undone.
                        </>
                    ) : null
                }
                confirmLabel="Delete day"
                isLoading={removeMany.isPending}
            />

            <ConfirmationModal
                isOpen={confirmingBulk}
                onClose={() => setConfirmingBulk(false)}
                onConfirm={() => removeMany.mutate([...selected])}
                title={`Delete ${selected.size} ${selected.size === 1 ? "entry" : "entries"}?`}
                description={
                    <>
                        This removes {selected.size} saved{" "}
                        {selected.size === 1 ? "record" : "records"} and recalculates the
                        totals for every day involved. It cannot be undone.
                    </>
                }
                confirmLabel="Delete selected"
                isLoading={removeMany.isPending}
            />
        </>
    );
}

/** CSV of the saved records — one row per clerk entry, no zero-filled days. */
export function shiftsToCsv(shifts: ShiftRecord[]): string {
    const header = ["Date", "Clerk", "Cash", "Card", "Total", "Notes"];

    const rows = shifts.map((shift) => {
        const cash = money(shift.cash_sales);
        const card = money(shift.eftpos_sales);
        return [
            shift.trading_date,
            shift.operator_label,
            cash.toFixed(2),
            card.toFixed(2),
            round(cash + card).toFixed(2),
            typeof shift.notes === "string" ? shift.notes : "",
        ];
    });

    return [header, ...rows]
        .map((row) => row.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
        .join("\n");
}
