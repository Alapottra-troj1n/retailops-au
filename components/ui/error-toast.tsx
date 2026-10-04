"use client";

import { useState } from "react";
import { Info } from "lucide-react";
import { toast } from "sonner";

/**
 * An error toast with an "i" button in its top-right corner. Tapping it opens
 * the full explanation (the Error's `details`, one line each) under the short
 * message, and keeps the toast open until it is closed.
 */
function ErrorWithDetails({ id, message, details, defaultOpen = false }: {
    id: string | number;
    message: string;
    details: string[];
    defaultOpen?: boolean;
}) {
    const [open, setOpen] = useState(defaultOpen);

    const toggle = () => {
        if (!open) {
            // Reading the details takes longer than the toast's normal life.
            toast.error(<ErrorWithDetails id={id} message={message} details={details} defaultOpen />, { id, duration: Infinity });
        }
        setOpen(!open);
    };

    return (
        <div className="w-full">
            <div className="flex items-start gap-2">
                <span className="flex-1">{message}</span>
                <button
                    type="button"
                    onClick={toggle}
                    aria-label={open ? "Hide details" : "Show details"}
                    aria-expanded={open}
                    className="-mr-1 -mt-0.5 shrink-0 rounded-full p-1 opacity-80 hover:opacity-100 hover:bg-black/5"
                >
                    <Info size={18} aria-hidden="true" />
                </button>
            </div>
            {open && (
                <ul className="mt-2 space-y-1.5 border-t border-current/20 pt-2 text-xs font-normal leading-snug">
                    {details.map((line, i) => (
                        <li key={i} className="flex gap-1.5">
                            <span aria-hidden="true">•</span>
                            <span>{line}</span>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

/** toast.error, plus the "i" details button when the error carries `details`. */
export function showErrorToast(err: unknown) {
    const message = (err as any)?.message || "Something went wrong";
    const details: string[] | undefined = (err as any)?.details;
    if (!details?.length) {
        toast.error(message);
        return;
    }
    const id = `error-${Date.now()}`;
    toast.error(<ErrorWithDetails id={id} message={message} details={details} />, { id, duration: 10000 });
}
