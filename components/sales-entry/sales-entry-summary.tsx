"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Clock, ImageIcon, Lock, Loader2, Pencil, User } from "lucide-react";
import { apiGet } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { SalesVariance } from "@/lib/sales-entry";
import { SalesMismatchBadge } from "./sales-entry-badges";
import { SalesApprovalActions, SalesApprovalBadge, SalesApprovalNote } from "./sales-approval-actions";
import { ReviewEditButton } from "./review-edit-button";
import { PhotoViewer } from "@/components/ui/photo-viewer";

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
        /** Counted cash: the safe drop when there was one. */
        cash_sales: string;
        /** POS CASH Sales as printed. */
        pos_cash_sales?: string;
        /** Less SAFE DROP, the cash picked up ("" when not entered). */
        safe_drop_total?: string;
        /** POS cash - safe drop; positive means the drop was short. */
        difference?: number | null;
        mismatch?: boolean;
        eftpos_sales: string;
        notes?: string;
        entered_by_name?: string | null;
        entered_at?: string | null;
        /** The owner corrected these figures (migration 061), and what was entered before. */
        corrected_at?: string | null;
        corrected_from?: { cash_sales?: number; eftpos_sales?: number } | null;
        /** This clerk's own decision: each clerk is approved on its own. */
        approval_status?: "pending" | "approved" | "rejected";
        approval_decided_at?: string | null;
        rejection_reason?: string | null;
        /** The person may still change this clerk. */
        can_edit?: boolean;
        /** When the row was last saved; the owner's edit is refused if it changed since. */
        updated_at?: string | null;
    }>;
    image_url: string | null;
    /** Every receipt photo (migration 052), signed for 5 minutes. */
    image_urls?: string[];
    /** Each saved photo's storage path and signed link (null when it has been purged). */
    image_photos?: Array<{ path: string; url: string | null; locked?: boolean }>;
    entered_by_name: string | null;
    /** Employee ID of the person who entered it (or who is on the shift). */
    entered_by_employee_id?: string | null;
    shift?: { shift_id: string; shift_date: string; start_time: string; end_time: string };
    /** Owner approval (migration 054). Null before anything is submitted. */
    approval?: {
        status: "pending" | "approved" | "rejected";
        decided_at: string | null;
        decided_by_name: string | null;
        rejection_reason: string | null;
        /** Clerks waiting, approved, and sent back. */
        waiting?: number;
        approved?: number;
        rejected?: number;
    } | null;
    /** The caller is the owner and the entry is waiting for a decision. */
    can_decide?: boolean;
    can_edit: boolean;
    /** The owner or Sales Full access may open the full edit (Save draft / Save & approve). */
    can_review?: boolean;
    /** After clock-out only the clerks sent back may change; none can be added. */
    only_rejected?: boolean;
    /** How many clerk rows the form opens with (owner setting, migration 057). */
    default_clerks?: number;
    /** Where the task stands (lib/sales-approval.ts salesTaskProgress). */
    progress?: {
        entered: number;
        needed: number;
        missing: number;
        approved: number;
        waiting: number;
        rejected: number;
        canClockOut: boolean;
        done: boolean;
    };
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
    hideActions = false,
    onDecided,
    showLoadError = false,
}: {
    /** Say so when it can't load (the owner's review dialog). Elsewhere a
     *  person without Sales access gets nothing, as before. */
    showLoadError?: boolean;
    shiftId: string;
    itemId: string;
    /** Leave out Approve / Reject (the caller shows its own). */
    hideActions?: boolean;
    onDecided?: (status: "approved" | "rejected") => void;
    className?: string;
}) {
    const { data, isLoading, isError, refetch } = useSalesTask(shiftId, itemId);
    /** The receipt open in the viewer (Previous / Next walk the rest). */
    const [viewing, setViewing] = React.useState<number | null>(null);
    // Signed photo links expire; a broken one fetches fresh links once.
    const retried = React.useRef(false);

    if (isLoading) {
        return (
            <div className={cn("flex items-center gap-1.5 text-[11px] text-[hsl(var(--muted-foreground))]", className)}>
                <Loader2 size={12} className="animate-spin text-[hsl(var(--brand))]" aria-hidden="true" /> Loading sales entry…
            </div>
        );
    }
    if (isError || !data) {
        if (!showLoadError) return null;
        return (
            <div className={cn("flex flex-wrap items-center gap-2 rounded-lg bg-[hsl(var(--danger-light))] px-3 py-2.5 text-xs text-[hsl(var(--danger-fg))]", className)} role="alert">
                <span>This sales entry couldn&apos;t be loaded. It may have been removed from the shift.</span>
                <button type="button" onClick={() => refetch()} className="font-semibold underline underline-offset-2">
                    Try again
                </button>
            </div>
        );
    }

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
                        {data.entered_by_employee_id && (
                            <span className="truncate font-normal text-[hsl(var(--muted-foreground))]">· Employee ID {data.entered_by_employee_id}</span>
                        )}
                    </p>
                    <p className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                        {submitted && <span className="inline-flex items-center gap-1"><Clock size={11} aria-hidden="true" />Submitted {submitted}</span>}
                        {edited && <span className="inline-flex items-center gap-1"><Pencil size={11} aria-hidden="true" />Edited {edited} ({sale.edit_count}×)</span>}
                        {sale.locked_at && <span className="inline-flex items-center gap-1"><Lock size={11} aria-hidden="true" />Locked</span>}
                    </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                    {data.approval && <SalesApprovalBadge status={data.approval.status} />}
                    {flagged && data.variance && <SalesMismatchBadge amount={data.variance.drawer_variance} />}
                </div>
            </div>

            {data.approval && data.approval.status !== "pending" && (
                <div className="border-b border-[hsl(var(--border))] px-3 py-2">
                    <SalesApprovalNote approval={data.approval} />
                </div>
            )}

            {data.can_see_figures && (
                <>
                    {/* One block per clerk: label over value, so every cell aligns at any width */}
                    {(data.clerks?.length ? data.clerks : [{
                        operator_label: sale.operator_label || "",
                        cash_sales: String(sale.cash_sales ?? ""),
                        eftpos_sales: String(sale.eftpos_sales ?? ""),
                    } as NonNullable<SalesTaskResponse["clerks"]>[number]]).map((clerk, i) => (
                        <div key={clerk.shift_sale_id ?? i} className={cn("px-3 py-3", i > 0 && "border-t border-[hsl(var(--border))]")}>
                            {/* The same fields as the sales forms; the POS check only when a docket was read. */}
                            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 @sm:grid-cols-4">
                                <Figure
                                    label="Clerk"
                                    value={
                                        <span className="inline-flex flex-wrap items-center gap-1.5">
                                            {clerk.operator_label || "—"}
                                            {clerk.approval_status && <SalesApprovalBadge status={clerk.approval_status} />}
                                        </span>
                                    }
                                />
                                <Figure label="Cash sales" value={money(clerk.cash_sales)} />
                                <Figure label="Card sales" value={money(clerk.eftpos_sales)} />
                                {clerk.difference !== null && clerk.difference !== undefined ? (
                                    <Figure
                                        label={`Against POS cash ${money(clerk.pos_cash_sales)}`}
                                        value={clerk.difference === 0
                                            ? "Matches"
                                            : `${clerk.difference > 0 ? "Short" : "Over"} ${money(Math.abs(clerk.difference))}`}
                                        tone={clerk.mismatch ? "bad" : "ok"}
                                    />
                                ) : (
                                    <Figure label="Total" value={money((Number(clerk.cash_sales) || 0) + (Number(clerk.eftpos_sales) || 0))} />
                                )}
                            </dl>
                            {clerk.notes && <p className="mt-2 text-[11px] text-[hsl(var(--muted-foreground))]">{clerk.notes}</p>}
                            {clerk.corrected_at && (
                                <p className="mt-2 text-[11px] text-[hsl(var(--foreground))]">
                                    <span className="font-medium">Corrected by owner</span>
                                    {clerk.corrected_from && (
                                        <span className="text-[hsl(var(--muted-foreground))]">
                                            {" "}· entered as Cash {money(clerk.corrected_from.cash_sales)} · Card {money(clerk.corrected_from.eftpos_sales)}
                                        </span>
                                    )}
                                </p>
                            )}
                        </div>
                    ))}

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
                                                // A plain click opens the viewer; Ctrl/Cmd-click still opens a tab.
                                                if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                                                e.preventDefault();
                                                setViewing(i);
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
                    <PhotoViewer
                        photos={photos.map((src, i) => ({ src, label: `Receipt photo ${i + 1}` }))}
                        openAt={viewing}
                        onClose={() => setViewing(null)}
                        title="Receipt photo"
                    />

                    {data.variance?.reasons?.length ? (
                        <ul className="space-y-0.5 border-t border-[hsl(var(--danger))]/20 bg-[hsl(var(--danger-light))] px-3 py-2.5 text-[11px] font-medium text-[hsl(var(--danger-fg))]">
                            {data.variance.reasons.map((r) => <li key={r}>{r}</li>)}
                        </ul>
                    ) : null}
                </>
            )}

            {(data.can_review || (data.can_decide && !hideActions)) && (
                <div className="border-t border-[hsl(var(--border))] px-3 py-2.5">
                    {data.can_decide && !hideActions && (data.approval?.waiting ?? 0) > 0 && (data.approval?.approved ?? 0) + (data.approval?.rejected ?? 0) > 0 && (
                        <p className="mb-2 text-[11px] text-[hsl(var(--muted-foreground))]">
                            Your decision covers the {data.approval?.waiting === 1 ? "clerk" : `${data.approval?.waiting} clerks`} waiting; clerks already decided keep their decision.
                        </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                        {/* The full edit: any clerk, add a clerk, photos; Save draft or Save & approve. */}
                        {data.can_review && <ReviewEditButton shiftId={shiftId} itemId={itemId} />}
                        {data.can_decide && !hideActions && (
                            <SalesApprovalActions shiftId={shiftId} itemId={itemId} onDone={onDecided} waiting={data.approval?.waiting ?? 1} className="flex-1" />
                        )}
                    </div>
                </div>
            )}
        </section>
    );
}

function Figure({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "ok" | "bad" }) {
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
