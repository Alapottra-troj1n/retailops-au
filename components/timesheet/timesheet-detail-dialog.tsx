"use client";

import React, { useState, useEffect, useRef } from "react";
import {
    CalendarDays, Clock, Coffee, User, StickyNote,
    CheckCircle, XCircle, Unlock, RefreshCw, X,
    AlertCircle, Timer, Check, ShieldCheck, Save
} from "lucide-react";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn, formatDecimalHours } from "@/lib/utils";
import { calculateSuper } from "@/lib/timesheet-settings";
import { TimesheetFlags } from "./timesheet-flags";
import { TimesheetConfirm, type PendingAction } from "./timesheet-confirm";
import {
    formatStoredTime, formatCalendarDate, type TimesheetRecord,
} from "./timesheet-table";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="space-y-0.5">
            <p className="text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))]">
                {label}
            </p>
            <div className="text-sm tabular-nums text-[hsl(var(--foreground))]">{children || "—"}</div>
        </div>
    );
}

export function TimesheetDetailDialog({
    timesheet,
    showEmployee = true,
    currentUser,
    onClose,
    onApprove,
    onReject,
    onMatchRoster,
    onSaveNotes,
    onSaveHours,
    onUnapprove,
    superRate,
}: {
    timesheet: TimesheetRecord | null;
    showEmployee?: boolean;
    currentUser?: { role?: string; name?: string };
    onClose: () => void;
    /** Direct 1-click approve, passing latest edited notes and actual hours */
    onApprove?: (ts: TimesheetRecord, notes?: string, actualHours?: number) => void;
    /** Direct 1-click reject, passing latest edited notes */
    onReject?: (ts: TimesheetRecord, notes?: string) => void;
    /** Direct 1-click match with roster */
    onMatchRoster?: (ts: TimesheetRecord) => void;
    /** Save notes independently */
    onSaveNotes?: (ts: TimesheetRecord, notes: string) => Promise<void> | void;
    /** Save actual worked hours independently */
    onSaveHours?: (ts: TimesheetRecord, hours: number, notes?: string) => Promise<void> | void;
    /** Return an approved timesheet to Pending (Owner-only) */
    onUnapprove?: (ts: TimesheetRecord) => void;
    /** Business super rate (percent) */
    superRate?: number | null;
}) {
    const [editableNotes, setEditableNotes] = useState(timesheet?.notes ?? "");
    const [hasUnsavedNote, setHasUnsavedNote] = useState(false);

    const [editableHours, setEditableHours] = useState(
        timesheet?.actual_hours != null ? String(timesheet.actual_hours) : ""
    );
    const [hasUnsavedHours, setHasUnsavedHours] = useState(false);

    const [isStagedMatch, setIsStagedMatch] = useState(false);
    const [isMatchedLocally, setIsMatchedLocally] = useState(false);
    const [localMatchedBy, setLocalMatchedBy] = useState<string | null>(null);
    const [isSaving, setIsSaving] = useState(false);

    /*
      Approve, Reject and Reopen ask first, the same TimesheetConfirm (and so
      the same words) the table's row and bulk buttons use. Asked here rather
      than in the pages so the owner and manager screens both get it. `run`
      holds the call with the notes and hours as they were when pressed.
    */
    const [pendingDecision, setPendingDecision] = useState<{ action: PendingAction; run: () => void } | null>(null);

    // Keep editableNotes and editableHours in sync when timesheet changes (new timesheet opened)
    const prevTsIdRef = useRef(timesheet?.timesheet_id);
    useEffect(() => {
        if (timesheet?.timesheet_id !== prevTsIdRef.current) {
            prevTsIdRef.current = timesheet?.timesheet_id;
            setEditableNotes(timesheet?.notes ?? "");
            setHasUnsavedNote(false);
            setEditableHours(timesheet?.actual_hours != null ? String(timesheet.actual_hours) : "");
            setHasUnsavedHours(false);
            setIsStagedMatch(false);
            setIsMatchedLocally(false);
            setLocalMatchedBy(null);
            setIsSaving(false);
            setPendingDecision(null);
        } else {
            if (!hasUnsavedNote && !isStagedMatch && timesheet?.notes !== undefined) {
                setEditableNotes(timesheet?.notes ?? "");
            }
            if (!hasUnsavedHours && !isStagedMatch && timesheet?.actual_hours != null) {
                setEditableHours(String(timesheet.actual_hours));
            }
        }
    }, [timesheet?.timesheet_id, timesheet?.notes, timesheet?.actual_hours, hasUnsavedNote, hasUnsavedHours, isStagedMatch]);

    // Keyboard Escape handler to close slide-over
    useEffect(() => {
        if (!timesheet) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            // Esc while the confirm is up answers the confirm only; it must
            // not also close the drawer behind it.
            if (e.key === "Escape" && !pendingDecision) onClose();
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [timesheet, onClose, pendingDecision]);

    if (!timesheet) return null;

    const ts = timesheet;
    const name = ts.Employee ? `${ts.Employee.first_name} ${ts.Employee.last_name}` : null;
    const initials = ts.Employee
        ? `${ts.Employee.first_name?.[0] || ""}${ts.Employee.last_name?.[0] || ""}`.toUpperCase()
        : "??";

    const parsedHours = editableHours.trim() !== "" && !isNaN(Number(editableHours))
        ? Number(editableHours)
        : Number(ts.actual_hours ?? 0);

    const rostered = Number(ts.rostered_hours ?? 0);
    const actual = parsedHours;
    const variance = actual - rostered;

    const varianceSign = variance > 0.005 ? "+" : variance < -0.005 ? "−" : "";
    const varianceMagnitude = Math.abs(variance) < 0.005 ? 0 : Math.abs(variance);

    const sameTime = (a: string | null | undefined, b: string | null | undefined) => {
        if (!a && !b) return true;
        if (!a || !b) return false;
        return String(a).slice(0, 5) === String(b).slice(0, 5);
    };

    const hasUnsavedChanges = hasUnsavedHours || hasUnsavedNote || isStagedMatch;

    const isAlreadyMatched =
        (!hasUnsavedChanges && isMatchedLocally) ||
        (!hasUnsavedChanges &&
            rostered > 0 &&
            Math.abs(actual - rostered) < 0.01 &&
            (ts.notes?.toLowerCase().includes("matched with roster") ||
                ts.notes?.toLowerCase().includes("matched with the roster") ||
                (Number(ts.break_hours ?? 0) === 0 &&
                    sameTime(ts.actual_start, ts.rostered_start) &&
                    sameTime(ts.actual_end, ts.rostered_end))));

    const getRosterMatchInfo = () => {
        if (isMatchedLocally && localMatchedBy) {
            return { isManual: true, matchedBy: localMatchedBy };
        }
        const notes = ts.notes || editableNotes || "";
        const match = notes.match(/manually matched with (?:the )?roster by\s+([^·\n\r]+)/i);
        if (match && match[1]) {
            return { isManual: true, matchedBy: match[1].trim() };
        }
        if (notes.toLowerCase().includes("manually matched")) {
            return { isManual: true, matchedBy: localMatchedBy || "operator" };
        }
        return { isManual: false, matchedBy: null };
    };

    const matchInfo = getRosterMatchInfo();

    // Redacted for a manager viewing someone else's record
    const payHidden = ts.gross_pay === null || ts.gross_pay === undefined;

    const isApproved = ts.status === "approved";
    const canReopen = isApproved && !!onUnapprove;
    const canDecide = !isApproved && !!(onApprove || onReject || onMatchRoster || onSaveHours || onSaveNotes);

    const handleMatchRoster = () => {
        if (isAlreadyMatched) return;
        const roleStr = currentUser?.role ? currentUser.role.toLowerCase() : "";
        const nameStr = currentUser?.name?.trim() || "User";
        const operatorAttr = roleStr ? `${roleStr}: ${nameStr}` : nameStr;
        const matchNote = `Manually matched with the roster by ${operatorAttr}`;

        setIsMatchedLocally(true);
        setLocalMatchedBy(operatorAttr);
        setIsStagedMatch(true);
        setEditableHours(String(rostered));
        setHasUnsavedHours(true);

        let nextNotes = editableNotes;
        if (!nextNotes.trim()) {
            nextNotes = matchNote;
        } else if (!nextNotes.includes("Manually matched")) {
            nextNotes = `${nextNotes} · ${matchNote}`;
        }
        setEditableNotes(nextNotes);
        setHasUnsavedNote(true);
    };

    const handleNoteChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const val = e.target.value;
        setEditableNotes(val);
        setHasUnsavedNote(val !== (ts.notes ?? ""));
    };

    const handleHoursChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = e.target.value;
        setEditableHours(val);
        const num = parseFloat(val);
        setHasUnsavedHours(!isNaN(num) && num !== (ts.actual_hours ?? 0));
        setIsMatchedLocally(false);
        setIsStagedMatch(false);
    };

    const handleSaveChanges = async () => {
        if (!onSaveHours && !onSaveNotes) return;
        setIsSaving(true);
        try {
            const isMatchingRoster =
                isStagedMatch ||
                (rostered > 0 && Math.abs(parsedHours - rostered) < 0.01);

            let notesToSave = editableNotes;
            if (isMatchingRoster) {
                const roleStr = currentUser?.role ? currentUser.role.toLowerCase() : "";
                const nameStr = currentUser?.name?.trim() || "User";
                const operatorAttr = roleStr ? `${roleStr}: ${nameStr}` : nameStr;
                const matchNote = `Manually matched with the roster by ${operatorAttr}`;

                setIsMatchedLocally(true);
                setLocalMatchedBy(operatorAttr);

                if (!notesToSave.trim()) {
                    notesToSave = matchNote;
                } else if (!notesToSave.includes("Manually matched")) {
                    notesToSave = `${notesToSave} · ${matchNote}`;
                }
                setEditableNotes(notesToSave);
            }

            if (onSaveHours) {
                await onSaveHours(ts, parsedHours, notesToSave);
            } else if (onSaveNotes) {
                await onSaveNotes(ts, notesToSave);
            }

            setHasUnsavedHours(false);
            setHasUnsavedNote(false);
            setIsStagedMatch(false);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <>
            {/* Backdrop Blur Overlay */}
            <div
                className="fixed inset-0 z-50 bg-black/30 backdrop-blur-sm animate-in fade-in duration-200"
                onClick={onClose}
                aria-hidden="true"
            />

            {/* Slide-Over Right-Side Drawer Panel */}
            <div
                role="dialog"
                aria-modal="true"
                aria-label="Timesheet details"
                className="fixed inset-y-0 right-0 z-55 w-full max-w-full sm:max-w-xl flex flex-col bg-[hsl(var(--card))] border-l border-[hsl(var(--border))] shadow-2xl animate-in slide-in-from-right duration-200"
            >
                {/* Header with Title, Status & Close */}
                <div className="flex items-center justify-between px-6 py-4 border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))]/10">
                    <div className="flex items-center gap-3 min-w-0">
                        {showEmployee && (
                            <div className="h-10 w-10 rounded-full bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))] border border-[hsl(var(--brand))]/20 flex items-center justify-center font-bold text-sm shrink-0">
                                {initials}
                            </div>
                        )}
                        <div className="min-w-0">
                            <h2 className="text-base font-bold text-[hsl(var(--foreground))] truncate flex items-center gap-2">
                                {name || formatCalendarDate(ts.date)}
                            </h2>
                            <p className="text-xs text-[hsl(var(--muted-foreground))] flex items-center gap-1.5 truncate">
                                <span>{formatCalendarDate(ts.date)}</span>
                                {name && ts.Employee?.role_title && (
                                    <>
                                        <span>·</span>
                                        <span className="truncate">{ts.Employee.role_title}</span>
                                    </>
                                )}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        <StatusBadge status={ts.status || "pending"} />
                        <button
                            onClick={onClose}
                            className="p-2 rounded-lg hover:bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors"
                            aria-label="Close"
                        >
                            <X size={18} />
                        </button>
                    </div>
                </div>

                {/* Summary Metric Cards (Worked / Rostered / Breaks) */}
                <div className="grid grid-cols-3 gap-3 px-6 py-4 border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))]/5">
                    <div className="flex flex-col items-center gap-1 p-3 rounded-xl bg-[hsl(var(--brand-light))]/30 border border-[hsl(var(--brand))]/10 text-center">
                        <Timer size={16} className="text-[hsl(var(--brand))]" />
                        <span className="text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))] tracking-wider">Worked</span>
                        <span className="text-lg font-black text-[hsl(var(--brand))] tabular-nums">{formatDecimalHours(actual)}</span>
                    </div>
                    <div className="flex flex-col items-center gap-1 p-3 rounded-xl bg-[hsl(var(--muted))]/30 border border-[hsl(var(--border))] text-center">
                        <CalendarDays size={16} className="text-[hsl(var(--muted-foreground))]" />
                        <span className="text-[10px] uppercase font-bold text-[hsl(var(--muted-foreground))] tracking-wider">Rostered</span>
                        <span className="text-lg font-black text-[hsl(var(--foreground))] tabular-nums">{formatDecimalHours(rostered)}</span>
                    </div>
                    <div className="flex flex-col items-center gap-1 p-3 rounded-xl bg-amber-50/50 border border-amber-200/30 text-center">
                        <Coffee size={16} className="text-amber-600" />
                        <span className="text-[10px] uppercase font-bold text-amber-600 tracking-wider">Breaks</span>
                        <span className="text-lg font-black text-amber-700 tabular-nums">{formatDecimalHours(ts.break_hours)}</span>
                    </div>
                </div>

                {/* Scrollable Content Body */}
                <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5 [scrollbar-width:thin]">
                    {/* Variance Notice Banner if differing from roster */}
                    {varianceMagnitude > 0.005 && (
                        <div className={cn(
                            "p-3 rounded-xl border flex items-center justify-between text-xs",
                            varianceSign === "+"
                                ? "bg-amber-50/60 border-amber-200/60 text-amber-900"
                                : "bg-rose-50/60 border-rose-200/60 text-rose-900"
                        )}>
                            <div className="flex items-center gap-2">
                                <AlertCircle size={15} className={varianceSign === "+" ? "text-amber-600" : "text-rose-600"} />
                                <span className="font-semibold">Variance from roster</span>
                            </div>
                            <span className="font-black tabular-nums">
                                {varianceSign}{formatDecimalHours(varianceMagnitude)}
                            </span>
                        </div>
                    )}

                    {/* Matched with Roster Status Card */}
                    {(isAlreadyMatched || isStagedMatch) && (
                        <div className="p-3.5 rounded-xl border border-emerald-200/70 bg-emerald-50/70 text-emerald-950 flex items-center justify-between text-xs shadow-xs animate-in fade-in duration-200">
                            <div className="flex items-center gap-2.5">
                                <ShieldCheck size={18} className="text-emerald-600 shrink-0" />
                                <div>
                                    <span className="font-bold text-emerald-900">
                                        {isStagedMatch ? "Matched with Roster (Pending Save)" : "Timesheet Matched with Roster"}
                                    </span>
                                    <p className="text-[11px] text-emerald-700/90 font-medium">
                                        {matchInfo.isManual ? (
                                            <>
                                                Manually matched with the roster by{" "}
                                                <span className="font-bold text-emerald-900">
                                                    &ldquo;{matchInfo.matchedBy}&rdquo;
                                                </span>
                                            </>
                                        ) : (
                                            "Auto matched with the roster"
                                        )}
                                    </p>
                                </div>
                            </div>
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider bg-emerald-100/90 text-emerald-800 px-2 py-0.5 rounded-md border border-emerald-300/60 shrink-0">
                                <Check size={11} className="text-emerald-700" /> {isStagedMatch ? "Unsaved" : (matchInfo.isManual ? "Manual Match" : "Auto Match")}
                            </span>
                        </div>
                    )}

                    {/* Flags */}
                    <TimesheetFlags flags={ts.flags} />

                    {/* Actual Worked Hours Section - Editable */}
                    <section className="space-y-2">
                        <div className="flex items-center justify-between">
                            <p className="flex items-center gap-1.5 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                                <Timer size={14} aria-hidden="true" /> Actual Worked Hours
                            </p>
                            {hasUnsavedHours && onSaveHours && !isApproved && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={handleSaveChanges}
                                    disabled={isSaving}
                                    className="h-6 text-[10px] px-2.5 gap-1 border-[hsl(var(--brand))]/40 text-[hsl(var(--brand))] font-bold hover:bg-[hsl(var(--brand-light))]/30"
                                >
                                    <Save size={11} /> {isSaving ? "Saving..." : "Save Hours"}
                                </Button>
                            )}
                        </div>
                        <div className="rounded-xl border border-[hsl(var(--border))] p-3.5 bg-[hsl(var(--card))]">
                            {!isApproved && (onApprove || onSaveHours) ? (
                                <div className="space-y-2">
                                    <div className="flex items-center gap-3">
                                        <div className="relative flex-1">
                                            <input
                                                type="number"
                                                step="0.25"
                                                min="0"
                                                max="24"
                                                value={editableHours}
                                                onChange={handleHoursChange}
                                                placeholder="e.g. 7.5"
                                                className="w-full h-10 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3.5 text-sm font-bold tabular-nums text-[hsl(var(--foreground))] focus:border-[hsl(var(--brand))] focus:ring-1 focus:ring-[hsl(var(--brand))] outline-none transition-all"
                                            />
                                            <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                                                hours
                                            </span>
                                        </div>
                                        {rostered > 0 && !isAlreadyMatched && !isStagedMatch && onMatchRoster && (
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="ghost"
                                                onClick={handleMatchRoster}
                                                className="h-10 text-xs px-2.5 font-semibold text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand-light))]/40 border border-dashed border-[hsl(var(--brand))]/40 shrink-0"
                                                title="Match actual hours to the rostered shift and save"
                                            >
                                                Use Roster ({formatDecimalHours(rostered)})
                                            </Button>
                                        )}
                                    </div>
                                    <p className="text-[11px] text-[hsl(var(--muted-foreground))] leading-tight">
                                        Owner/Manager can input actual hours if informed by the employee. Gross pay will automatically recalculate on save.
                                    </p>
                                </div>
                            ) : (
                                <div className="flex items-center justify-between text-sm">
                                    <span className="text-xs text-[hsl(var(--muted-foreground))]">Actual Hours:</span>
                                    <span className="font-bold tabular-nums text-[hsl(var(--foreground))]">{formatDecimalHours(actual)}</span>
                                </div>
                            )}
                        </div>
                    </section>

                    {/* Times Section */}
                    <section className="space-y-2">
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                            <Clock size={14} aria-hidden="true" /> Recorded & Scheduled Times
                        </p>
                        <div className="grid grid-cols-2 gap-3 rounded-xl border border-[hsl(var(--border))] p-3.5 bg-[hsl(var(--card))]">
                            <Field label="Rostered In">{formatStoredTime(ts.rostered_start)}</Field>
                            <Field label="Rostered Out">{formatStoredTime(ts.rostered_end)}</Field>
                            <Field label="Actual In">{formatStoredTime(ts.actual_start)}</Field>
                            <Field label="Actual Out">{formatStoredTime(ts.actual_end)}</Field>
                        </div>
                    </section>

                    {/* Pay & Wage Section */}
                    <section className="space-y-2">
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                            <CalendarDays size={14} aria-hidden="true" /> Earnings & Superannuation
                        </p>
                        <div className={cn(
                            "grid grid-cols-2 gap-3 rounded-xl border border-[hsl(var(--border))] p-3.5 bg-[hsl(var(--card))]",
                            superRate != null && "grid-cols-3"
                        )}>
                            <Field label="Hourly Rate">
                                {payHidden ? "—" : `$${Number(ts.hourly_rate ?? 0).toFixed(2)}`}
                            </Field>
                            <Field label="Gross Pay">
                                {payHidden
                                    ? <span title="Not visible to your role">—</span>
                                    : `$${Number(ts.gross_pay).toFixed(2)}`}
                            </Field>
                            {superRate != null && (
                                <Field label={`Super (${superRate}%)`}>
                                    {payHidden
                                        ? <span title="Not visible to your role">—</span>
                                        : `$${calculateSuper(Number(ts.gross_pay), superRate).toFixed(2)}`}
                                </Field>
                            )}
                        </div>
                    </section>

                    {/* Notes Section - Editable */}
                    <section className="space-y-2">
                        <div className="flex items-center justify-between">
                            <p className="flex items-center gap-1.5 text-xs font-semibold text-[hsl(var(--muted-foreground))]">
                                <StickyNote size={14} aria-hidden="true" /> Notes & Reason for Edit
                            </p>
                            {hasUnsavedNote && (onSaveNotes || onSaveHours) && !isApproved && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={handleSaveChanges}
                                    disabled={isSaving}
                                    className="h-6 text-[10px] px-2 gap-1 border-[hsl(var(--brand))]/40 text-[hsl(var(--brand))] font-bold hover:bg-[hsl(var(--brand-light))]/30"
                                >
                                    <Save size={11} /> {isSaving ? "Saving..." : "Save Note"}
                                </Button>
                            )}
                        </div>
                        {!isApproved ? (
                            <textarea
                                value={editableNotes}
                                onChange={handleNoteChange}
                                placeholder="Add notes or reason for edit (e.g., 'Matched with roster — employee forgot to clock out')..."
                                rows={3}
                                className="w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3 text-xs text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))]/40 focus:border-[hsl(var(--brand))] focus:ring-1 focus:ring-[hsl(var(--brand))] transition-all resize-none outline-none leading-relaxed"
                            />
                        ) : (
                            <p className="rounded-xl border border-[hsl(var(--border))] p-3 text-sm bg-[hsl(var(--muted))]/10 text-[hsl(var(--foreground))]">
                                {editableNotes || "No notes"}
                            </p>
                        )}
                    </section>

                    {/* Approval timestamp if already approved */}
                    {ts.approved_at && ts.status === "approved" && (
                        <div className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))] pt-2">
                            <ShieldCheck size={14} className="text-emerald-500" />
                            <span>
                                Approved on {formatCalendarDate(String(ts.approved_at).slice(0, 10), {
                                    day: "numeric", month: "short", year: "numeric",
                                })}
                            </span>
                        </div>
                    )}

                    {/* System / Audit Information */}
                    <section className="space-y-1.5 pt-2 border-t border-[hsl(var(--border))] text-[11px] text-[hsl(var(--muted-foreground))]">
                        <div className="flex justify-between">
                            <span>Timesheet ID:</span>
                            <span className="font-mono text-[10px] text-[hsl(var(--foreground))]">{ts.timesheet_id}</span>
                        </div>
                        {ts.approved_at && (
                            <div className="flex justify-between">
                                <span>Approved At:</span>
                                <span>{new Date(ts.approved_at).toLocaleString()}</span>
                            </div>
                        )}
                    </section>
                </div>

                {/* Drawer Footer Actions (1-Click UX) */}
                <div className="p-4 px-5 sm:px-6 border-t border-[hsl(var(--border))] bg-[hsl(var(--card))] flex flex-col gap-2.5 shrink-0">
                    {/* Unsaved Staged Changes Indicator — warm, soothing amber notice */}
                    {hasUnsavedChanges && (
                        <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/60 text-amber-950 dark:text-amber-200 text-xs font-medium animate-in fade-in slide-in-from-bottom-1">
                            <span className="h-2 w-2 rounded-full bg-amber-500 animate-pulse shrink-0" />
                            <span className="truncate">
                                {isStagedMatch ? "Matched to roster (unsaved). Click Save Changes or Approve." : "Unsaved edits. Click Save Changes or Approve."}
                            </span>
                        </div>
                    )}

                    {canReopen && (
                        <div className="w-full flex justify-between items-center">
                            <span className="text-xs text-[hsl(var(--muted-foreground))] flex items-center gap-1.5">
                                <CheckCircle size={14} className="text-[hsl(var(--success))]" /> Approved Record
                            </span>
                            <Button
                                variant="outline"
                                onClick={() => setPendingDecision({
                                    action: { kind: "reopen", ts },
                                    run: () => onUnapprove!(ts),
                                })}
                                className="h-9 gap-1.5 text-xs text-[hsl(var(--muted-foreground))]"
                                title="Return this timesheet to pending so it can be edited"
                            >
                                <Unlock size={14} aria-hidden="true" /> Reopen
                            </Button>
                        </div>
                    )}

                    {canDecide && (
                        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                            {/* Match with Roster Button */}
                            {rostered > 0 && (
                                <Button
                                    variant="outline"
                                    disabled={isAlreadyMatched}
                                    onClick={handleMatchRoster}
                                    className={cn(
                                        "h-9 px-3 gap-1.5 text-xs font-bold transition-all shrink-0",
                                        isAlreadyMatched
                                            ? "opacity-75 cursor-not-allowed bg-emerald-50/60 border-emerald-200 text-emerald-800 hover:bg-emerald-50/60 shadow-none"
                                            : isStagedMatch
                                                ? "border-emerald-300 bg-emerald-50/70 text-emerald-800"
                                                : "border-[hsl(var(--brand))]/40 text-[hsl(var(--brand))] hover:bg-[hsl(var(--brand-light))]/30"
                                    )}
                                    title={
                                        isAlreadyMatched
                                            ? matchInfo.isManual
                                                ? `Manually matched with the roster by ${matchInfo.matchedBy}`
                                                : "Auto matched with the roster"
                                            : isStagedMatch
                                                ? "Matched to roster. Click Save Changes to save."
                                                : "Quickly set worked hours to match the rostered shift"
                                    }
                                >
                                    {isAlreadyMatched ? (
                                        <>
                                            <Check size={14} className="text-emerald-600" />
                                            {matchInfo.isManual ? "Manually Matched" : "Auto Matched"}
                                        </>
                                    ) : isStagedMatch ? (
                                        <>
                                            <Check size={14} className="text-emerald-600" />
                                            Matched to Roster
                                        </>
                                    ) : (
                                        <>
                                            <RefreshCw size={14} aria-hidden="true" /> Match with Roster
                                        </>
                                    )}
                                </Button>
                            )}

                            <div className="flex items-center gap-2 ml-auto shrink-0">
                                {/* Save Changes Button — high-visibility crisp white text on royal blue */}
                                {hasUnsavedChanges && (
                                    <Button
                                        type="button"
                                        onClick={handleSaveChanges}
                                        disabled={isSaving}
                                        className="h-9 px-3 sm:px-3.5 gap-1.5 text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white shadow-sm shrink-0 transition-all active:scale-98 cursor-pointer"
                                    >
                                        <Save size={14} className="text-white shrink-0" aria-hidden="true" />
                                        <span className="text-white font-bold">{isSaving ? "Saving..." : "Save Changes"}</span>
                                    </Button>
                                )}

                                {/* 1-Click Reject */}
                                {onReject && (
                                    <Button
                                        variant="outline"
                                        onClick={() => {
                                            const notes = editableNotes;
                                            setPendingDecision({
                                                action: { kind: "reject", ts },
                                                run: () => onReject(ts, notes),
                                            });
                                        }}
                                        className="h-9 px-3 sm:px-3.5 gap-1.5 border-[hsl(var(--danger))]/40 text-[hsl(var(--danger-fg))] hover:bg-rose-50 text-xs font-semibold shrink-0"
                                    >
                                        <XCircle size={14} aria-hidden="true" /> Reject
                                    </Button>
                                )}

                                {/* 1-Click Approve */}
                                {onApprove && (
                                    <Button
                                        variant="success"
                                        onClick={() => {
                                            const notes = editableNotes;
                                            const hours = hasUnsavedHours ? parsedHours : undefined;
                                            setPendingDecision({
                                                // Edited hours are what gets approved, so they are what
                                                // the confirm shows; the stored gross no longer matches
                                                // them, so it is left out rather than shown wrong.
                                                action: {
                                                    kind: "approve",
                                                    ts: hours === undefined ? ts : { ...ts, actual_hours: hours, gross_pay: null },
                                                },
                                                run: () => onApprove(ts, notes, hours),
                                            });
                                        }}
                                        className="h-9 px-3.5 sm:px-4 gap-1.5 text-xs font-bold shadow-sm shrink-0"
                                    >
                                        <CheckCircle size={14} aria-hidden="true" /> Approve
                                    </Button>
                                )}
                            </div>
                        </div>
                    )}

                    {!canDecide && !canReopen && (
                        <div className="w-full flex justify-end">
                            <Button variant="outline" onClick={onClose} className="h-9 px-4">
                                Close
                            </Button>
                        </div>
                    )}
                </div>
            </div>

            <TimesheetConfirm
                action={pendingDecision?.action ?? null}
                onCancel={() => setPendingDecision(null)}
                onConfirm={() => {
                    const decision = pendingDecision;
                    setPendingDecision(null);
                    decision?.run();
                }}
            />
        </>
    );
}
