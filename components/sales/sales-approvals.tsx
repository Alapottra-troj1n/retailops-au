"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, ChevronRight, Clock, History, ImageIcon } from "lucide-react";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { apiGet } from "@/lib/api-client";
import { cn, formatCurrency } from "@/lib/utils";
import type { SalesApprovalStatus } from "@/lib/sales-approval";
import { SalesEntrySummary, formatWhen } from "@/components/sales-entry/sales-entry-summary";
import { Button } from "@/components/ui/button";
import { useCanDecideSales } from "@/components/sales-entry/sales-approval-actions";
import { WaitingEntry } from "./waiting-entry";

/* ============================================
   Staff Sales Entries for the owner (migration 054), at the top of the Sales
   page — now a slim attention bar (2026-11-08). Approving happens on each
   day's row in the table, calendar and phone agenda; this bar says how much
   is waiting across ALL dates (an entry from last week is not in this week's
   table) and "Review" opens the full queue in a sheet: Waiting, Sent back,
   Approved. Nothing waiting: one quiet line with History.

   A notification link (/owner/sales?review=<shift_id>) opens that entry.
   Only approved entries count in the totals below the list.
   ============================================ */

export interface ApprovalEntry {
    shift_id: string;
    checklist_item_id: string;
    trading_date: string;
    shift_start: string | null;
    shift_end: string | null;
    entered_by_name: string | null;
    entered_by_employee_id: string | null;
    submitted_at: string | null;
    updated_at: string | null;
    edit_count: number;
    clocked_out: boolean;
    clerks: Array<{ shift_sale_id?: string; operator_label: string; cash_sales: number; eftpos_sales: number; mismatch: boolean; approval_status?: SalesApprovalStatus }>;
    cash_total: number;
    card_total: number;
    total: number;
    mismatch: boolean;
    photo_count: number;
    approval_status: SalesApprovalStatus;
    rejection_reason: string | null;
}

export interface ApprovalsResponse {
    entries: ApprovalEntry[];
    setup_required: boolean;
}

const TABS: Array<{ status: SalesApprovalStatus; label: string }> = [
    { status: "pending", label: "Waiting" },
    { status: "rejected", label: "Sent back" },
    { status: "approved", label: "Approved" },
];

function tradingDay(date: string): string {
    const d = new Date(`${date}T00:00:00`);
    return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

export function SalesApprovals() {
    const router = useRouter();
    const params = useSearchParams();
    // The owner or Sales full access decides; anyone else here only looks.
    const canDecide = useCanDecideSales();
    const reviewShift = params.get("review");

    const [sheetOpen, setSheetOpen] = React.useState(false);
    const [tab, setTab] = React.useState<SalesApprovalStatus>("pending");
    const [open, setOpen] = React.useState<{ shiftId: string; itemId: string } | null>(null);

    // Same keys as the rows (use-waiting-sales.ts): one fetch, one refresh.
    const { data: pending } = useQuery({
        queryKey: ["sales-approvals", "pending"],
        queryFn: () => apiGet<ApprovalsResponse>("/sales/approvals?status=pending"),
        staleTime: 15_000,
        refetchInterval: 60_000,
        refetchOnWindowFocus: true,
    });
    const { data: rejected } = useQuery({
        queryKey: ["sales-approvals", "rejected"],
        queryFn: () => apiGet<ApprovalsResponse>("/sales/approvals?status=rejected"),
        staleTime: 15_000,
    });
    const { data: approved, isLoading: approvedLoading } = useQuery({
        queryKey: ["sales-approvals", "approved"],
        queryFn: () => apiGet<ApprovalsResponse>("/sales/approvals?status=approved"),
        enabled: sheetOpen && tab === "approved",
        staleTime: 15_000,
    });

    // From a notification: open that shift's entry, whatever its status.
    const { data: linked, isError: linkedFailed } = useQuery({
        queryKey: ["sales-approvals", "shift", reviewShift],
        queryFn: () => apiGet<ApprovalsResponse>(`/sales/approvals?shift_id=${encodeURIComponent(reviewShift ?? "")}`),
        enabled: !!reviewShift,
    });
    React.useEffect(() => {
        if (!reviewShift) return;
        const entry = linked?.entries?.[0];
        if (entry) {
            setTab(entry.approval_status);
            setOpen({ shiftId: entry.shift_id, itemId: entry.checklist_item_id });
        } else if (linkedFailed || (linked && !linked.setup_required)) {
            // Nothing to open: say so rather than leave the owner wondering.
            toast.error("That sales entry is no longer available. It may have been removed from the shift.");
            router.replace("/owner/sales", { scroll: false });
        }
    }, [linked, linkedFailed, reviewShift, router]);

    const close = () => {
        setOpen(null);
        if (reviewShift) router.replace("/owner/sales", { scroll: false });
    };

    if (pending?.setup_required) {
        return (
            <p className="mb-6 shrink-0 rounded-lg bg-[hsl(var(--warning-light))] px-4 py-3 text-sm text-[hsl(var(--warning-fg))]">
                Sales approval is not switched on yet: run migration 054. Until then, staff sales entries count straight away.
            </p>
        );
    }

    const waitingList = pending?.entries ?? [];
    const sentBackList = rejected?.entries ?? [];
    const waitingTotal = waitingList.reduce((t, e) => t + e.total, 0);
    const counts: Record<SalesApprovalStatus, number | null> = { pending: waitingList.length, rejected: sentBackList.length, approved: null };
    const lists: Record<SalesApprovalStatus, ApprovalEntry[]> = { pending: waitingList, rejected: sentBackList, approved: approved?.entries ?? [] };
    const shown = lists[tab];

    const openSheet = (to: SalesApprovalStatus) => { setTab(to); setSheetOpen(true); };

    return (
        <>
            {/* shrink-0: the page body is a full-height flex column; an
                overflow-hidden child of one is squeezed on short screens. */}
            {waitingList.length > 0 ? (
                <div
                    role="status"
                    className="mb-6 flex shrink-0 flex-col gap-3 rounded-xl border border-[hsl(var(--warning))]/50 bg-[hsl(var(--card))] px-4 py-3 shadow-[0_1px_2px_0_rgb(0_0_0/0.05)] sm:flex-row sm:items-center sm:justify-between"
                >
                    <div className="flex min-w-0 items-start gap-3">
                        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]">
                            <Clock size={16} aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                            <p className="text-sm font-semibold">
                                {waitingList.length} staff {waitingList.length === 1 ? "entry" : "entries"} waiting for {canDecide ? "your" : "the owner's"} approval
                            </p>
                            <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                <span className="font-medium tabular-nums text-[hsl(var(--foreground))]">{formatCurrency(waitingTotal)}</span> not in the totals yet
                                {sentBackList.length > 0 && <> · {sentBackList.length} sent back to staff</>}
                                {canDecide && <span className="hidden sm:inline"> · or approve on each day below</span>}
                            </p>
                        </div>
                    </div>
                    <Button className="h-11 w-full shrink-0 sm:h-10 sm:w-auto" onClick={() => openSheet("pending")}>
                        {canDecide ? "Review" : "View"} {waitingList.length > 1 ? `all ${waitingList.length}` : ""} <ChevronRight size={16} aria-hidden="true" />
                    </Button>
                </div>
            ) : (
                <div className="mb-4 flex shrink-0 items-center justify-between gap-3 px-1 text-sm">
                    <span className="flex items-center gap-2 text-[hsl(var(--muted-foreground))]">
                        <CheckCircle2 size={15} className="text-[hsl(var(--success))]" aria-hidden="true" />
                        {sentBackList.length > 0
                            ? `No staff sales waiting · ${sentBackList.length} sent back to staff`
                            : "No staff sales waiting for approval"}
                    </span>
                    <Button variant="ghost" size="sm" className="h-10" onClick={() => openSheet(sentBackList.length > 0 ? "rejected" : "approved")}>
                        <History size={14} aria-hidden="true" /> History
                    </Button>
                </div>
            )}

            {/* The whole queue, every date */}
            <Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
                <DialogContent variant="sheet" className="sm:max-w-3xl">
                    <DialogHeader className="text-left">
                        <DialogTitle>Staff sales entries</DialogTitle>
                        <DialogDescription>
                            {canDecide
                                ? "Approved sales count in your totals; sent-back ones go to the employee with your reason."
                                : "Only approved sales count in the totals. Waiting entries are approved by the owner or someone with Sales full access."}
                        </DialogDescription>
                        <div role="tablist" aria-label="Status" className="mt-3 grid grid-cols-3 rounded-lg bg-[hsl(var(--muted))] p-0.5">
                            {TABS.map((t) => (
                                <button
                                    key={t.status}
                                    role="tab"
                                    aria-selected={tab === t.status}
                                    onClick={() => setTab(t.status)}
                                    className={cn(
                                        "flex h-10 items-center justify-center gap-1.5 rounded-md text-sm font-medium transition-colors",
                                        tab === t.status
                                            ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                            : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                                    )}
                                >
                                    {t.label}
                                    {counts[t.status] !== null && (counts[t.status] ?? 0) > 0 && (
                                        <span className={cn(
                                            "inline-flex min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tabular-nums leading-5",
                                            t.status === "pending" ? "bg-[hsl(var(--brand))] text-white" : "bg-[hsl(var(--border))] text-[hsl(var(--foreground))]",
                                        )}>
                                            {counts[t.status]}
                                        </span>
                                    )}
                                </button>
                            ))}
                        </div>
                    </DialogHeader>
                    <DialogBody className="pb-5">
                        {tab === "approved" && approvedLoading ? (
                            <p className="py-8 text-center text-sm text-[hsl(var(--muted-foreground))]">Loading…</p>
                        ) : shown.length === 0 ? (
                            <p className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                                {tab === "pending"
                                    ? "Nothing waiting. New staff entries appear here and on their day as they are submitted."
                                    : tab === "rejected"
                                        ? "No entries are with staff to fix."
                                        : "No approved staff entries yet."}
                            </p>
                        ) : tab === "approved" ? (
                            <ul className="divide-y divide-[hsl(var(--border))] rounded-xl border border-[hsl(var(--border))]">
                                {shown.map((e) => (
                                    <li key={`${e.shift_id}-approved`}>
                                        <button
                                            type="button"
                                            onClick={() => setOpen({ shiftId: e.shift_id, itemId: e.checklist_item_id })}
                                            className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-[hsl(var(--muted))]/60 focus-visible:bg-[hsl(var(--muted))] focus-visible:outline-none"
                                        >
                                            <div className="min-w-0 flex-1">
                                                <p className="truncate text-sm font-medium">
                                                    {tradingDay(e.trading_date)} · {e.entered_by_name || "Staff"}
                                                </p>
                                                <p className="truncate text-xs text-[hsl(var(--muted-foreground))]">
                                                    {e.clerks.map((c) => c.operator_label).join(", ")}
                                                    {e.photo_count > 0 && <> · <ImageIcon size={11} className="inline" aria-hidden="true" /> {e.photo_count}</>}
                                                    {e.mismatch && <> · <AlertTriangle size={11} className="inline text-[hsl(var(--danger-fg))]" aria-hidden="true" /> mismatch</>}
                                                </p>
                                            </div>
                                            <span className="shrink-0 text-sm font-semibold tabular-nums">{formatCurrency(e.total)}</span>
                                            <ChevronRight size={16} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <ul className="space-y-4">
                                {shown.map((e) => (
                                    <li key={`${e.shift_id}-${e.approval_status}`}>
                                        <p className="mb-1.5 text-[11px] font-black uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]">
                                            {tradingDay(e.trading_date)}
                                            {e.updated_at && e.edit_count > 0 ? <span className="font-medium normal-case tracking-normal"> · edited {formatWhen(e.updated_at)}</span> : null}
                                        </p>
                                        <WaitingEntry entry={e} />
                                    </li>
                                ))}
                            </ul>
                        )}
                    </DialogBody>
                </DialogContent>
            </Dialog>

            {/* One entry in full: from a notification link, or an approved row above. */}
            <Dialog open={!!open} onOpenChange={(v) => { if (!v) close(); }}>
                <DialogContent variant="sheet" className="sm:max-w-2xl">
                    <DialogHeader className="text-left">
                        <DialogTitle>{canDecide ? "Review sales entry" : "Sales entry"}</DialogTitle>
                        <DialogDescription>
                            {canDecide
                                ? "Check the figures and receipts. Approved sales count in your totals; sent-back ones go to the employee with your reason."
                                : "The figures and receipts as entered. Only the owner or someone with Sales full access can approve or send it back."}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogBody className="pb-5">
                        {open && (
                            <SalesEntrySummary
                                shiftId={open.shiftId}
                                itemId={open.itemId}
                                showLoadError
                                onDecided={() => close()}
                            />
                        )}
                    </DialogBody>
                </DialogContent>
            </Dialog>
        </>
    );
}
