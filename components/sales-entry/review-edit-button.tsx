"use client";

import * as React from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SalesEntryDialog } from "./sales-entry-dialog";

/**
 * Opens a staff Sales Entry in the full form for the owner or Sales Full
 * access (2026-11-26): change any clerk, add another clerk, receipt photos,
 * notes; Save draft or Save & approve. Callers decide who sees it.
 */
export function ReviewEditButton({
    shiftId,
    itemId,
    label = "Edit",
    className,
    size = "sm",
}: {
    shiftId: string;
    itemId: string;
    label?: string;
    className?: string;
    size?: "sm" | "default";
}) {
    const [open, setOpen] = React.useState(false);
    return (
        <>
            <Button variant="outline" size={size} className={cn("h-11 sm:h-9", className)} onClick={() => setOpen(true)}>
                <Pencil size={14} aria-hidden="true" /> {label}
            </Button>
            {open && <SalesEntryDialog open={open} onOpenChange={setOpen} shiftId={shiftId} itemId={itemId} review />}
        </>
    );
}
