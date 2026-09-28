import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
    "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors",
    {
        variants: {
            variant: {
                default:
                    "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]",
                // Text uses the -fg tokens, not the raw accent: the accent is an
                // icon/border colour and drops to ~2:1 as label text on its own
                // -light background. See the note in app/globals.css.
                success:
                    "bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]",
                warning:
                    "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]",
                danger:
                    "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",
                // A shade darker than --muted-foreground, which lands at 4.3:1 on
                // the muted chip — a near miss on 4.5:1, and this variant carries
                // the neutral timesheet flags and the "+n more" overflow.
                secondary:
                    "bg-[hsl(var(--muted))] text-[hsl(215_20%_40%)]",
                outline:
                    "border border-[hsl(var(--border))] text-[hsl(var(--foreground))]",
                ghost:
                    "bg-transparent border-none px-0",
            },
        },
        defaultVariants: {
            variant: "default",
        },
    }
);

export interface BadgeProps
    extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> { }

function Badge({ className, variant, ...props }: BadgeProps) {
    return (
        <div className={cn(badgeVariants({ variant }), className)} {...props} />
    );
}

/**
 * Helper: Map common status strings to badge variants
 */
function StatusBadge({ status, label, className, ghost }: { status: string; label?: string; className?: string; ghost?: boolean }) {
    const statusMap: Record<string, { variant: BadgeProps["variant"]; label: string }> = {
        active: { variant: "success", label: "Active" },
        inactive: { variant: "secondary", label: "Inactive" },
        invited: { variant: "default", label: "Invited" },
        // Added by hand with no login. Stored as 'invited' too — see
        // app/api/employees/route.ts:532-539, where 'inactive' is rejected
        // because it is the terminated state — but nobody sent this person
        // anything, so "Invited" was the one word that could not be true.
        // Grey rather than the brand tint on purpose: the tint reads as
        // "waiting on someone", and being roster-only is a settled state.
        no_account: { variant: "secondary", label: "No account" },
        approved: { variant: "success", label: "Approved" },
        pending: { variant: "warning", label: "Pending" },
        rejected: { variant: "danger", label: "Rejected" },
        draft: { variant: "secondary", label: "Draft" },
        paid: { variant: "success", label: "Paid" },
        failed: { variant: "danger", label: "Failed" },
        synced: { variant: "success", label: "Synced" },
        published: { variant: "success", label: "Published" },
        cancelled: { variant: "secondary", label: "Cancelled" },
        confirmed: { variant: "success", label: "Confirmed" },
        completed: { variant: "secondary", label: "Completed" },
        ongoing: { variant: "default", label: "In Progress" },
        upcoming: { variant: "success", label: "Upcoming" },
        pooled: { variant: "warning", label: "In Pool" },
        pooled_swap: { variant: "warning", label: "Pool Posted (Swap)" },
        pooled_transfer: { variant: "warning", label: "Pool Posted (Transfer)" },
        swap_pending: { variant: "warning", label: "Swap Requested" },
        transfer_pending: { variant: "warning", label: "Transfer Requested" },
        // Shift swap request states (ShiftSwapRequest.status), as shown on Approvals.
        pending_approval: { variant: "warning", label: "Awaiting approval" },
        pending_acceptance: { variant: "default", label: "Awaiting colleague" },
        expired: { variant: "secondary", label: "Expired" },
        insert: { variant: "success", label: "Created" },
        update: { variant: "warning", label: "Updated" },
        delete: { variant: "danger", label: "Deleted" },
        clock_in: { variant: "success", label: "Clock In" },
        clock_out: { variant: "default", label: "Clock Out" },
        override: { variant: "warning", label: "Override" },
        auto: { variant: "secondary", label: "Auto" },
        manual: { variant: "warning", label: "Manual" },
        // Visitor log — types
        contractor: { variant: "default", label: "Contractor" },
        delivery: { variant: "secondary", label: "Delivery" },
        auditor: { variant: "warning", label: "Auditor" },
        rep: { variant: "secondary", label: "Sales Rep" },
        guest: { variant: "secondary", label: "Guest" },
        other: { variant: "secondary", label: "Other" },
        // Visitor log — signature + lifecycle
        signed: { variant: "success", label: "Signed" },
        unsigned: { variant: "secondary", label: "Not signed" },
        voided: { variant: "danger", label: "Voided" },
        absent: { variant: "danger", label: "Absent" },
    };

    const config = statusMap[status?.toLowerCase()] || { variant: "secondary" as const, label: status };

    // Ghost drops the tinted pill and puts the label straight on the card, where
    // the raw accent is worse still — amber on white is 2.1:1.
    const colorMap: Record<string, string> = {
        success: "text-[hsl(var(--success-fg))]",
        warning: "text-[hsl(var(--warning-fg))]",
        danger: "text-[hsl(var(--danger-fg))]",
        default: "text-[hsl(var(--brand))]",
        secondary: "text-[hsl(var(--muted-foreground))]",
    };

    const isUpcomingStatus = status?.toLowerCase() === "upcoming";

    return (
        <Badge
            variant={ghost ? "ghost" : config.variant}
            className={cn(
                ghost && `${colorMap[config.variant as string] || 'text-[hsl(var(--foreground))]'} font-bold`,
                isUpcomingStatus && "animate-pulse shadow-sm shadow-emerald-500/25",
                className
            )}
        >
            {label || config.label}
        </Badge>
    );
}

export { Badge, badgeVariants, StatusBadge };
