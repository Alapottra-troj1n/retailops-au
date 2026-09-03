"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Lock, PenLine, UserPlus } from "lucide-react";

import { Button, Input, Label } from "@/components/ui";
import { SignaturePad, SignaturePadHandle } from "@/components/ui/signature-pad";
import { RequiredMark } from "@/components/ui/required-mark";
import { apiPost, apiUpload } from "@/lib/api-client";
import { useAuth } from "@/hooks/use-auth";
import { useIsMobile } from "@/hooks/use-mobile";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { getTimeInTimezone } from "@/lib/timezone-utils";
import { cn } from "@/lib/utils";
import {
    validateVisitorInput,
    VISITOR_TYPES,
    VISITOR_TYPE_LABELS,
    MAX_LENGTHS,
} from "@/lib/visitor-utils";
import { VisitorType } from "@/types/database";

/**
 * The visitor log as a front-of-house kiosk.
 *
 * A staff member starts it on the screen by the door and walks away; the
 * VISITOR fills the form in themselves. That inverts who is holding the device,
 * and everything unusual here follows from it:
 *
 *  - NO REGISTER. The kiosk shows a blank form and nothing else. The staff
 *    dialog sits on top of a table listing every visitor that day, with names,
 *    companies and phone numbers — handing that to whoever walks in next is a
 *    privacy breach, so the kiosk simply cannot render it.
 *  - NO ARRIVAL FIELD. Staff can back-date a visit they wrote on paper first; a
 *    visitor standing at the door is arriving now, and a date picker is one more
 *    thing to get wrong.
 *  - HOLD TO EXIT. The device stays signed in as the staff member who started
 *    it, so a single stray tap must not drop a visitor into their account.
 *  - AUTO-RESET. After a submission the form clears itself, so the next visitor
 *    never sees the last one's details still on screen.
 *
 * The POST is the same endpoint the staff dialog uses, with the same validator,
 * so the two entry paths cannot drift on what a valid visit is. `recorded_by`
 * comes from the session — the register still shows which staff member's kiosk
 * took the entry.
 */

/** How long the thank-you stays up before the form resets for the next person. */
const SUCCESS_RESET_MS = 6000;

/** Deliberate enough that no accidental tap escapes the kiosk. */
const EXIT_HOLD_MS = 3000;

const emptyForm = {
    visitor_name: "",
    visitor_company: "",
    visitor_phone: "",
    visitor_type: "contractor" as VisitorType,
    visit_purpose: "",
};

export function VisitorKiosk({ role }: { role: "owner" | "manager" | "employee" }) {
    const router = useRouter();
    const { user, fullName } = useAuth();
    const { businessTimezone } = useBusinessTimezone();
    const padRef = React.useRef<SignaturePadHandle>(null);
    const isMobile = useIsMobile();

    const [form, setForm] = React.useState(emptyForm);
    const [hasSignature, setHasSignature] = React.useState(false);
    const [step, setStep] = React.useState<"form" | "done">("form");
    const [now, setNow] = React.useState<Date | null>(null);

    // Held so a submission mid-countdown cannot be reset by a stale timer.
    const resetTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const exitTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const [exiting, setExiting] = React.useState(false);

    // Clock starts null and fills in after mount: rendering a time on the server
    // and again in the browser is a guaranteed hydration mismatch.
    React.useEffect(() => {
        setNow(new Date());
        const timer = setInterval(() => setNow(new Date()), 30_000);
        return () => clearInterval(timer);
    }, []);

    React.useEffect(() => {
        return () => {
            if (resetTimer.current) clearTimeout(resetTimer.current);
            if (exitTimer.current) clearTimeout(exitTimer.current);
        };
    }, []);

    const set = (key: keyof typeof emptyForm, value: string) =>
        setForm((prev) => ({ ...prev, [key]: value }));

    const resetForm = React.useCallback(() => {
        if (resetTimer.current) clearTimeout(resetTimer.current);
        setForm(emptyForm);
        setHasSignature(false);
        padRef.current?.clear();
        setStep("form");
    }, []);

    const save = useMutation({
        mutationFn: async () => {
            let signature: { url: string; path: string } | null = null;

            if (hasSignature) {
                const blob = await padRef.current?.toBlob();
                if (!blob) throw new Error("The signature could not be read. Please sign again.");

                const fd = new FormData();
                fd.append("file", new File([blob], "visitor-signature.png", { type: "image/png" }));

                // Not best-effort: saving a record that claims a signature it
                // does not have is worse than failing and asking again.
                signature = await apiUpload<{ url: string; path: string }>(
                    "/upload/visitor-signature",
                    fd,
                );
            }

            const payload = {
                ...form,
                // A visitor is arriving now, by definition.
                arrived_at: new Date().toISOString(),
                visitor_signature_url: signature?.url ?? null,
                visitor_signature_path: signature?.path ?? null,
            };

            // The same validator the API runs, so the wording cannot drift.
            const clientError = validateVisitorInput(payload);
            if (clientError) throw new Error(clientError);

            return apiPost("/visitor-logs", payload);
        },
        onSuccess: () => {
            setStep("done");
            resetTimer.current = setTimeout(resetForm, SUCCESS_RESET_MS);
        },
        // Toast rather than a blocking dialog: a visitor cannot be left staring
        // at a modal they have no idea how to dismiss.
        onError: (err: Error) =>
            toast.error(err.message || "Could not sign you in. Please ask a staff member."),
    });

    const busy = save.isPending;
    const nameFilled = form.visitor_name.trim() !== "";

    // ── Hold-to-exit ────────────────────────────────────────────────────────
    const startExit = () => {
        if (exitTimer.current) clearTimeout(exitTimer.current);
        setExiting(true);
        exitTimer.current = setTimeout(() => {
            setExiting(false);
            router.push(`/${role}/visitor-log`);
        }, EXIT_HOLD_MS);
    };

    const cancelExit = () => {
        if (exitTimer.current) clearTimeout(exitTimer.current);
        exitTimer.current = null;
        setExiting(false);
    };

    const venue = user?.business?.business_name || "Our venue";

    return (
        <div className="flex min-h-screen flex-col bg-[hsl(var(--background))]">
            {/* Header */}
            <header className="flex items-center justify-between border-b border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 py-3 sm:px-6 sm:py-4">
                <div className="min-w-0">
                    <p className="truncate text-base font-bold tracking-tight sm:text-xl">{venue}</p>
                    <p className="text-xs text-[hsl(var(--muted-foreground))] sm:text-sm">Visitor sign-in</p>
                </div>

                <div className="flex items-center gap-4">
                    {now && (
                        <span className="hidden text-2xl font-bold tabular-nums sm:block">
                            {getTimeInTimezone(now.toISOString(), businessTimezone)}
                        </span>
                    )}

                    {/*
                      Press and hold. A plain button here is one stray tap away
                      from handing a stranger the staff member's signed-in
                      session; three seconds of deliberate contact is not
                      something anyone does by accident.

                      onPointerDown/Up covers touch, pen and mouse in one pair —
                      and cancelling on leave stops a drag off the button from
                      completing the hold.
                    */}
                    <button
                        onPointerDown={startExit}
                        onPointerUp={cancelExit}
                        onPointerLeave={cancelExit}
                        onPointerCancel={cancelExit}
                        aria-label="Hold to exit kiosk mode"
                        className={cn(
                            "relative flex shrink-0 items-center gap-2 overflow-hidden rounded-lg border px-3 py-2 text-sm font-medium transition-colors select-none",
                            exiting
                                ? "border-[hsl(var(--brand))] text-[hsl(var(--brand))]"
                                : "border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))]",
                        )}
                    >
                        {/* Fills over the hold duration, so the staff member can
                            see the press registering rather than guessing. */}
                        <span
                            className={cn(
                                "absolute inset-y-0 left-0 bg-[hsl(var(--brand))]/15",
                                exiting ? "w-full" : "w-0",
                            )}
                            style={{ transition: exiting ? `width ${EXIT_HOLD_MS}ms linear` : "none" }}
                        />
                        <Lock size={14} className="relative" />
                        <span className="relative hidden sm:inline">
                            {exiting ? "Keep holding…" : "Hold to exit"}
                        </span>
                    </button>
                </div>
            </header>

            {step === "done" ? (
                <main className="flex flex-1 flex-col items-center justify-center gap-5 p-6 text-center sm:gap-6 sm:p-8">
                    <CheckCircle2 className="h-20 w-20 text-[hsl(var(--success))] sm:h-24 sm:w-24" />
                    <div className="space-y-2">
                        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Thank you</h1>
                        <p className="max-w-md text-base text-[hsl(var(--muted-foreground))] sm:text-lg">
                            You are signed in. Please make yourself known to a staff member.
                        </p>
                    </div>
                    <Button size="lg" className="h-12 px-6 text-base sm:h-14 sm:px-8 sm:text-lg" onClick={resetForm}>
                        <UserPlus size={20} /> Sign in another visitor
                    </Button>
                </main>
            ) : (
                <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
                    <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Welcome</h1>
                    <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))] sm:text-base">
                        Please sign in below before entering.
                    </p>

                    <div className="mt-6 space-y-5 sm:mt-8 sm:space-y-6">
                        <div className="space-y-2">
                            {/* text-base minimum on every input: iOS Safari zooms
                                the whole page in on focus for anything smaller,
                                which on a wall-mounted screen never zooms back. */}
                            <Label className="text-sm sm:text-base">
                                Your name <RequiredMark filled={nameFilled} />
                            </Label>
                            <Input
                                autoFocus
                                maxLength={MAX_LENGTHS.visitor_name}
                                value={form.visitor_name}
                                onChange={(e) => set("visitor_name", e.target.value)}
                                placeholder="Jordan Blake"
                                className="h-12 text-base sm:h-14"
                                disabled={busy}
                            />
                        </div>

                        <div className="grid gap-5 sm:grid-cols-2 sm:gap-6">
                            <div className="space-y-2">
                                <Label className="text-sm sm:text-base">Company</Label>
                                <Input
                                    maxLength={MAX_LENGTHS.visitor_company}
                                    value={form.visitor_company}
                                    onChange={(e) => set("visitor_company", e.target.value)}
                                    placeholder="Acme Refrigeration"
                                    className="h-12 text-base sm:h-14"
                                    disabled={busy}
                                />
                            </div>

                            <div className="space-y-2">
                                <Label className="text-sm sm:text-base">Phone</Label>
                                {/*
                                  Same reasoning as the staff dialog: type="tel"
                                  with a digit filter, never type="number", which
                                  drops the leading zero and turns 0412 345 678
                                  into 412345678.
                                */}
                                <Input
                                    type="tel"
                                    inputMode="numeric"
                                    maxLength={MAX_LENGTHS.visitor_phone}
                                    value={form.visitor_phone}
                                    onChange={(e) => set("visitor_phone", e.target.value.replace(/[^\d+()\s-]/g, ""))}
                                    placeholder="0412 345 678"
                                    className="h-12 text-base sm:h-14"
                                    disabled={busy}
                                />
                            </div>
                        </div>

                        {/*
                          Buttons, not a dropdown. A native select on a kiosk
                          opens an OS picker that a visitor may not know how to
                          dismiss, and six options fit on screen anyway.
                        */}
                        <div className="space-y-2">
                            <Label className="text-sm sm:text-base">Reason for visit</Label>
                            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                                {VISITOR_TYPES.map((type) => {
                                    const active = form.visitor_type === type;
                                    return (
                                        <button
                                            key={type}
                                            type="button"
                                            disabled={busy}
                                            aria-pressed={active}
                                            onClick={() => set("visitor_type", type)}
                                            className={cn(
                                                "rounded-xl border-2 px-3 py-3 text-sm font-medium transition-colors disabled:opacity-50 sm:px-4 sm:py-4 sm:text-base",
                                                active
                                                    ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                                                    : "border-[hsl(var(--border))] hover:border-[hsl(var(--brand))]/40",
                                            )}
                                        >
                                            {VISITOR_TYPE_LABELS[type]}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="space-y-2">
                            <Label className="text-sm sm:text-base">Who are you visiting, or why?</Label>
                            <Input
                                maxLength={MAX_LENGTHS.visit_purpose}
                                value={form.visit_purpose}
                                onChange={(e) => set("visit_purpose", e.target.value)}
                                placeholder="Fridge repair — booked with Sam"
                                className="h-12 text-base sm:h-14"
                                disabled={busy}
                            />
                        </div>

                        <div className="space-y-2">
                            <Label className="flex items-center gap-2 text-sm sm:text-base">
                                <PenLine size={16} /> Signature
                            </Label>
                            <SignaturePad
                                ref={padRef}
                                onChange={setHasSignature}
                                disabled={busy}
                                height={isMobile ? 160 : 200}
                                label="Sign inside the box"
                            />
                        </div>

                        <Button
                            size="lg"
                            className="h-14 w-full text-base sm:h-16 sm:text-lg"
                            disabled={!nameFilled || busy}
                            loading={busy}
                            onClick={() => save.mutate()}
                        >
                            Sign in
                        </Button>

                        {/* Named so the visitor knows the entry is attributed and
                            not anonymous — and so staff can see whose kiosk this
                            is without leaving the screen. */}
                        {fullName && (
                            <p className="pb-4 text-center text-xs text-[hsl(var(--muted-foreground))] sm:text-sm">
                                Kiosk running under {fullName}
                            </p>
                        )}
                    </div>
                </main>
            )}
        </div>
    );
}
