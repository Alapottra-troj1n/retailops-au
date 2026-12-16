"use client";

import * as React from "react";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";

/* ============================================
   Ask before acting, in one line at the call site.

     const [confirm, confirmDialog] = useConfirm();
     ...
     onClick={async () => {
         if (!(await confirm({ title: "Delete this task?", confirmLabel: "Delete" }))) return;
         deleteTask.mutate(id);
     }}
     ...
     {confirmDialog}   // once, anywhere in the component's output

   It renders the app's ConfirmationModal (never the browser's own confirm
   box), so every delete, remove, discard and irreversible save asks the
   same way. Cancel, Esc and a tap outside all answer "no".
   ============================================ */

export type ConfirmOptions = {
    title: string;
    description?: React.ReactNode;
    confirmLabel?: string;
    cancelLabel?: string;
    /** danger for deletes and removes; warning for discards and un-publishing; success/info for approve, pay, send. */
    variant?: "danger" | "warning" | "info" | "success";
};

export function useConfirm(): [(options: ConfirmOptions) => Promise<boolean>, React.ReactElement] {
    const [request, setRequest] = React.useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);
    // The last question stays on screen while the dialog animates out.
    const [shown, setShown] = React.useState<ConfirmOptions | null>(null);

    const confirm = React.useCallback(
        (options: ConfirmOptions) =>
            new Promise<boolean>((resolve) => {
                setShown(options);
                setRequest((prev) => {
                    prev?.resolve(false); // a second ask replaces an unanswered one
                    return { ...options, resolve };
                });
            }),
        [],
    );

    const answer = (ok: boolean) => {
        request?.resolve(ok);
        setRequest(null);
    };

    const dialog = (
        <ConfirmationModal
            isOpen={request !== null}
            onClose={() => answer(false)}
            onConfirm={() => answer(true)}
            title={shown?.title}
            description={shown?.description ?? "This cannot be undone."}
            confirmLabel={shown?.confirmLabel ?? "Confirm"}
            cancelLabel={shown?.cancelLabel ?? "Cancel"}
            variant={shown?.variant ?? "danger"}
        />
    );

    return [confirm, dialog];
}
