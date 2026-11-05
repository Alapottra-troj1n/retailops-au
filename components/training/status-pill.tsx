import { cn } from "@/lib/utils";
import { STATUS_LABEL, type AssignmentStatus } from "@/lib/training-rules";

const TONE: Record<AssignmentStatus, string> = {
    not_started: "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]",
    overdue: "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",
    completed: "bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]",
    refresher_due: "bg-[hsl(var(--info-light))] text-[hsl(var(--info-fg))]",
};

/** Not started / Overdue / Completed, with the sign-off state folded in. */
export function StatusPill({
    status, awaitingSignoff, signedOff, className,
}: {
    status: AssignmentStatus;
    awaitingSignoff?: boolean;
    signedOff?: boolean;
    className?: string;
}) {
    const label = awaitingSignoff ? "Awaiting sign-off" : status === "completed" && signedOff ? "Signed off" : STATUS_LABEL[status];
    const tone = awaitingSignoff ? "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]" : TONE[status];
    return (
        <span className={cn("inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium", tone, className)}>
            {label}
        </span>
    );
}
