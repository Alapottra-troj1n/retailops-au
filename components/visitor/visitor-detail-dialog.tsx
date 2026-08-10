"use client";

import React from "react";
import { useQuery } from "@tanstack/react-query";
import { PenLine } from "lucide-react";

import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    StatusBadge, sheetHeaderClass,
} from "@/components/ui";
import { apiGet } from "@/lib/api-client";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { formatInTimezone } from "@/lib/timezone-utils";
import { VISITOR_TYPE_LABELS } from "@/lib/visitor-utils";
import { VisitorLog } from "@/types/database";

type VisitorRow = VisitorLog & {
    recorded_by_name?: string | null;
    recorded_by_role?: string | null;
    voided_by_name?: string | null;
    voided_by_role?: string | null;
};

const ROLE_LABELS: Record<string, string> = {
    owner: "Owner",
    manager: "Manager",
    supervisor: "Supervisor",
    employee: "Employee",
};

const roleLabel = (role?: string | null) =>
    role ? (ROLE_LABELS[role] ?? role) : null;

/** 24-hour clock, matching the register list. */
const STAMP: Intl.DateTimeFormatOptions = {
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="space-y-0.5">
            <p className="text-[11px] uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
                {label}
            </p>
            <div className="text-sm">{children || "—"}</div>
        </div>
    );
}

export function VisitorDetailDialog({
    visitId,
    onClose,
}: {
    visitId: string | null;
    onClose: () => void;
}) {
    const { businessTimezone } = useBusinessTimezone();

    const { data: visit, isLoading } = useQuery<VisitorRow>({
        queryKey: ["visitor-log", visitId],
        queryFn: () => apiGet<VisitorRow>(`/visitor-logs/${visitId}`),
        enabled: !!visitId,
    });

    const stamp = (ts?: string | null) =>
        ts ? formatInTimezone(ts, STAMP, businessTimezone) : "—";

    return (
        <Dialog open={!!visitId} onOpenChange={(o) => !o && onClose()}>
            <DialogContent variant="sheet" className="sm:max-w-155 sm:max-h-[92vh]">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle className="truncate">{visit?.visitor_name ?? "Visitor record"}</DialogTitle>
                    <DialogDescription>
                        {visit?.visitor_company || "Visitor sign-in record"}
                    </DialogDescription>
                </DialogHeader>

                {isLoading || !visit ? (
                    <div className="space-y-2 py-4">
                        {[1, 2, 3, 4].map(i => <div key={i} className="skeleton h-10 rounded-xl" />)}
                    </div>
                ) : (
                    <DialogBody className="space-y-5 py-3">
                        {visit.record_status === "voided" && (
                            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
                                <p className="font-semibold">This record has been voided.</p>
                                <p className="text-xs mt-0.5">
                                    {visit.void_reason} — {visit.voided_by_name || "unknown"}
                                    {roleLabel(visit.voided_by_role) && ` (${roleLabel(visit.voided_by_role)})`},{" "}
                                    {stamp(visit.voided_at)}
                                </p>
                            </div>
                        )}

                        <div className="grid gap-4 sm:grid-cols-2">
                            <Field label="Arrived">{stamp(visit.arrived_at)}</Field>
                            <Field label="Type">
                                <StatusBadge status={visit.visitor_type}
                                    label={VISITOR_TYPE_LABELS[visit.visitor_type]} />
                            </Field>
                            <Field label="Phone">{visit.visitor_phone}</Field>
                            <Field label="Purpose">{visit.visit_purpose}</Field>
                            <Field label="Recorded by">
                                {visit.recorded_by_name ? (
                                    <>
                                        {visit.recorded_by_name}
                                        {roleLabel(visit.recorded_by_role) && (
                                            <span className="block text-[10px] uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
                                                {roleLabel(visit.recorded_by_role)}
                                            </span>
                                        )}
                                    </>
                                ) : null}
                            </Field>
                            <Field label="Notes">{visit.notes}</Field>
                        </div>

                        {/* ── Signature ── */}
                        <div className="rounded-xl border border-[hsl(var(--border))] overflow-hidden">
                            <div className="flex items-center justify-between gap-2 border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))] px-3 py-2">
                                <span className="flex items-center gap-1.5 text-sm font-semibold">
                                    <PenLine size={16} className="text-[hsl(var(--brand))]" />
                                    Signature
                                </span>
                                <StatusBadge
                                    status={visit.visitor_signature_url ? "signed" : "unsigned"}
                                />
                            </div>

                            {visit.visitor_signature_url ? (
                                <div className="space-y-1 p-3">
                                    <p className="text-[11px] uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
                                        Signed {stamp(visit.visitor_signed_at)}
                                    </p>
                                    <div className="flex justify-center rounded-lg border border-[hsl(var(--border))] bg-white p-2">
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img
                                            src={visit.visitor_signature_url}
                                            alt={`Signature of ${visit.visitor_name}`}
                                            className="max-h-28 object-contain"
                                        />
                                    </div>
                                </div>
                            ) : (
                                <p className="p-3 text-sm text-[hsl(var(--muted-foreground))]">
                                    This visitor did not sign.
                                </p>
                            )}
                        </div>
                    </DialogBody>
                )}
            </DialogContent>
        </Dialog>
    );
}
