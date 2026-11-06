"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, ChevronRight, ClipboardCheck, ImageIcon } from "lucide-react";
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

/* ============================================
   Sales Entries waiting for the owner (migration 054), at the top of the
   owner's Sales page. Each row says who entered it (name, employee ID),
   when, the clerks' takings and any safe-drop mismatch; opening it shows the
   full entry with its photos and Approve / Reject.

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
    clerks: Array<{ operator_label: string; cash_sales: number; eftpos_sales: number; mismatch: boolean }>;
    cash_total: number;
    card_total: number;
    total: number;
    mismatch: boolean;
    photo_count: number;
    approval_status: SalesApprovalStatus;
    rejection_reason: string | null;
}

interface ApprovalsResponse {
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
    const reviewShift = params.get("review");

    const [tab, setTab] = React.useState<SalesApprovalStatus>("pending");
    const [open, setOpen] = React.useState<{ shiftId: string; itemId: string } | null>(null);

    const { data, isLoading } = useQuery({
        queryKey: ["sales-approvals", tab],
        queryFn: () => apiGet<ApprovalsResponse>(`/sales/approvals?status=${tab}`),
        staleTime: 15_000,
    });
    const { data: pending } = useQuery({
        queryKey: ["sales-approvals", "pending"],
        queryFn: () => apiGet<ApprovalsResponse>("/sales/approvals?status=pending"),
        staleTime: 15_000,
    });

    // From a notification: open that shift's entry, whatever its status.
    // The API puts the entry still waiting first, so an older entry for the
    // same shift (sent back, then its task rebuilt) is never the one opened.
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

    if (data?.setup_required) {
        return (
            <p className="mb-6 shrink-0 rounded-lg bg-[hsl(var(--warning-light))] px-4 py-3 text-sm text-[hsl(var(--warning-fg))]">
                Sales approval is not switched on yet: run migration 054. Until then, staff sales entries count straight away.
            </p>
        );
    }

    const entries = data?.entries ?? [];
    const waiting = pending?.entries?.length ?? 0;

    // shrink-0: the page body is a full-height flex column, and an
    // overflow-hidden child of one may be squeezed to nothing when the page is
    // taller than the window — which is why this list vanished on a laptop
    // and only showed on a big screen.
    return (
        <section className="mb-6 shrink-0 overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]" aria-labelledby="sales-approvals-title">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[hsl(var(--border))] px-4 py-3">
                <div className="flex items-center gap-2">
                    <ClipboardCheck size={18} className="text-[hsl(var(--brand))]" aria-hidden="true" />
                    <h2 id="sales-approvals-title" className="text-sm font-semibold">Staff sales entries</h2>
                    {waiting > 0 && (
                        <span className="rounded-full bg-[hsl(var(--brand))] px-2 py-0.5 text-[11px] font-bold tabular-nums text-white">
                            {waiting} to approve
                        </span>
                    )}
                </div>
                <div role="tablist" className="flex items-center rounded-lg bg-[hsl(var(--muted))] p-0.5">
                    {TABS.map((t) => (
                        <button
                            key={t.status}
                            role="tab"
                            aria-selected={tab === t.status}
                            onClick={() => setTab(t.status)}
                            className={cn(
                                "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                                tab === t.status
                                    ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm"
                                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                            )}
                        >
                            {t.label}
                            {t.status === "pending" && waiting > 0 && (
                                <span className="ml-1.5 inline-flex min-w-[1.125rem] items-center justify-center rounded-full bg-[hsl(var(--brand))] px-1 text-[10px] font-bold tabular-nums leading-[1.125rem] text-white">
                                    {waiting > 9 ? "9+" : waiting}
                                </span>
                            )}
                        </button>
                    ))}
                </div>
            </div>

            {isLoading ? (
                <p className="px-4 py-6 text-sm text-[hsl(var(--muted-foreground))]">Loading…</p>
            ) : entries.length === 0 ? (
                <p className="px-4 py-6 text-sm text-[hsl(var(--muted-foreground))]">
                    {tab === "pending"
                        ? "Nothing waiting. Sales entered by staff appear here for you to approve, and count in the totals once approved."
                        : tab === "rejected"
                            ? "No entries are waiting for staff to fix."
                            : "No approved staff entries yet."}
                </p>
            ) : (
                <ul className="divide-y divide-[hsl(var(--border))]">
                    {entries.map((e) => (
                        <li key={e.checklist_item_id}>
                            <button
                                type="button"
                                onClick={() => setOpen({ shiftId: e.shift_id, itemId: e.checklist_item_id })}
                                className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-[hsl(var(--muted))]/60 focus-visible:bg-[hsl(var(--muted))] focus-visible:outline-none"
                            >
                                <div className="min-w-0 flex-1 space-y-0.5">
                                    <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium">
                                        <span>{e.entered_by_name || "Unknown"}</span>
                                        {e.entered_by_employee_id && (
                                            <span className="text-xs font-normal text-[hsl(var(--muted-foreground))]">Employee ID {e.entered_by_employee_id}</span>
                                        )}
                                        {e.mismatch && (
                                            <span className="inline-flex items-center gap-1 rounded-full bg-[hsl(var(--danger-light))] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--danger-fg))]">
                                                <AlertTriangle size={11} aria-hidden="true" />
                                                Mismatch {e.clerks.filter((c) => c.mismatch).map((c) => c.operator_label).join(", ")}
                                            </span>
                                        )}
                                    </p>
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        {tradingDay(e.trading_date)} · {e.clerks.map((c) => c.operator_label).join(", ")}
                                        {" · "}Submitted {formatWhen(e.submitted_at)}
                                        {e.edit_count > 0 && <> · edited {formatWhen(e.updated_at)}</>}
                                        {e.photo_count > 0 && <> · <ImageIcon size={11} className="inline" aria-hidden="true" /> {e.photo_count}</>}
                                    </p>
                                    {e.approval_status === "rejected" && e.rejection_reason && (
                                        <p className="text-xs text-[hsl(var(--danger-fg))]">“{e.rejection_reason}”</p>
                                    )}
                                </div>
                                <div className="shrink-0 text-right">
                                    <p className="text-sm font-semibold tabular-nums">{formatCurrency(e.total)}</p>
                                    <p className="text-[11px] tabular-nums text-[hsl(var(--muted-foreground))]">
                                        Cash {formatCurrency(e.cash_total)} · Card {formatCurrency(e.card_total)}
                                    </p>
                                </div>
                                <ChevronRight size={16} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}

            <Dialog open={!!open} onOpenChange={(v) => { if (!v) close(); }}>
                <DialogContent variant="sheet" className="sm:max-w-2xl">
                    <DialogHeader className="text-left">
                        <DialogTitle>Review sales entry</DialogTitle>
                        <DialogDescription>
                            Check the figures and receipts. Approved sales count in your totals; rejected ones go back to the employee with your reason.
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
        </section>
    );
}

