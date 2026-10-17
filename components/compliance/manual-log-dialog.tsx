"use client";

import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
    sheetHeaderClass,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { FormRunner } from "@/components/compliance/form-runner";
import { apiGet } from "@/lib/api-client";
import { checkManualEntry, MANUAL_MAX_AGE_DAYS, MANUAL_REASON_MAX, toDateTimeLocalValue } from "@/lib/compliance-manual";
import { CalendarClock, PenLine, User } from "lucide-react";

type Person = { user_id: string; name: string; role: string };

/**
 * Add a compliance log by hand, from the History tab.
 *
 * Two steps, because the form itself is FormRunner — the same fields,
 * range checks, corrective-action prompt and signature pad staff fill in on
 * shift — and it should not grow a second copy of any of them:
 *
 *   1. this sheet: which log, whose reading, when it was taken, and why it is
 *      being entered by hand
 *   2. FormRunner in manual mode, with that summary pinned above the fields
 *
 * Shown only to people who may add one (canAddManualComplianceLog); the route
 * checks again.
 */
export function ManualLogDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const queryClient = useQueryClient();

    // The caller mounts this only while it is open, so every opening starts
    // from a fresh sheet dated "now", with no reset effect to keep in step.
    const [templateId, setTemplateId] = useState("");
    const [chosenFor, setChosenFor] = useState("");
    const [recordedAt, setRecordedAt] = useState(() => toDateTimeLocalValue(new Date()));
    const [reason, setReason] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [step, setStep] = useState<"details" | "form">("details");

    // Same key as the History tab's template filter, so the list is shared.
    const { data: templates = [] } = useQuery({
        queryKey: ["compliance-templates"],
        queryFn: () => apiGet<any[]>("/compliance-templates"),
        enabled: open,
    });
    const activeTemplates = useMemo(
        () => templates.filter((t: any) => t.is_active !== false && !t.is_archived),
        [templates]
    );

    const { data: staff, isLoading: staffLoading } = useQuery({
        queryKey: ["compliance-manual-staff"],
        queryFn: () => apiGet<{ people: Person[]; me: string }>("/compliance-reports/manual"),
        enabled: open,
    });
    const people = staff?.people ?? [];

    // "Whose reading" defaults to the person entering it until they pick someone.
    const recordedFor = chosenFor || staff?.me || "";

    const template = activeTemplates.find((t: any) => t.template_id === templateId) ?? null;
    const person = people.find((p) => p.user_id === recordedFor);

    const goToForm = () => {
        if (!template) {
            setError("Choose which log you are entering.");
            return;
        }
        if (!recordedFor) {
            setError("Choose whose reading this is.");
            return;
        }
        // The same rule the route applies, so a bad date is caught here.
        const check = checkManualEntry({
            recorded_at: recordedAt ? new Date(recordedAt).toISOString() : "",
            reason,
        });
        if (!check.ok) {
            setError(check.error);
            return;
        }
        setError(null);
        setStep("form");
    };

    const whenLabel = recordedAt
        ? new Date(recordedAt).toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
        : "";

    const summary = (
        <div className="space-y-1.5 rounded-xl border border-violet-200 bg-violet-50/60 p-3 text-xs text-violet-900">
            <p className="flex items-center gap-1.5 font-black uppercase tracking-wider text-violet-800">
                <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
                Manual entry
            </p>
            <p className="flex items-center gap-1.5">
                <User className="h-3.5 w-3.5 shrink-0 text-violet-700" aria-hidden="true" />
                Reading by <strong className="text-violet-950">{person?.name ?? "—"}</strong>
            </p>
            <p className="flex items-center gap-1.5">
                <CalendarClock className="h-3.5 w-3.5 shrink-0 text-violet-700" aria-hidden="true" />
                Taken <strong className="text-violet-950">{whenLabel}</strong>
            </p>
            <p className="wrap-break-word">Reason: {reason.trim()}</p>
            <button
                type="button"
                onClick={() => setStep("details")}
                className="min-h-6 text-[11px] font-bold text-violet-800 underline underline-offset-2"
            >
                Change these details
            </button>
        </div>
    );

    if (step === "form" && template) {
        return (
            <FormRunner
                open={open}
                template={template}
                onClose={onClose}
                onComplete={() => {
                    queryClient.invalidateQueries({ queryKey: ["compliance-reports"] });
                    queryClient.invalidateQueries({ queryKey: ["compliance-approvals-queue"] });
                }}
                manualEntry={{ recordedFor, recordedAt, reason: reason.trim(), summary }}
            />
        );
    }

    const now = new Date();
    const maxValue = toDateTimeLocalValue(now);
    const minValue = toDateTimeLocalValue(new Date(now.getTime() - MANUAL_MAX_AGE_DAYS * 24 * 60 * 60 * 1000));

    return (
        <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
            <DialogContent variant="sheet" className="sm:max-w-md">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle>Add a log manually</DialogTitle>
                    <DialogDescription>
                        For a reading that was not submitted in the app: a paper sheet, or a check done while the app was unavailable. It is marked as a manual entry under your name.
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-4 py-4">
                    <div className="space-y-1.5">
                        <Label htmlFor="manual-template" className="text-xs font-semibold text-slate-700">Log</Label>
                        <NativeSelect
                            id="manual-template"
                            value={templateId}
                            onChange={(e) => setTemplateId(e.target.value)}
                        >
                            <option value="">Choose a log…</option>
                            {activeTemplates.map((t: any) => (
                                <option key={t.template_id} value={t.template_id}>{t.name}</option>
                            ))}
                        </NativeSelect>
                    </div>

                    <div className="space-y-1.5">
                        <Label htmlFor="manual-person" className="text-xs font-semibold text-slate-700">Whose reading</Label>
                        <NativeSelect
                            id="manual-person"
                            value={recordedFor}
                            onChange={(e) => setChosenFor(e.target.value)}
                            disabled={staffLoading}
                        >
                            {staffLoading && <option value="">Loading staff…</option>}
                            {people.map((p) => (
                                <option key={p.user_id} value={p.user_id}>
                                    {p.name}{p.user_id === staff?.me ? " (you)" : ""}
                                </option>
                            ))}
                        </NativeSelect>
                    </div>

                    <div className="space-y-1.5">
                        <Label htmlFor="manual-when" className="text-xs font-semibold text-slate-700">When the reading was taken</Label>
                        <Input
                            id="manual-when"
                            type="datetime-local"
                            value={recordedAt}
                            min={minValue}
                            max={maxValue}
                            onChange={(e) => setRecordedAt(e.target.value)}
                        />
                        <p className="text-[11px] text-slate-500">Up to {MANUAL_MAX_AGE_DAYS} days back. The log appears on this date in History.</p>
                    </div>

                    <div className="space-y-1.5">
                        <Label htmlFor="manual-reason" className="text-xs font-semibold text-slate-700">Why is this being entered manually?</Label>
                        <textarea
                            id="manual-reason"
                            value={reason}
                            maxLength={MANUAL_REASON_MAX}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="e.g. Recorded on the paper sheet during the morning delivery"
                            className="h-20 w-full resize-none rounded-xl border border-[hsl(var(--border))] bg-transparent p-3 text-base outline-none focus:border-[hsl(var(--brand))] focus:ring-2 focus:ring-[hsl(var(--brand))]/20 sm:text-sm"
                        />
                    </div>

                    {error && (
                        <p role="alert" className="text-xs font-semibold text-rose-600">{error}</p>
                    )}
                </DialogBody>

                <DialogFooter className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
                    <Button type="button" variant="outline" onClick={onClose} className="h-11 w-full sm:h-9 sm:w-auto">
                        Cancel
                    </Button>
                    <Button
                        type="button"
                        onClick={goToForm}
                        className="h-11 w-full bg-[hsl(var(--brand))] font-semibold text-white hover:bg-[hsl(var(--brand))]/90 sm:h-9 sm:w-auto"
                    >
                        Continue to readings
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
