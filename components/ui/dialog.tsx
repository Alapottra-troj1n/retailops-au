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
>(({ className, children, variant = "sheet", ...props }, ref) => {
    const isSheet = variant === "sheet";

    return (
        <DialogPortal>
            <DialogOverlay />
            <DialogPrimitive.Content
                ref={ref}
                className={cn(
                    "fixed z-100 border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-2xl focus:outline-none flex flex-col overflow-hidden p-0",
                    isSheet
                        ? [
                            // Phone: docked to the bottom edge, full width, rounded on top only.
                            "bottom-0 left-0 right-0 top-auto max-h-[92dvh] w-full",
                            "rounded-t-2xl rounded-b-none",
                            // Tablet, laptop, and desktop (big screens):
                            "sm:bottom-auto sm:left-1/2 sm:right-auto sm:top-1/2 sm:w-[calc(100vw-2rem)] sm:max-w-lg",
                            "sm:-translate-x-1/2 sm:-translate-y-1/2",
                            "sm:rounded-2xl",
                            "sm:max-h-[calc(100dvh-3.5rem)]",
                            "animate-sheet-in",
                        ]
                        : [
                            "left-1/2 top-1/2 w-[calc(100vw-2rem)] sm:w-full max-w-lg -translate-x-1/2 -translate-y-1/2",
                            "max-h-[calc(100dvh-2rem)] sm:max-h-[calc(100dvh-3.5rem)]",
                            "rounded-2xl animate-scale-in",
                        ],
                    // Automatically supply horizontal px padding and scroll bounds to any middle content
                    "[&>*:not([data-slot=header]):not([data-slot=footer]):not([data-no-px])]:px-5 sm:[&>*:not([data-slot=header]):not([data-slot=footer]):not([data-no-px])]:px-6",
                    "[&>*:not([data-slot=header]):not([data-slot=footer]):not([data-no-px])]:flex-1",
                    "[&>*:not([data-slot=header]):not([data-slot=footer]):not([data-no-px])]:min-h-0",
                    "[&>*:not([data-slot=header]):not([data-slot=footer]):not([data-no-px])]:overflow-y-auto",
                    "[&>*:not([data-slot=header]):not([data-slot=footer]):not([data-no-px])]:overscroll-contain",
                    "[&>*:not([data-slot=header]):not([data-slot=footer]):not([data-no-px])]:no-scrollbar",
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
                        className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-[hsl(var(--muted-foreground))]/25 sm:hidden"
                    />
                )}

                {children}

                <DialogPrimitive.Close
                    className={cn(
                        "absolute rounded-lg text-[hsl(var(--muted-foreground))] opacity-70 transition-all hover:opacity-100 hover:bg-[hsl(var(--muted))] focus:outline-none z-40",
                        isSheet
                            ? "right-3.5 top-3.5 flex h-8 w-8 items-center justify-center sm:right-4 sm:top-4"
                            : "right-4 top-4 flex h-8 w-8 items-center justify-center"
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
 * Scrollable middle section of a dialog, pairing with DialogHeader above
 * and DialogFooter below. The middle area scrolls smoothly while hiding the scrollbar.
 */
const DialogBody = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div
        data-slot="body"
        className={cn(
            "flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6 sm:py-5 no-scrollbar",
            className
        )}
        {...props}
    />
);
DialogBody.displayName = "DialogBody";

// Sticky header flush at the top of the modal on big screens with space reserved for close button
const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div
        data-slot="header"
        className={cn(
            "sticky top-0 z-30 flex shrink-0 flex-col space-y-1.5 bg-[hsl(var(--card))] px-5 pt-5 pb-4 text-left border-b border-[hsl(var(--border))]/40 pr-12 sm:px-6 sm:pt-6 sm:pb-4 sm:pr-12",
            className
        )}
        {...props}
    />
);
DialogHeader.displayName = "DialogHeader";

// Sticky footer flush at the bottom of the modal on big screens
const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div
        data-slot="footer"
        className={cn(
            "sticky bottom-0 z-30 mt-auto flex shrink-0 flex-col-reverse gap-2.5 bg-[hsl(var(--card))] px-5 py-4 border-t border-[hsl(var(--border))]/40 sm:flex-row sm:justify-end sm:gap-3 sm:px-6",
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
