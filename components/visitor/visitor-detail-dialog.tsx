"use client";

import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera, ChevronLeft, ChevronRight, PenLine } from "lucide-react";

import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    StatusBadge, sheetHeaderClass, Button,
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

                        {/* ── Attached photos (migration 068) ── */}
                        <VisitorPhotos visit={visit} />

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

/**
 * The photos attached when the visitor was recorded: docket, card, ID, visitor
 * book page. Each opens full size with Previous / Next. Removed after 30 days by
 * the nightly clean-up; the details stay.
 */
function VisitorPhotos({ visit }: { visit: VisitorRow }) {
    const [open, setOpen] = React.useState<number | null>(null);
    const [broken, setBroken] = React.useState<Set<number>>(() => new Set());
    const count = Array.isArray(visit.attachment_paths) ? visit.attachment_paths.length : 0;

    if (count === 0) {
        return visit.attachments_purged_at ? (
            <p className="flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]">
                <Camera size={13} aria-hidden="true" /> Photos removed after 30 days. The details are kept.
            </p>
        ) : null;
    }

    const url = (i: number) => `/api/visitor-logs/${visit.visit_id}/attachment?i=${i}`;

    return (
        <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-sm font-semibold">
                <Camera size={16} className="text-[hsl(var(--brand))]" aria-hidden="true" />
                Photos <span className="font-normal text-[hsl(var(--muted-foreground))]">({count})</span>
            </p>
            <div className="flex flex-wrap gap-2">
                {Array.from({ length: count }, (_, i) => broken.has(i) ? (
                    <p key={i} className="flex h-24 w-[4.5rem] items-center justify-center rounded-lg border border-dashed border-[hsl(var(--border))] px-1.5 text-center text-[11px] leading-tight text-[hsl(var(--muted-foreground))]">
                        Photo unavailable
                    </p>
                ) : (
                    <button
                        key={i}
                        type="button"
                        onClick={() => setOpen(i)}
                        aria-label={`Open photo ${i + 1} of ${count}`}
                        className="block h-24 w-[4.5rem] overflow-hidden rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))] transition-transform hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]/30"
                    >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                            src={url(i)}
                            alt=""
                            loading="lazy"
                            className="h-full w-full object-cover"
                            onError={() => setBroken(b => new Set(b).add(i))}
                        />
                    </button>
                ))}
            </div>

            <Dialog open={open !== null} onOpenChange={(v) => { if (!v) setOpen(null); }}>
                <DialogContent className="max-w-[min(92vw,40rem)] p-2">
                    <DialogTitle className="sr-only">Visitor photo</DialogTitle>
                    {open !== null && (
                        <div className="space-y-2">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={url(open)} alt={`Photo ${open + 1} for ${visit.visitor_name}`} className="max-h-[75vh] w-full rounded-lg object-contain" />
                            {count > 1 && (
                                <div className="flex items-center justify-between gap-2 px-1 pb-1">
                                    <Button variant="ghost" size="sm" disabled={open === 0} onClick={() => setOpen(i => (i !== null && i > 0 ? i - 1 : i))}>
                                        <ChevronLeft size={16} aria-hidden="true" /> Previous
                                    </Button>
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">{open + 1} of {count}</p>
                                    <Button variant="ghost" size="sm" disabled={open === count - 1} onClick={() => setOpen(i => (i !== null && i < count - 1 ? i + 1 : i))}>
                                        Next <ChevronRight size={16} aria-hidden="true" />
                                    </Button>
                                </div>
                            )}
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </div>
    );
}
