"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogPortal = DialogPrimitive.Portal;
const DialogClose = DialogPrimitive.Close;

/**
 * Lets DialogHeader / DialogBody / DialogFooter know which DialogContent
 * variant they sit in. The sheet panel is `p-0` (its sections scroll
 * independently), so the sections carry the padding themselves; the
 * centred panel is `p-6`, so they must not.
 */
const DialogVariantContext = React.createContext<"center" | "sheet">("center");
const useIsSheet = () => React.useContext(DialogVariantContext) === "sheet";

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

/**
 * A tap on a toast is not a tap "outside" the dialog.
 *
 * Toasts render in their own layer, so Radix counted any press on one as an
 * outside click and closed the dialog. The "Enable Real-time Alerts" prompt
 * stays up until answered and, on a phone, sits over a sheet's footer: tapping
 * its "Later" closed the half-filled form underneath and lost what was typed.
 */
function isInsideToaster(target: EventTarget | null): boolean {
    return target instanceof Element && !!target.closest("[data-sonner-toaster]");
}

const DialogContent = React.forwardRef<
    React.ComponentRef<typeof DialogPrimitive.Content>,
    DialogContentProps
>(({ className, children, variant = "center", onPointerDownOutside, onInteractOutside, ...props }, ref) => {
    const isSheet = variant === "sheet";

    return (
        <DialogPortal>
            <DialogOverlay />
            <DialogPrimitive.Content
                ref={ref}
                className={cn(
                    "fixed z-100 border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-2xl focus:outline-none flex flex-col overflow-hidden",
                    isSheet
                        ? [
                            // Phone: docked to the bottom edge, full width, rounded on top only.
                            "bottom-0 left-0 right-0 top-auto max-h-[92dvh] w-full p-0",
                            "rounded-t-2xl rounded-b-none",
                            // Tablet, laptop, and desktop (big screens):
                            "sm:bottom-auto sm:left-1/2 sm:right-auto sm:top-1/2 sm:w-[calc(100vw-2rem)] sm:max-w-lg",
                            "sm:-translate-x-1/2 sm:-translate-y-1/2",
                            "sm:rounded-2xl sm:p-0",
                            "sm:max-h-[calc(100dvh-3.5rem)]",
                            "animate-sheet-in",
                        ]
                        : [
                            "left-1/2 top-1/2 w-[calc(100vw-2rem)] sm:w-full max-w-lg -translate-x-1/2 -translate-y-1/2 p-6",
                            "max-h-[calc(100dvh-2rem)] sm:max-h-[calc(100dvh-3.5rem)]",
                            "rounded-2xl animate-scale-in",
                        ],
                    className
                )}
                onPointerDownOutside={(e) => {
                    if (isInsideToaster(e.target)) e.preventDefault();
                    onPointerDownOutside?.(e);
                }}
                onInteractOutside={(e) => {
                    if (isInsideToaster(e.target)) e.preventDefault();
                    onInteractOutside?.(e);
                }}
                {...props}
            >
                <DialogVariantContext.Provider value={variant}>
                {/* Grab handle on phone sheet */}
                {isSheet && (
                    <div
                        aria-hidden
                        className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-[hsl(var(--muted-foreground))]/25 sm:hidden"
                    />
                )}

                {children}

                {/* Prominent top-right close button */}
                <DialogPrimitive.Close
                    className={cn(
                        "absolute right-4 top-4 z-50 rounded-lg p-1.5 text-slate-500 opacity-70 transition-all hover:opacity-100 hover:bg-slate-100 hover:text-slate-900 focus:outline-none flex items-center justify-center cursor-pointer",
                        isSheet && "right-3.5 top-3.5 sm:right-4 sm:top-4"
                    )}
                >
                    <X className="h-5 w-5" />
                    <span className="sr-only">Close</span>
                </DialogPrimitive.Close>
                </DialogVariantContext.Provider>
            </DialogPrimitive.Content>
        </DialogPortal>
    );
});
DialogContent.displayName = DialogPrimitive.Content.displayName;

/**
 * Scrollable middle section of a dialog, pairing with DialogHeader above
 * and DialogFooter below. The middle area scrolls smoothly while hiding the scrollbar.
 */
const DialogBody = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => {
    const isSheet = useIsSheet();
    return (
        <div
            data-slot="body"
            className={cn(
                "flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 py-4 no-scrollbar",
                isSheet && "px-4 sm:px-6",
                className
            )}
            {...props}
        />
    );
};
DialogBody.displayName = "DialogBody";

const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => {
    const isSheet = useIsSheet();
    return (
        <div
            data-slot="header"
            className={cn(
                "flex flex-col space-y-1.5 text-left pr-8",
                // Sheet panel is p-0: pad here, and keep the title clear of the
                // close button that overlaps the top-right corner (pr-12 = its footprint).
                isSheet && "shrink-0 px-4 sm:px-6 pr-12 pt-5 sm:pt-6 pb-3",
                className
            )}
            {...props}
        />
    );
};
DialogHeader.displayName = "DialogHeader";

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => {
    const isSheet = useIsSheet();
    return (
        <div
            data-slot="footer"
            className={cn(
                "flex flex-col-reverse sm:flex-row sm:justify-end sm:gap-2",
                isSheet && "shrink-0 gap-2.5 px-4 sm:px-6 py-3.5 sm:py-4 border-t border-[hsl(var(--border))]/40",
                className
            )}
            {...props}
        />
    );
};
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
 * Header classes a sheet dialog wants. DialogHeader now pads itself and keeps
 * clear of the close button whenever it sits inside a sheet, so this only
 * pins the left alignment (a centred title reads as a banner once the panel
 * is full-bleed). Kept for the existing call sites.
 */
const sheetHeaderClass = "text-left";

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
