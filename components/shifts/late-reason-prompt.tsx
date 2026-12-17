"use client";

import * as React from "react";
import { Clock } from "lucide-react";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

/* ============================================
   "Add a reason" for a check ticked late (migration 069, 2026-12-17).

   The owner's rule: a timed check (e.g. the 12:00 fridge check) ticked more
   than an hour after it was due needs a short reason, so food-safety records
   stay honest. The server enforces it and answers `needs_late_reason`; any
   screen that ticks tasks wraps its request in withLateReason(), which asks
   here and sends the tick again with the reason. One host, mounted once in
   the app's providers, serves every screen.
   ============================================ */

type Ask = { message: string; resolve: (reason: string | null) => void };
let open: ((ask: Ask) => void) | null = null;

/** Ask for a late reason. Resolves null when the person cancels (or no host is mounted). */
export function askLateReason(message: string): Promise<string | null> {
    return new Promise((resolve) => (open ? open({ message, resolve }) : resolve(null)));
}

/** Thrown when the person cancels the reason: callers roll back quietly, without an error toast. */
export class LateReasonCancelled extends Error {
    constructor() {
        super("Not saved. A reason is needed for a late check.");
        this.name = "LateReasonCancelled";
    }
}

/**
 * Send a tick; if the server wants a late reason, ask for one and send it
 * again with the reason. `send` receives the reason (undefined the first time).
 */
export async function withLateReason<T>(send: (lateReason?: string) => Promise<T>): Promise<T> {
    try {
        return await send();
    } catch (err) {
        if (!(err as { needs_late_reason?: boolean })?.needs_late_reason) throw err;
        const reason = await askLateReason((err as Error).message);
        if (!reason) throw new LateReasonCancelled();
        return send(reason);
    }
}

const MAX = 300;

export function LateReasonPromptHost() {
    const [ask, setAsk] = React.useState<Ask | null>(null);
    const [text, setText] = React.useState("");

    React.useEffect(() => {
        open = (a) => {
            setText("");
            setAsk((prev) => {
                prev?.resolve(null);
                return a;
            });
        };
        return () => { open = null; };
    }, []);

    const finish = (reason: string | null) => {
        ask?.resolve(reason);
        setAsk(null);
    };
    const trimmed = text.trim();

    return (
        <Dialog open={ask !== null} onOpenChange={(v) => { if (!v) finish(null); }}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Clock size={18} className="text-[hsl(var(--warning))]" aria-hidden="true" />
                        Ticked late — add a reason
                    </DialogTitle>
                    <DialogDescription>{ask?.message}</DialogDescription>
                </DialogHeader>
                <DialogBody className="space-y-1.5">
                    <Label htmlFor="late-reason">Reason</Label>
                    <textarea
                        id="late-reason"
                        autoFocus
                        rows={3}
                        maxLength={MAX}
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        placeholder="e.g. Lunch rush, checked at 3 pm: 3°C"
                        className="w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/30"
                    />
                    <p className="text-right text-xs text-[hsl(var(--muted-foreground))]">{trimmed.length}/{MAX}</p>
                </DialogBody>
                <DialogFooter>
                    <Button variant="outline" className="h-11 sm:h-10" onClick={() => finish(null)}>Cancel</Button>
                    <Button className="h-11 sm:h-10" disabled={!trimmed} onClick={() => finish(trimmed)}>Save with reason</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
