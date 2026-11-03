"use client";

import * as React from "react";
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
    clerks?: Array<{
        shift_sale_id?: string;
        operator_label: string;
        cash_sales: string;
        eftpos_sales: string;
        notes?: string;
        entered_by_name?: string | null;
        entered_at?: string | null;
    }>;
    image_url: string | null;
    /** Every receipt photo (migration 052), signed for 5 minutes. */
    image_urls?: string[];
    /** Each saved photo's storage path and signed link (null when it has been purged). */
    image_photos?: Array<{ path: string; url: string | null }>;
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
    onOpenImage,
    className,
}: {
    shiftId: string;
    itemId: string;
    /** Open a receipt in the page's own image viewer. Without it, a photo opens in a new tab. */
    onOpenImage?: (url: string) => void;
    className?: string;
}) {
    const { data, isLoading, isError, refetch } = useSalesTask(shiftId, itemId);
    // Signed photo links expire; a broken one fetches fresh links once.
    const retried = React.useRef(false);

    if (isLoading) {
        return (
            <div className={cn("flex items-center gap-1.5 text-[11px] text-[hsl(var(--muted-foreground))]", className)}>
                <Loader2 size={12} className="animate-spin text-[hsl(var(--brand))]" aria-hidden="true" /> Loading sales entry…
            </div>
        );
    }
    if (isError || !data) return null;

    const sale = data.sale;
    if (!sale) {
        return (
            <p className={cn("inline-flex items-center gap-1.5 self-start rounded-full bg-[hsl(var(--warning-light))] px-2.5 py-1 text-[11px] font-semibold text-[hsl(var(--warning-fg))]", className)}>
                <Clock size={12} aria-hidden="true" /> Not submitted yet — clock-out is blocked until it is
            </p>
        );
    }

    const submitted = formatWhen(sale.submitted_at);
    const edited = sale.edit_count > 0 ? formatWhen(sale.updated_at) : null;
    const photos = data.image_urls?.length ? data.image_urls : data.image_url ? [data.image_url] : [];
    const flagged = !!sale.variance_flagged;

    return (
        // Laid out by its own width (container queries), not the window's: it sits in a
        // 512px drawer on desktop, where window breakpoints squeezed it into three columns.
        <section className={cn("@container w-full overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))]", className)}>
            {/* Who and when */}
            <div className="flex items-start justify-between gap-3 border-b border-[hsl(var(--border))] px-3 py-2.5">
                <div className="min-w-0 space-y-0.5">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-[hsl(var(--foreground))]">
                        <User size={13} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                        <span className="truncate">{data.entered_by_name || "Unknown"}</span>
                    </p>
                    <p className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                        {submitted && <span className="inline-flex items-center gap-1"><Clock size={11} aria-hidden="true" />Submitted {submitted}</span>}
                        {edited && <span className="inline-flex items-center gap-1"><Pencil size={11} aria-hidden="true" />Edited {edited} ({sale.edit_count}×)</span>}
                        {sale.locked_at && <span className="inline-flex items-center gap-1"><Lock size={11} aria-hidden="true" />Locked</span>}
                    </p>
                </div>
                {flagged && data.variance && <SalesMismatchBadge amount={data.variance.drawer_variance} className="shrink-0" />}
            </div>

            {data.can_see_figures && (
                <>
                    {/* Figures: label over value, so every cell aligns at any width */}
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 px-3 py-3 @sm:grid-cols-3">
                        <Figure label="Clerk" value={sale.operator_label || "—"} />
                        <Figure label="Cash sales" value={money(sale.cash_sales)} />
                        <Figure label="EFTPOS sales" value={money(sale.eftpos_sales)} />
                        <Figure label="Opening float" value={money(sale.opening_float)} />
                        <Figure label="Safe drop" value={money(sale.safe_drop_total)} />
                        <Figure label="Slip value" value={money(sale.safe_drop_slip_total)} />
                        <Figure label="Left in drawer" value={money(sale.drawer_variance)} tone={flagged ? "bad" : "ok"} />
                    </dl>

                    {/* Receipts */}
                    <div className="border-t border-[hsl(var(--border))] px-3 py-2.5">
                        <p className="mb-2 text-[10px] font-black uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]">
                            Receipts{photos.length > 0 && ` (${photos.length})`}
                        </p>
                        {photos.length > 0 ? (
                            <ul className="flex flex-wrap gap-2">
                                {photos.map((url, i) => (
                                    <li key={url}>
                                        <a
                                            href={url}
                                            target="_blank"
                                            rel="noreferrer"
                                            onClick={(e) => {
                                                if (!onOpenImage) return;
                                                e.preventDefault();
                                                onOpenImage(url);
                                            }}
                                            className="block h-20 w-16 overflow-hidden rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--muted))] transition-colors hover:border-[hsl(var(--brand))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--brand))]/20"
                                            aria-label={`View receipt photo ${i + 1}`}
                                        >
                                            {/* eslint-disable-next-line @next/next/no-img-element */}
                                            <img
                                                src={url}
                                                alt=""
                                                loading="lazy"
                                                className="h-full w-full object-cover"
                                                onError={() => {
                                                    if (retried.current) return;
                                                    retried.current = true;
                                                    void refetch();
                                                }}
                                            />
                                        </a>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className="inline-flex items-center gap-1.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                                <ImageIcon size={12} aria-hidden="true" />
                                {sale.image_purged_at ? "Removed after 30 days — the figures are kept." : "No photo attached."}
                            </p>
                        )}
                    </div>

                    {data.variance?.reasons?.length ? (
                        <ul className="space-y-0.5 border-t border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))] px-3 py-2.5 text-[11px] font-medium text-[hsl(var(--danger-fg))]">
                            {data.variance.reasons.map((r) => <li key={r}>{r}</li>)}
                        </ul>
                    ) : null}
                </>
            )}
        </section>
    );
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: "ok" | "bad" }) {
    return (
        <div className="min-w-0">
            <dt className="text-[11px] text-[hsl(var(--muted-foreground))]">{label}</dt>
            <dd className={cn(
                "truncate text-[13px] font-semibold tabular-nums text-[hsl(var(--foreground))]",
                tone === "bad" && "text-[hsl(var(--danger-fg))]",
            )}>
                {value}
            </dd>
        </div>
    );
}
