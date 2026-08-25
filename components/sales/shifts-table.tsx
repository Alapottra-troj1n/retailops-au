"use client";

import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Pencil, Trash2, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { apiGet, apiPost, apiDelete } from "@/lib/api-client";
import { formatCurrency, cn } from "@/lib/utils";
import type { ShiftRecord } from "./shift-form-panel";

/**
 * Every saved shift in the period, as records rather than daily totals.
 *
 * The grid above answers "how did the week go"; this answers "what exactly did
 * I enter, and let me fix it". Editing and deleting belong here, on the rows
 * themselves, rather than behind a dialog opened from a daily total — a total
 * is a summary of several shifts, so it is the wrong thing to hang a delete
 * button off.
 *
 * Scrolls inside itself at a fixed height for the same reason the grid does: a
 * month of shifts would otherwise push the page miles down.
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

/** Solid, so the sticky header does not let rows scroll through it. */
const STUCK = "bg-[hsl(var(--muted))]";

interface ShiftsTableProps {
    from: string;
    to: string;
    onEdit: (shift: ShiftRecord) => void;
}

export function ShiftsTable({ from, to, onEdit }: ShiftsTableProps) {
    const queryClient = useQueryClient();
    const [selected, setSelected] = React.useState<Set<string>>(new Set());
    const [pendingSingle, setPendingSingle] = React.useState<ShiftRecord | null>(null);
    const [confirmingBulk, setConfirmingBulk] = React.useState(false);

    const { data: shifts = [], isLoading } = useQuery({
        queryKey: ["sales-shifts", from, to],
        queryFn: () => apiGet<ShiftRecord[]>(`/sales/shifts?from=${from}&to=${to}`),
    });

    // A selection is only meaningful for rows still on screen; keeping ids that
    // have scrolled out of the period would delete records the user can no
    // longer see.
    React.useEffect(() => {
        setSelected(new Set());
    }, [from, to]);

    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
        queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
        queryClient.invalidateQueries({ queryKey: ["sales"] });
    };

    const removeOne = useMutation({
        mutationFn: (id: string) => apiDelete(`/sales/shifts/${id}`),
        onSuccess: () => {
            toast.success("Shift deleted");
            invalidate();
            setPendingSingle(null);
        },
        onError: (err: Error) => {
            toast.error(err.message || "Could not delete the shift");
            setPendingSingle(null);
        },
    });

    const removeMany = useMutation({
        mutationFn: (ids: string[]) => apiPost("/sales/shifts/bulk", { shift_sale_ids: ids }),
        onSuccess: (_data, ids) => {
            toast.success(`Deleted ${ids.length} ${ids.length === 1 ? "shift" : "shifts"}`);
            invalidate();
            setSelected(new Set());
            setConfirmingBulk(false);
        },
        onError: (err: Error) => {
            toast.error(err.message || "Could not delete the shifts");
            setConfirmingBulk(false);
        },
    });

    const toggle = (id: string) => {
        setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const allSelected = shifts.length > 0 && selected.size === shifts.length;
    const someSelected = selected.size > 0 && !allSelected;

    const toggleAll = () => {
        setSelected(allSelected ? new Set() : new Set(shifts.map((s) => s.shift_sale_id)));
    };

    if (isLoading) {
        return (
            <p className="py-8 text-center text-sm text-muted-foreground">Loading shifts…</p>
        );
    }

    if (shifts.length === 0) return null;

    return (
        <>
            <div className="rounded-lg border border-border">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
                    <h2 className="text-sm font-medium">
                        Saved shifts
                        <span className="text-muted-foreground"> · {shifts.length}</span>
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
                                        aria-label="Select all shifts"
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
                                <th scope="col" className={cn("sticky top-0 z-20 border-b border-border px-4 py-3 font-medium", STUCK)}>Date</th>
                                <th scope="col" className={cn("sticky top-0 z-20 border-b border-border px-4 py-3 font-medium", STUCK)}>Clerk</th>
                                <th scope="col" className={cn("sticky top-0 z-20 border-b border-border px-4 py-3 text-right font-medium", STUCK)}>Cash</th>
                                <th scope="col" className={cn("sticky top-0 z-20 border-b border-border px-4 py-3 text-right font-medium", STUCK)}>Card</th>
                                <th scope="col" className={cn("sticky top-0 z-20 border-b border-border px-4 py-3 text-right font-medium", STUCK)}>Total</th>
                                <th scope="col" className={cn("sticky top-0 z-20 border-b border-border px-4 py-3 text-right font-medium", STUCK)}>
                                    <span className="sr-only">Actions</span>
                                </th>
                            </tr>
                        </thead>

                        <tbody>
                            {shifts.map((shift) => {
                                const cash = money(shift.cash_sales);
                                const card = money(shift.eftpos_sales);
                                const isSelected = selected.has(shift.shift_sale_id);

                                return (
                                    <tr
                                        key={shift.shift_sale_id}
                                        className={cn("hover:bg-muted/50", isSelected && "bg-muted/40")}
                                    >
                                        <td className="border-b border-border px-4 py-3">
                                            <input
                                                type="checkbox"
                                                aria-label={`Select ${shift.operator_label} on ${shift.trading_date}`}
                                                checked={isSelected}
                                                onChange={() => toggle(shift.shift_sale_id)}
                                                className="size-4 cursor-pointer align-middle accent-[hsl(var(--brand))]"
                                            />
                                        </td>
                                        <td className="border-b border-border px-4 py-3 whitespace-nowrap">
                                            {dayLabel(shift.trading_date)}
                                        </td>
                                        <td className="border-b border-border px-4 py-3">
                                            <span className="font-medium">{shift.operator_label}</span>
                                            {typeof shift.notes === "string" && shift.notes && (
                                                <span className="block text-xs text-muted-foreground">
                                                    {shift.notes}
                                                </span>
                                            )}
                                        </td>
                                        <td className="border-b border-border px-4 py-3 text-right tabular-nums">
                                            {formatCurrency(cash)}
                                        </td>
                                        <td className="border-b border-border px-4 py-3 text-right tabular-nums">
                                            {formatCurrency(card)}
                                        </td>
                                        <td className="border-b border-border px-4 py-3 text-right font-medium tabular-nums">
                                            {formatCurrency(Math.round((cash + card) * 100) / 100)}
                                        </td>
                                        <td className="border-b border-border px-4 py-3">
                                            <div className="flex items-center justify-end gap-1">
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    aria-label={`Edit ${shift.operator_label} on ${shift.trading_date}`}
                                                    onClick={() => onEdit(shift)}
                                                >
                                                    <Pencil size={16} />
                                                </Button>
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    aria-label={`Delete ${shift.operator_label} on ${shift.trading_date}`}
                                                    onClick={() => setPendingSingle(shift)}
                                                >
                                                    <Trash2 size={16} />
                                                </Button>
                                            </div>
                                        </td>
                                    </tr>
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
                title="Delete this shift?"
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
                confirmLabel="Delete shift"
                isLoading={removeOne.isPending}
            />

            <ConfirmationModal
                isOpen={confirmingBulk}
                onClose={() => setConfirmingBulk(false)}
                onConfirm={() => removeMany.mutate([...selected])}
                title={`Delete ${selected.size} ${selected.size === 1 ? "shift" : "shifts"}?`}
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

/** CSV of the saved records — one row per shift, no zero-filled days. */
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
            (Math.round((cash + card) * 100) / 100).toFixed(2),
            typeof shift.notes === "string" ? shift.notes : "",
        ];
    });

    return [header, ...rows]
        .map((row) => row.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
        .join("\n");
}
