"use client";

import { useQuery } from "@tanstack/react-query";
import { Clock, ImageIcon, Lock, Loader2, Pencil, User } from "lucide-react";
import { apiGet } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { SalesVariance } from "@/lib/sales-entry";
import { SalesMismatchBadge } from "./sales-entry-badges";

/* ============================================
   Who entered the sales, when, and what — the read-only view of a Sales
   Entry task. Shown under the task wherever owners and managers look at a
   shift's tasks (Attendance, Shifts, the roster). The figures appear only to
   the owner and anyone granted Sales; everyone else sees who and when.
   ============================================ */

// A ShiftSale row as the API returns it; loose like the pages that render tasks.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SaleRow = Record<string, any>;

export interface SalesTaskResponse {
    item: SaleRow;
    sale: SaleRow | null;
    image_url: string | null;
    entered_by_name: string | null;
    can_edit: boolean;
    can_see_figures: boolean;
    read_only_reason: string | null;
    threshold: number;
    variance: SalesVariance | null;
}

export function salesTaskQueryKey(shiftId: string, itemId: string) {
    return ["sales-task", shiftId, itemId] as const;
}

export function useSalesTask(shiftId: string | null | undefined, itemId: string | null | undefined, enabled = true) {
    return useQuery({
        queryKey: salesTaskQueryKey(shiftId ?? "", itemId ?? ""),
        queryFn: () => apiGet<SalesTaskResponse>(`/shift/${shiftId}/checklist/${itemId}/sales`),
        enabled: enabled && !!shiftId && !!itemId,
        staleTime: 30_000,
    });
}

export function formatWhen(iso: string | null | undefined): string | null {
    if (!iso) return null;
    return new Date(iso).toLocaleString(undefined, {
        day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
    });
}

function money(v: unknown): string {
    const n = Number(v);
    return v === null || v === undefined || v === "" || !Number.isFinite(n) ? "—" : `$${n.toFixed(2)}`;
}

export function SalesEntrySummary({
    shiftId,
    itemId,
    className,
}: {
    shiftId: string;
    itemId: string;
    className?: string;
}) {
    const { data, isLoading, isError } = useSalesTask(shiftId, itemId);

    if (isLoading) {
        return (
            <div className={cn("mt-2 flex items-center gap-1.5 text-[10px] text-violet-500", className)}>
                <Loader2 size={11} className="animate-spin" /> Loading sales entry…
            </div>
        );
    }
    if (isError || !data) return null;

    const sale = data.sale;
    if (!sale) {
        return (
            <p className={cn("mt-2 text-[10px] font-semibold text-violet-600 dark:text-violet-300", className)}>
                Not submitted yet — clock-out is blocked until it is.
            </p>
        );
    }

    const submitted = formatWhen(sale.submitted_at);
    const edited = sale.edit_count > 0 ? formatWhen(sale.updated_at) : null;

    return (
        <div className={cn("mt-2 space-y-2 rounded-lg border border-violet-200 bg-white/70 p-2.5 dark:border-violet-500/30 dark:bg-violet-950/20", className)}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1 font-bold">
                    <User size={11} className="text-violet-500" />
                    {data.entered_by_name || "Unknown"}
                </span>
                {submitted && (
                    <span className="inline-flex items-center gap-1">
                        <Clock size={11} className="text-violet-500" />
                        Submitted {submitted}
                    </span>
                )}
                {edited && (
                    <span className="inline-flex items-center gap-1">
                        <Pencil size={11} className="text-violet-500" />
                        Edited {edited} ({sale.edit_count}×)
                    </span>
                )}
                {sale.locked_at && (
                    <span className="inline-flex items-center gap-1 text-slate-400">
                        <Lock size={11} /> Locked at clock-out
                    </span>
                )}
                {sale.variance_flagged && data.variance && (
                    <SalesMismatchBadge amount={data.variance.drawer_variance} />
                )}
            </div>

            {data.can_see_figures && (
                <div className="flex items-start gap-3">
                    <dl className="grid flex-1 grid-cols-2 gap-x-4 gap-y-0.5 text-[10px] sm:grid-cols-3">
                        <Figure label="Clerk" value={sale.operator_label || "—"} />
                        <Figure label="Cash sales" value={money(sale.cash_sales)} />
                        <Figure label="EFTPOS sales" value={money(sale.eftpos_sales)} />
                        <Figure label="Opening float" value={money(sale.opening_float)} />
                        <Figure label="Safe drop" value={money(sale.safe_drop_total)} />
                        <Figure label="Slip value" value={money(sale.safe_drop_slip_total)} />
                        <Figure
                            label="Left in drawer"
                            value={money(sale.drawer_variance)}
                            tone={sale.variance_flagged ? "bad" : "ok"}
                        />
                    </dl>
                    {data.image_url ? (
                        <a
                            href={data.image_url}
                            target="_blank"
                            rel="noreferrer"
                            className="shrink-0 overflow-hidden rounded-md border border-violet-200 shadow-sm transition-transform hover:scale-105"
                            title="Open docket photo"
                        >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={data.image_url} alt="Docket" className="h-14 w-11 object-cover" />
                        </a>
                    ) : (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[9px] text-slate-400" title="Photos are removed after 30 days">
                            <ImageIcon size={11} /> {sale.image_purged_at ? "Photo removed" : "No photo"}
                        </span>
                    )}
                </div>
            )}

            {data.can_see_figures && data.variance?.reasons?.length ? (
                <ul className="space-y-0.5 text-[10px] font-semibold text-rose-600 dark:text-rose-300">
                    {data.variance.reasons.map((r) => <li key={r}>{r}</li>)}
                </ul>
            ) : null}
        </div>
    );
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: "ok" | "bad" }) {
    return (
        <div className="flex items-baseline justify-between gap-2">
            <dt className="text-slate-400">{label}</dt>
            <dd className={cn(
                "font-bold tabular-nums text-slate-700 dark:text-slate-200",
                tone === "bad" && "text-rose-600 dark:text-rose-300",
            )}>
                {value}
            </dd>
        </div>
    );
}
