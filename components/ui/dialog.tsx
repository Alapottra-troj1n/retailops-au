"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogPortal = DialogPrimitive.Portal;
const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
    React.ComponentRef<typeof DialogPrimitive.Overlay>,
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
    <DialogPrimitive.Overlay
        ref={ref}
        className={cn(
            "fixed inset-0 z-100 bg-black/40 backdrop-blur-sm",
            "data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out",
            className
        )}
        {...props}
    />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

interface DialogContentProps
    extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
    /**
     * "center" (the default) keeps the historical centred panel at every width.
     *
     * "sheet" makes the dialog a full-width bottom sheet below 640px and the
     * usual centred panel above it. Reach for it whenever the dialog holds a
     * form or a long read: a centred panel on a phone wastes the edges, and
     * once the on-screen keyboard opens it gets squeezed into a letterbox,
     * whereas a sheet is anchored to the bottom and simply scrolls. Opt-in
     * rather than the default so dialogs elsewhere in the app are untouched.
     */
    variant?: "center" | "sheet";
}

const DialogContent = React.forwardRef<
    React.ComponentRef<typeof DialogPrimitive.Content>,
    DialogContentProps
>(({ className, children, variant = "center", ...props }, ref) => {
    const isSheet = variant === "sheet";

    return (
        <DialogPortal>
            <DialogOverlay />
            <DialogPrimitive.Content
                ref={ref}
                className={cn(
                    "fixed z-100 border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-xl focus:outline-none",
                    isSheet
                        ? [
                            // Phone: docked to the bottom edge, full width, rounded on top only.
                            // dvh, not vh — on mobile Safari vh counts the area behind the URL
                            // bar, so a 92vh sheet hides its own footer buttons under it.
                            //
                            // Every edge is set with a single-property utility (left/right/top/
                            // bottom, never inset-x) and re-set at sm. Mixing inset-x-* with
                            // left-* leaves two utilities writing the same property in one
                            // breakpoint, and which one lands depends on Tailwind's emit order
                            // rather than on anything written here.
                            "bottom-0 left-0 right-0 top-auto max-h-[92dvh] w-full",
                            "rounded-t-2xl rounded-b-none",
                            "flex flex-col p-4 pb-[max(1rem,env(safe-area-inset-bottom))]",
                            // Tablet and up: back to the centred panel.
                            "sm:bottom-auto sm:left-1/2 sm:right-auto sm:top-1/2 sm:w-full sm:max-w-lg",
                            "sm:-translate-x-1/2 sm:-translate-y-1/2",
                            "sm:rounded-t-2xl sm:rounded-b-2xl sm:p-6 sm:pb-6",
                            "animate-sheet-in",
                        ]
                        : [
                            "left-1/2 top-1/2 w-[92%] sm:w-full max-w-lg -translate-x-1/2 -translate-y-1/2",
                            "rounded-2xl p-6 animate-scale-in",
                        ],
                    className
                )}
                {...props}
            >
                {/* Grab handle — the affordance that reads "drag/scroll me" on a
                    phone. Purely visual; the sheet is dismissed by the close
                    button, the overlay or Esc. */}
                {isSheet && (
                    <div
                        aria-hidden
                        className="mx-auto mb-2 h-1 w-10 shrink-0 rounded-full bg-[hsl(var(--muted-foreground))]/25 sm:hidden"
                    />
                )}

                {children}

                <DialogPrimitive.Close
                    className={cn(
                        "absolute rounded-lg text-[hsl(var(--muted-foreground))] opacity-70 transition-all hover:opacity-100 hover:bg-[hsl(var(--muted))] focus:outline-none",
                        // A 40px tap target on the sheet: the 24px one the centred
                        // dialog uses is under the 44px minimum and sits right by
                        // the screen edge, where it is easy to miss with a thumb.
                        isSheet
                            ? "right-2 top-3 flex h-10 w-10 items-center justify-center sm:right-4 sm:top-4 sm:h-8 sm:w-8"
                            : "right-4 top-4 p-1"
                    )}
                >
                    <X className="h-4 w-4" />
                    <span className="sr-only">Close</span>
                </DialogPrimitive.Close>
            </DialogPrimitive.Content>
        </DialogPortal>
    );
});
DialogContent.displayName = DialogPrimitive.Content.displayName;

/**
 * Scrollable middle section of a sheet dialog, pairing with DialogHeader above
 * and DialogFooter below. The sheet is a flex column with a bounded height, so
 * the body — not the whole panel — is what scrolls; that is what keeps the
 * submit buttons pinned in view on a phone instead of stranded below the fold.
 */
const DialogBody = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div
        className={cn(
            "-mx-4 flex-1 overflow-y-auto overscroll-contain px-4 sm:mx-0 sm:px-0",
            className
        )}
        {...props}
    />
);
DialogBody.displayName = "DialogBody";

// shrink-0 on the header and footer so that inside a sheet — a bounded flex
// column — the DialogBody between them absorbs the overflow and these two keep
// their full height instead of being compressed away.
const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div
        className={cn("flex shrink-0 flex-col space-y-2 text-center sm:text-left", className)}
        {...props}
    />
);
DialogHeader.displayName = "DialogHeader";

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div
        className={cn(
            "mt-6 flex shrink-0 flex-col-reverse gap-2 sm:flex-row sm:justify-end",
            className
        )}
        {...props}
    />
);
DialogFooter.displayName = "DialogFooter";

const DialogTitle = React.forwardRef<
    React.ComponentRef<typeof DialogPrimitive.Title>,
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
    <DialogPrimitive.Title ref={ref} className={cn("text-lg font-semibold", className)} {...props} />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
    React.ComponentRef<typeof DialogPrimitive.Description>,
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
    <DialogPrimitive.Description
        ref={ref}
        className={cn("text-sm text-[hsl(var(--muted-foreground))]", className)}
        {...props}
    />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

/**
 * Header classes a sheet dialog wants: left-aligned (a centred title reads as a
 * banner once the panel is full-bleed) with room kept clear for the close
 * button that sits over the top-right corner.
 */
const sheetHeaderClass = "text-left pr-10 sm:pr-0";

export {
    Dialog,
    DialogPortal,
    DialogOverlay,
    DialogClose,
    DialogTrigger,
    DialogContent,
    DialogBody,
    DialogHeader,
    DialogFooter,
    DialogTitle,
    DialogDescription,
    sheetHeaderClass,
};
