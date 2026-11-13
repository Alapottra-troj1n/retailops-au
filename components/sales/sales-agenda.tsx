"use client";

import * as React from "react";
import { ChevronDown, MoreVertical, Pencil, Plus, Trash2 } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { cn, formatCurrency } from "@/lib/utils";
import { formatTradingDate, toDateKey, tradingDateSentence, weekdayShort } from "@/lib/calendar-period";
import type { PeriodSales } from "@/lib/sales-engine";
import { money, recordTotal } from "./use-sales-records";
import type { ShiftRecord } from "./shift-form-panel";
import type { ApprovalEntry } from "./sales-approvals";
import { WaitingEntry } from "./waiting-entry";
import { SalesDaySheet } from "./sales-day-sheet";

/* ============================================
   The Sales page on a phone: a day-by-day agenda, for the table and the
   calendar views alike.

   A clerk-per-column table needs sideways scrolling on a phone, and a
   seven-column calendar leaves each day a thumb-width box. Here each day is a
   card read top to bottom: the date and its total, one line per clerk (cash,
   card, total, on one line), Edit and Delete in a ⋮ menu, and any staff entry
   waiting for approval with Approve / Send back right there. A day holding
   only a staff entry shows that entry as the card, date and all.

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
    /** The day whose details sheet is open (tap a card). */
    const [openDay, setOpenDay] = React.useState<string | null>(null);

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

                // Only staff entries on this day (sent back or waiting): the entry
                // is the card, with the date in its own first line. No day
                // wrapper around it just to carry a date.
                if (records.length === 0) {
                    return (
                        <div key={day.trading_date} className="space-y-3">
                            {waiting.map((entry) => (
                                <WaitingEntry
                                    key={`${entry.shift_id}-${entry.approval_status}`}
                                    entry={entry}
                                    layout="agenda"
                                    dateLabel={`${weekdayShort(day.trading_date)} ${formatTradingDate(day.trading_date)}${isToday ? " · Today" : ""}`}
                                />
                            ))}
                        </div>
                    );
                }

                const many = records.length > 1;
                // Figures take only the width they need, so the clerk's name keeps
                // the rest even on a 360 px phone.
                const cols = many
                    ? "grid-cols-[minmax(3.5rem,1fr)_auto_auto_auto]"
                    : "grid-cols-[minmax(3.5rem,1fr)_auto_auto]";

                return (
                    <section
                        key={day.trading_date}
                        aria-label={tradingDateSentence(day.trading_date)}
                        className={cn(
                            "overflow-hidden rounded-xl border bg-[hsl(var(--card))]",
                            isToday ? "border-[hsl(var(--brand))]/30" : "border-[hsl(var(--border))]",
                        )}
                    >
                        {/* Tapping the day (header or clerks) opens its details. The
                            button is stretched over this area; the ⋮ menu sits above it. */}
                        <div className="relative transition-colors active:bg-[hsl(var(--muted))]/60 [@media(hover:hover)]:hover:bg-[hsl(var(--muted))]/40">
                        {/* One line: the day, its total, and its actions. */}
                        <header className="flex items-center gap-2 py-2 pl-4 pr-1.5">
                            <h3 className="min-w-0 flex-1 truncate text-[15px] font-semibold tabular-nums">
                                <button
                                    type="button"
                                    onClick={() => setOpenDay(day.trading_date)}
                                    aria-haspopup="dialog"
                                    aria-label={`Details for ${tradingDateSentence(day.trading_date)}`}
                                    className="text-left after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-t-xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-[hsl(var(--ring))]/40"
                                >
                                    {weekdayShort(day.trading_date)} {formatTradingDate(day.trading_date)}
                                </button>
                                {isToday && <span className="font-medium text-[hsl(var(--brand))]"> · Today</span>}
                            </h3>
                            <p className="shrink-0 text-lg font-bold tabular-nums tracking-tight">{formatCurrency(day.total_sales)}</p>
                            {(onEditDay || onDelete) ? (
                                <span className="relative z-10"><DayMenu
                                    label={tradingDateSentence(day.trading_date)}
                                    onEdit={onEditDay ? () => onEditDay(day.trading_date) : undefined}
                                    onDelete={onDelete ? () => onDelete(records) : undefined}
                                    clerks={records.length}
                                /></span>
                            ) : <span className="w-2.5" aria-hidden="true" />}
                        </header>

                        {/* One line per clerk: name, cash, card (and total when the
                            day has several clerks — with one, the header is it). */}
                        <div className="border-t border-[hsl(var(--border))] px-4 pb-1 pt-2">
                            <div className={cn("grid gap-x-3 pb-1 text-[11px] font-medium text-[hsl(var(--muted-foreground))]", cols)}>
                                <span>Clerk</span>
                                <span className="text-right">Cash</span>
                                <span className="text-right">Card</span>
                                {many && <span className="text-right">Total</span>}
                            </div>
                            <ul className="divide-y divide-[hsl(var(--border))]">
                                {records.map((r) => (
                                    <li key={r.shift_sale_id} className={cn("grid items-baseline gap-x-3 py-2 text-sm tabular-nums", cols)}>
                                        <span className="min-w-0">
                                            <span className="block truncate font-medium">{r.operator_label}</span>
                                            {r.entered_by_name && (
                                                <span className="block truncate text-[11px] text-[hsl(var(--muted-foreground))]">{r.entered_by_name}</span>
                                            )}
                                            {/* The owner changed these figures (migration 061): its own line, never cut off. */}
                                            {!!r.corrected_at && (
                                                <span className="block text-[11px] font-medium text-[hsl(var(--foreground))]">Corrected by owner</span>
                                            )}
                                        </span>
                                        <span className="text-right">{formatCurrency(money(r.cash_sales))}</span>
                                        <span className="text-right">{formatCurrency(money(r.eftpos_sales))}</span>
                                        {many && <span className="text-right font-semibold">{formatCurrency(recordTotal(r))}</span>}
                                    </li>
                                ))}
                                {many && (
                                    <li className={cn("grid items-baseline gap-x-3 py-2 text-sm font-semibold tabular-nums", cols)}>
                                        <span className="text-[hsl(var(--muted-foreground))]">Day</span>
                                        <span className="text-right">{formatCurrency(day.cash_sales)}</span>
                                        <span className="text-right">{formatCurrency(day.card_sales)}</span>
                                        <span className="text-right">{formatCurrency(day.total_sales)}</span>
                                    </li>
                                )}
                            </ul>
                        </div>
                        </div>

                        <SalesDaySheet
                            tradingDate={day.trading_date}
                            records={records}
                            open={openDay === day.trading_date}
                            onOpenChange={(v) => setOpenDay(v ? day.trading_date : null)}
                            onEdit={onEditDay ? () => onEditDay(day.trading_date) : undefined}
                            onDelete={onDelete ? () => onDelete(records) : undefined}
                        />

                        {/* Staff entries on a day that also has approved sales: a flat,
                            tinted section of the same card — never a card in a card. */}
                        {waiting.map((entry) => (
                            <WaitingEntry
                                key={`${entry.shift_id}-${entry.approval_status}`}
                                entry={entry}
                                layout="agenda-inline"
                            />
                        ))}
                    </section>
                );
            })}

            {emptyCount > 0 && (
                <Button variant="outline" className="h-11 w-full" onClick={() => setShowEmpty((v) => !v)} aria-expanded={showEmpty}>
                    <ChevronDown size={16} className={cn("transition-transform", showEmpty && "rotate-180")} aria-hidden="true" />
                    {showEmpty ? "Hide days with nothing entered" : `Show ${emptyCount} day${emptyCount === 1 ? "" : "s"} with nothing entered`}
                </Button>
            )}

        </div>
    );
}

/** ⋮ on a day card: Edit and Delete for the whole day, out of the way until needed. */
function DayMenu({ label, onEdit, onDelete, clerks }: { label: string; onEdit?: () => void; onDelete?: () => void; clerks: number }) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    aria-label={`Actions for ${label}`}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/30 data-[state=open]:bg-[hsl(var(--muted))] data-[state=open]:text-[hsl(var(--foreground))]"
                >
                    <MoreVertical size={18} aria-hidden="true" />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
                {onEdit && (
                    <DropdownMenuItem onSelect={onEdit} className="min-h-11">
                        <Pencil size={15} aria-hidden="true" /> Edit day
                    </DropdownMenuItem>
                )}
                {onDelete && (
                    <DropdownMenuItem
                        onSelect={onDelete}
                        className="min-h-11 text-[hsl(var(--danger-fg))] focus:bg-[hsl(var(--danger-light))] focus:text-[hsl(var(--danger-fg))]"
                    >
                        <Trash2 size={15} aria-hidden="true" /> {clerks > 1 ? `Delete day (${clerks} clerks)` : "Delete day"}
                    </DropdownMenuItem>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
