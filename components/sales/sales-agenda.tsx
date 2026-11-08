"use client";

import * as React from "react";
import { ChevronDown, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn, formatCurrency } from "@/lib/utils";
import { formatTradingDate, toDateKey, tradingDateSentence, weekdayShort } from "@/lib/calendar-period";
import type { PeriodSales } from "@/lib/sales-engine";
import { money, recordTotal } from "./use-sales-records";
import type { ShiftRecord } from "./shift-form-panel";
import type { ApprovalEntry } from "./sales-approvals";
import { WaitingEntry } from "./waiting-entry";

/* ============================================
   The Sales page on a phone: a day-by-day agenda, for the table and the
   calendar views alike.

   A clerk-per-column table needs sideways scrolling on a phone, and a
   seven-column calendar leaves each day a thumb-width box. Here each day is a
   card read top to bottom: the date and its total, one line per clerk (cash,
   card, total), Edit and Delete as full-size targets, and any staff entry
   waiting for approval with Approve / Send back right there.

   Most recent first: on a phone the owner checks today and yesterday. Days
   after today are left out unless something is recorded; empty past days
   fold into one slim line so a month is not thirty blank cards.
   ============================================ */

interface SalesAgendaProps {
    summary: PeriodSales;
    recordsByDate: Map<string, ShiftRecord[]>;
    waitingByDate?: Map<string, ApprovalEntry[]>;
    onAdd?: (tradingDate: string) => void;
    onEditDay?: (tradingDate: string) => void;
    onDelete?: (records: ShiftRecord[]) => void;
}

export function SalesAgenda({ summary, recordsByDate, waitingByDate, onAdd, onEditDay, onDelete }: SalesAgendaProps) {
    const today = React.useMemo(() => toDateKey(new Date()), []);
    const [showEmpty, setShowEmpty] = React.useState(false);

    const days = React.useMemo(() => [...summary.days].reverse(), [summary.days]);
    const rows = days.filter((d) => {
        const has = (recordsByDate.get(d.trading_date)?.length ?? 0) > 0 || (waitingByDate?.get(d.trading_date)?.length ?? 0) > 0;
        return has || d.trading_date <= today;
    });
    const emptyCount = rows.filter((d) => (recordsByDate.get(d.trading_date)?.length ?? 0) === 0 && (waitingByDate?.get(d.trading_date)?.length ?? 0) === 0).length;

    return (
        <div className="space-y-3">
            {rows.map((day) => {
                const records = recordsByDate.get(day.trading_date) ?? [];
                const waiting = waitingByDate?.get(day.trading_date) ?? [];
                const isToday = day.trading_date === today;

                if (records.length === 0 && waiting.length === 0) {
                    if (!showEmpty && !isToday) return null;
                    return (
                        <div key={day.trading_date} className="flex min-h-12 items-center justify-between rounded-xl border border-dashed border-[hsl(var(--border))] px-4 py-2">
                            <span className="text-sm text-[hsl(var(--muted-foreground))]">
                                <span className="font-medium text-[hsl(var(--foreground))]">{weekdayShort(day.trading_date)} {formatTradingDate(day.trading_date)}</span>
                                {isToday ? " · today" : ""} · nothing entered
                            </span>
                            {onAdd && (
                                <Button variant="ghost" size="sm" className="-mr-2 h-11 text-[hsl(var(--brand))]" onClick={() => onAdd(day.trading_date)}>
                                    <Plus size={16} aria-hidden="true" /> Add
                                </Button>
                            )}
                        </div>
                    );
                }

                return (
                    <section
                        key={day.trading_date}
                        aria-label={tradingDateSentence(day.trading_date)}
                        className={cn(
                            "overflow-hidden rounded-xl border bg-[hsl(var(--card))]",
                            isToday ? "border-[hsl(var(--brand))]/30" : "border-[hsl(var(--border))]",
                        )}
                    >
                        <header className="flex items-start justify-between gap-3 px-4 pb-2 pt-3.5">
                            <div>
                                <p className="text-[11px] font-black uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]">
                                    {weekdayShort(day.trading_date)}{isToday ? " · Today" : ""}
                                </p>
                                <h3 className="text-base font-semibold tabular-nums">{formatTradingDate(day.trading_date)}</h3>
                            </div>
                            {records.length > 0 && (
                                <div className="text-right">
                                    <p className="text-lg font-bold tabular-nums tracking-tight">{formatCurrency(day.total_sales)}</p>
                                    <p className="text-xs tabular-nums text-[hsl(var(--muted-foreground))]">
                                        Cash {formatCurrency(day.cash_sales)} · Card {formatCurrency(day.card_sales)}
                                    </p>
                                </div>
                            )}
                        </header>

                        {records.length > 0 && (
                            <ul className="divide-y divide-[hsl(var(--border))] border-t border-[hsl(var(--border))]">
                                {records.map((r) => (
                                    <li key={r.shift_sale_id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                                        <div className="min-w-0">
                                            <p className="truncate text-sm font-medium">{r.operator_label}</p>
                                            <p className="truncate text-xs tabular-nums text-[hsl(var(--muted-foreground))]">
                                                Cash {formatCurrency(money(r.cash_sales))} · Card {formatCurrency(money(r.eftpos_sales))}
                                                {r.entered_by_name ? ` · ${r.entered_by_name}` : ""}
                                            </p>
                                        </div>
                                        <span className="shrink-0 text-sm font-semibold tabular-nums">{formatCurrency(recordTotal(r))}</span>
                                    </li>
                                ))}
                            </ul>
                        )}

                        {waiting.length > 0 && (
                            <div className="space-y-2 border-t border-[hsl(var(--border))] bg-[hsl(var(--warning-light))]/40 p-3">
                                {waiting.map((entry) => (
                                    <WaitingEntry key={`${entry.shift_id}-${entry.approval_status}`} entry={entry} />
                                ))}
                            </div>
                        )}

                        {records.length > 0 && (onEditDay || onDelete) && (
                            <div className="flex border-t border-[hsl(var(--border))]">
                                {onEditDay && (
                                    <button
                                        type="button"
                                        onClick={() => onEditDay(day.trading_date)}
                                        className="flex h-12 flex-1 items-center justify-center gap-2 text-sm font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--muted))] focus-visible:bg-[hsl(var(--muted))] focus-visible:outline-none"
                                    >
                                        <Pencil size={16} aria-hidden="true" /> Edit
                                    </button>
                                )}
                                {onDelete && (
                                    <button
                                        type="button"
                                        onClick={() => onDelete(records)}
                                        className="flex h-12 flex-1 items-center justify-center gap-2 border-l border-[hsl(var(--border))] text-sm font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--danger-light))] hover:text-[hsl(var(--danger-fg))] focus-visible:outline-none focus-visible:text-[hsl(var(--danger-fg))]"
                                    >
                                        <Trash2 size={16} aria-hidden="true" /> Delete
                                    </button>
                                )}
                            </div>
                        )}
                    </section>
                );
            })}

            {emptyCount > 0 && (
                <Button variant="outline" className="h-11 w-full" onClick={() => setShowEmpty((v) => !v)} aria-expanded={showEmpty}>
                    <ChevronDown size={16} className={cn("transition-transform", showEmpty && "rotate-180")} aria-hidden="true" />
                    {showEmpty ? "Hide days with nothing entered" : `Show ${emptyCount} day${emptyCount === 1 ? "" : "s"} with nothing entered`}
                </Button>
            )}

            {/* The period's bottom line, as the table's footer has it. */}
            <dl className="grid grid-cols-3 gap-2 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 text-center">
                <div>
                    <dt className="text-xs text-[hsl(var(--muted-foreground))]">Cash</dt>
                    <dd className="text-sm font-semibold tabular-nums">{formatCurrency(summary.cash_sales)}</dd>
                </div>
                <div>
                    <dt className="text-xs text-[hsl(var(--muted-foreground))]">Card</dt>
                    <dd className="text-sm font-semibold tabular-nums">{formatCurrency(summary.card_sales)}</dd>
                </div>
                <div>
                    <dt className="text-xs text-[hsl(var(--muted-foreground))]">Total</dt>
                    <dd className="text-sm font-bold tabular-nums">{formatCurrency(summary.total_sales)}</dd>
                </div>
            </dl>
        </div>
    );
}
