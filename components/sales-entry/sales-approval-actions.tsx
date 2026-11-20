"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { apiPost } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { SALES_REJECTION_REASON_MAX, type SalesApprovalStatus } from "@/lib/sales-approval";
import { formatWhen, salesTaskQueryKey } from "./sales-entry-summary";
import { useAuth } from "@/hooks/use-auth";
import { hasAccess } from "@/lib/permissions/modules";

/**
 * Whether the signed-in person decides staff sales: approve, reject, and fix
 * or delete a sent-back entry. The owner, and anyone the owner gave Sales
 * "Full access" (2026-11-20). "Add & edit" and "View only" see the entries
 * without the buttons. The server checks the same rule (canDecideSales).
 */
export function useCanDecideSales(): boolean {
    const { user } = useAuth();
    if (!user) return false;
    if (user.role === "owner" || user.base_role === "owner") return true;
    // A direct grant on the matrix (a custom role, or an add-on role on top of
    // manager/supervisor/employee). Same rule as canDecideSales on the server.
    return hasAccess(user.permissions ?? undefined, "sales", "delete");
}

/* ============================================
   The owner's Approve / Reject for one Sales Entry (migration 054).
   Used under the summary card (Attendance drawer, roster) and in the
   Sales page's approvals review.
   ============================================ */

export function SalesApprovalBadge({ status, className }: { status: SalesApprovalStatus; className?: string }) {
    const tone = {
        pending: "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]",
        approved: "bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]",
        rejected: "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",
    }[status];
    const label = { pending: "Waiting for approval", approved: "Approved", rejected: "Rejected" }[status];
    return (
        <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider", tone, className)}>
            {label}
        </span>
    );
}

/** One line under the card: who decided and when, and the reason for a rejection. */
export function SalesApprovalNote({
    approval,
}: {
    approval: { status: SalesApprovalStatus; decided_at: string | null; decided_by_name: string | null; rejection_reason: string | null };
}) {
    if (approval.status === "pending") return null;
    const when = formatWhen(approval.decided_at);
    return (
        <p className={cn(
            "text-[11px]",
            approval.status === "rejected" ? "text-[hsl(var(--danger-fg))]" : "text-[hsl(var(--muted-foreground))]",
        )}>
            {approval.status === "approved" ? "Approved" : "Rejected"}
            {approval.decided_by_name && ` by ${approval.decided_by_name}`}
            {when && ` · ${when}`}
            {approval.status === "rejected" && approval.rejection_reason && <> — “{approval.rejection_reason}”</>}
        </p>
    );
}

export function SalesApprovalActions({
    shiftId,
    itemId,
    onDone,
    className,
    waiting = 1,
}: {
    shiftId: string;
    itemId: string;
    /** Clerks waiting: the decision covers these, never a clerk already decided. */
    waiting?: number;
    onDone?: (status: "approved" | "rejected") => void;
    className?: string;
}) {
    const canDecide = useCanDecideSales();
    const queryClient = useQueryClient();
    const [rejecting, setRejecting] = React.useState(false);
    const [reason, setReason] = React.useState("");

    const decide = useMutation({
        mutationFn: (body: { decision: "approve" } | { decision: "reject"; reason: string }) =>
            apiPost<{ status: "approved" | "rejected" }>(`/shift/${shiftId}/checklist/${itemId}/sales/decision`, body),
        onSuccess: (data, body) => {
            toast.success(body.decision === "approve" ? "Sales approved." : "Sales rejected. The employee has been told why.");
            queryClient.invalidateQueries({ queryKey: salesTaskQueryKey(shiftId, itemId) });
            queryClient.invalidateQueries({ queryKey: ["sales-approvals"] });
            queryClient.invalidateQueries({ queryKey: ["sales-shifts"] });
            queryClient.invalidateQueries({ queryKey: ["sales-summary"] });
            queryClient.invalidateQueries({ queryKey: ["sales"] });
            setRejecting(false);
            setReason("");
            onDone?.(data?.status ?? (body.decision === "approve" ? "approved" : "rejected"));
        },
        onError: (err: Error) => toast.error(err?.message || "Could not save the decision."),
    });

    // A Sales viewer sees the entry, not the buttons.
    if (!canDecide) return null;

    if (rejecting) {
        return (
            <div className={cn("space-y-2", className)}>
                <Label htmlFor={`reject-${itemId}`} className="text-xs">Why is it rejected? The employee will see this.</Label>
                <textarea
                    id={`reject-${itemId}`}
                    autoFocus
                    rows={2}
                    maxLength={SALES_REJECTION_REASON_MAX}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. Clerk 2 safe drop doesn't match the slip — recount and resubmit"
                    className="w-full rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--brand))]/20"
                />
                <div className="flex flex-wrap justify-end gap-2">
                    <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={() => setRejecting(false)} disabled={decide.isPending}>
                        Cancel
                    </Button>
                    <Button
                        variant="danger"
                        size="sm"
                        className="h-11 sm:h-9"
                        loading={decide.isPending}
                        disabled={!reason.trim()}
                        onClick={() => decide.mutate({ decision: "reject", reason: reason.trim() })}
                    >
                        {waiting > 1 ? `Send back ${waiting} clerks` : "Send back"}
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <div className={cn("flex flex-wrap justify-end gap-2", className)}>
            <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={() => setRejecting(true)} disabled={decide.isPending}>
                <X size={14} aria-hidden="true" /> Reject
            </Button>
            <Button size="sm" className="h-11 sm:h-9" loading={decide.isPending} onClick={() => decide.mutate({ decision: "approve" })}>
                <Check size={14} aria-hidden="true" /> {waiting > 1 ? `Approve ${waiting} clerks` : "Approve"}
            </Button>
        </div>
    );
}
