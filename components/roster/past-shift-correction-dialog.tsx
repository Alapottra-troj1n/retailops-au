"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, History } from "lucide-react";
import { apiGet, apiPost, apiPut } from "@/lib/api-client";
import { businessNow, buildShiftTimes, localDateOf, normalizeLocalTimestamp } from "@/lib/business-time";
import { useBusinessTimezone } from "@/lib/timezone-context";
import {
    CORRECTION_REASON_MAX,
    CORRECTION_REASON_MIN,
    correctionDateLabel,
    type CorrectionPolicy,
} from "@/lib/past-shift-correction";
import { calculateShiftDuration, formatDurationHours } from "@/lib/shift-utils";
import { isConflictResponse, type ShiftConflict } from "@/components/roster/shift-conflict-dialog";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { TimeSearchPicker } from "@/components/ui/time-field";
import {
    Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";

/**
 * Whether the signed-in person may correct past shifts, and how far back.
 * Only asked when `enabled` — supervisors and read-only viewers never call it.
 */
export function usePastShiftCorrectionPolicy(enabled: boolean) {
    return useQuery({
        queryKey: ["shift-correction-policy"],
        queryFn: () => apiGet<CorrectionPolicy>("/shift/correction-policy"),
        enabled,
        staleTime: 60_000,
    });
}

interface PersonOption {
    employee_id: string;
    first_name?: string | null;
    last_name?: string | null;
}

interface ShiftToCorrect {
    shift_id: string;
    employee_id: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
    shift_type?: string | null;
}

/** Values already typed into the roster dialog, carried into the correction. */
interface CorrectionDraft {
    employeeId?: string | null;
    date?: string;
    start?: string;
    end?: string;
    shiftType?: string | null;
}

export type PastShiftCorrectionTarget =
    | { kind: "edit"; shift: ShiftToCorrect; draft?: CorrectionDraft }
    | { kind: "create"; date: string; employeeId?: string | null; start?: string; end?: string; shiftType?: string | null };

interface PastShiftCorrectionDialogProps {
    target: PastShiftCorrectionTarget | null;
    onClose: () => void;
    policy: CorrectionPolicy | undefined;
    employees: PersonOption[];
    shiftTypes: string[];
    /** "YYYY-MM-DD" by the business's clock — the latest date offered. */
    today: string;
    /** Called after a successful save, e.g. to close the edit dialog behind. */
    onSaved?: () => void;
}

const hm = (value: string | null | undefined, fallback: string) =>
    value ? normalizeLocalTimestamp(value).slice(11, 16) : fallback;

function personName(p: PersonOption | undefined): string {
    if (!p) return "";
    return `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim();
}

/**
 * Correct a shift that has already happened, or add one someone worked
 * without being rostered. The rules are enforced by the shift API
 * (lib/past-shift-correction.ts); this only collects what it needs and says
 * plainly what will happen.
 *
 * Mounted with a `key` per target by the caller, so every open starts from
 * the shift's own values.
 */
export function PastShiftCorrectionDialog(props: PastShiftCorrectionDialogProps) {
    const { target } = props;
    return (
        <Dialog open={!!target} onOpenChange={(open) => { if (!open) props.onClose(); }}>
            {target && <CorrectionForm key={target.kind === "edit" ? target.shift.shift_id : `new-${target.date}`} {...props} target={target} />}
        </Dialog>
    );
}

function CorrectionForm({
    target,
    onClose,
    policy,
    employees,
    shiftTypes,
    today,
    onSaved,
}: PastShiftCorrectionDialogProps & { target: PastShiftCorrectionTarget }) {
    const queryClient = useQueryClient();
    const { businessTimezone } = useBusinessTimezone();
    const isEdit = target.kind === "edit";
    const original = isEdit ? target.shift : null;
    const draft = isEdit ? target.draft : undefined;

    const [employeeId, setEmployeeId] = useState<string>(
        (isEdit ? draft?.employeeId ?? original!.employee_id : target.employeeId) ?? ""
    );
    const [date, setDate] = useState<string>(isEdit ? draft?.date ?? localDateOf(original!.shift_date) : target.date);
    const [start, setStart] = useState<string>(isEdit ? draft?.start ?? hm(original!.start_time, "09:00") : target.start ?? "09:00");
    const [end, setEnd] = useState<string>(isEdit ? draft?.end ?? hm(original!.end_time, "17:00") : target.end ?? "17:00");
    const [shiftType, setShiftType] = useState<string>(
        ((isEdit ? draft?.shiftType ?? original!.shift_type : target.shiftType) ?? shiftTypes[0] ?? "day").toLowerCase()
    );
    const [reason, setReason] = useState("");
    const [conflict, setConflict] = useState<ShiftConflict | null>(null);
    const [saving, setSaving] = useState(false);

    const windowStart = policy?.window_start ?? today;
    const trimmedReason = reason.trim();
    const typeOptions = Array.from(new Set([...shiftTypes.map((t) => t.toLowerCase()), shiftType])).filter(Boolean);
    const employeeOptions = employees.some((e) => e.employee_id === employeeId) || !employeeId
        ? employees
        : [...employees, { employee_id: employeeId, first_name: "Former", last_name: "employee" }];

    let problem: string | null = null;
    if (!employeeId) problem = "Choose who worked this shift.";
    else if (!date) problem = "Choose the date of the shift.";
    else if (date < windowStart) problem = `Shifts before ${correctionDateLabel(windowStart)} can no longer be corrected.`;
    else if (date > today) problem = "This is for shifts that already happened. Use the roster for future shifts.";
    else if (start === end) problem = "Start and end time can't be the same.";
    // Adding: only a shift that has already started is a correction. One later
    // today is ordinary rostering, and the API would save it as a plain draft.
    else if (!isEdit && buildShiftTimes(date, start, end).start_time >= businessNow(businessTimezone)) {
        problem = "This shift hasn't started yet. Add it on the roster instead.";
    }
    else if (trimmedReason.length < CORRECTION_REASON_MIN) problem = "Add a reason for the correction.";

    const save = async (force = false) => {
        if (problem) return;
        setSaving(true);
        try {
            const times = buildShiftTimes(date, start, end);
            const payload: Record<string, unknown> = {
                employee_id: employeeId,
                shift_date: date,
                start_time: times.start_time,
                end_time: times.end_time,
                shift_type: shiftType,
                correction: { reason: trimmedReason },
            };
            if (force) payload.force = true;

            let res: unknown;
            if (isEdit) {
                // A past shift that happened counts, so it is saved published.
                res = await apiPut(`/shift/${original!.shift_id}`, { ...payload, shift_status: "published" });
            } else {
                res = await apiPost("/shift", payload);
            }

            if (isConflictResponse(res)) {
                setConflict(res.conflict ?? null);
                return;
            }

            const note = (res as { correction?: { note?: string } } | null)?.correction?.note;
            toast.success(isEdit ? "Past shift corrected" : "Past shift added", { description: note });
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["rosters"] });
            queryClient.invalidateQueries({ queryKey: ["timesheets"] });
            onSaved?.();
            onClose();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "Could not save the correction.");
        } finally {
            setSaving(false);
        }
    };

    const conflictName = personName(employees.find((e) => e.employee_id === employeeId));

    return (
        <DialogContent className="max-w-lg">
            <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-amber-100 dark:bg-amber-900/40">
                        <History size={16} className="text-amber-600 dark:text-amber-400" />
                    </span>
                    {isEdit ? "Correct past shift" : "Add past shift"}
                </DialogTitle>
                <DialogDescription className="pt-1">
                    {isEdit
                        ? "Record what actually happened, such as a swap agreed on the day or times that were wrong."
                        : "Record a shift someone worked that was not on the roster."}
                </DialogDescription>
            </DialogHeader>

            <DialogBody className="space-y-4">
                <div className="space-y-1.5">
                    <label htmlFor="correction-employee" className="text-xs font-semibold text-[hsl(var(--muted-foreground))]">Who worked it</label>
                    <NativeSelect id="correction-employee" value={employeeId} onChange={(e) => { setEmployeeId(e.target.value); setConflict(null); }}>
                        <option value="">Select a person</option>
                        {employeeOptions.map((e) => (
                            <option key={e.employee_id} value={e.employee_id}>{personName(e) || "Unnamed"}</option>
                        ))}
                    </NativeSelect>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                        <label htmlFor="correction-date" className="text-xs font-semibold text-[hsl(var(--muted-foreground))]">Date</label>
                        <input
                            id="correction-date"
                            type="date"
                            value={date}
                            min={windowStart}
                            max={today}
                            onChange={(e) => { setDate(e.target.value); setConflict(null); }}
                            className="h-11 w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 text-base sm:h-9 sm:text-sm focus:border-[hsl(var(--brand))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/20"
                        />
                    </div>
                    <div className="space-y-1.5">
                        <label htmlFor="correction-type" className="text-xs font-semibold text-[hsl(var(--muted-foreground))]">Shift type</label>
                        <NativeSelect id="correction-type" value={shiftType} onChange={(e) => setShiftType(e.target.value)} className="capitalize">
                            {typeOptions.map((t) => <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>)}
                        </NativeSelect>
                    </div>
                    <div className="space-y-1.5">
                        <span className="text-xs font-semibold text-[hsl(var(--muted-foreground))]">Start</span>
                        <TimeSearchPicker id="correction-start" value={start} onChange={(v) => { setStart(v); setConflict(null); }} />
                    </div>
                    <div className="space-y-1.5">
                        <span className="text-xs font-semibold text-[hsl(var(--muted-foreground))]">End</span>
                        <TimeSearchPicker id="correction-end" value={end} onChange={(v) => { setEnd(v); setConflict(null); }} />
                    </div>
                </div>
                {start !== end && (
                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        {formatDurationHours(calculateShiftDuration(start, end))}
                        {end < start ? ", ending the next day" : ""}
                    </p>
                )}

                <div className="space-y-1.5">
                    <label htmlFor="correction-reason" className="text-xs font-semibold text-[hsl(var(--muted-foreground))]">Reason</label>
                    <textarea
                        id="correction-reason"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        maxLength={CORRECTION_REASON_MAX}
                        rows={3}
                        placeholder="e.g. Sam and Alex swapped on the day"
                        className="w-full resize-none rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2 text-base sm:text-sm focus:border-[hsl(var(--brand))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/20"
                    />
                </div>

                <div className="flex items-start gap-2 rounded-lg bg-amber-100/70 p-3 text-xs text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                    <span>
                        This is saved to the audit log with your reason. Pending timesheets for the day are updated
                        to match, and the people involved get a notice. Approved or paid timesheets are never changed.
                        {policy?.window_start && ` Corrections reach back to ${correctionDateLabel(policy.window_start)}.`}
                    </span>
                </div>

                {conflict && (
                    <div className="rounded-lg border border-[hsl(var(--danger))]/30 bg-[hsl(var(--danger))]/5 p-3 text-xs text-[hsl(var(--foreground))]">
                        {conflictName || "This person"} already has a shift that overlaps
                        {conflict.start_time && conflict.end_time ? ` (${hm(conflict.start_time, "")}–${hm(conflict.end_time, "")})` : ""}.
                        Save anyway if both are right.
                    </div>
                )}
            </DialogBody>

            <DialogFooter className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-[hsl(var(--muted-foreground))] sm:max-w-[55%]">{problem ?? ""}</p>
                <div className="flex flex-col-reverse gap-2 sm:flex-row">
                    <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
                    <Button
                        onClick={() => save(!!conflict)}
                        loading={saving}
                        disabled={!!problem || saving}
                        className="bg-amber-500 hover:bg-amber-600 text-white border-0"
                        id="save-past-shift-correction-btn"
                    >
                        {conflict ? "Save anyway" : isEdit ? "Save correction" : "Add shift"}
                    </Button>
                </div>
            </DialogFooter>
        </DialogContent>
    );
}

/**
 * Shown at the top of the roster's shift dialog when the shift has ended.
 *
 * An ended shift's fields are locked, and the way to change it used to be a
 * small footer button that was easy to miss — and hidden without a word when
 * the shift was outside the correction window. This says plainly either how
 * to correct it, or why it cannot be.
 */
export function PastShiftNotice({
    shift,
    policy,
    nowLocal,
    hidden,
    policyFailed,
    onCorrect,
}: {
    shift: ShiftToCorrect | null | undefined;
    policy: CorrectionPolicy | undefined;
    nowLocal: string;
    /** Read-only viewers (supervisors) are not offered anything. */
    hidden?: boolean;
    /** The permission check itself failed to load. */
    policyFailed?: boolean;
    onCorrect: () => void;
}) {
    if (hidden || !shift?.end_time) return null;
    if (normalizeLocalTimestamp(shift.end_time) > normalizeLocalTimestamp(nowLocal)) return null;

    const date = localDateOf(shift.shift_date);
    let blocked: string | null = null;
    if (!policy) {
        blocked = null;
    } else if (!policy.allowed) {
        blocked = "Only the owner, or a manager the owner has allowed, can correct past shifts.";
    } else if (date < policy.window_start) {
        blocked = policy.last_payroll_end && date <= policy.last_payroll_end
            ? "Its pay period has already been approved or paid, so it can no longer be corrected."
            : `Shifts can only be corrected up to ${policy.lookback_days} days back.`;
    }

    return (
        <div className="flex flex-col gap-3 rounded-xl border-2 border-amber-400 bg-amber-100 p-3.5 text-sm font-medium text-amber-950 shadow-sm sm:flex-row sm:items-center sm:justify-between dark:border-amber-500 dark:bg-amber-950 dark:text-amber-50">
            <div className="flex items-start gap-2">
                <History size={18} className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-300" />
                <span className="leading-snug">
                    <span className="font-bold">This shift has ended.</span>{" "}
                    {!policy
                        ? policyFailed
                            ? "Could not check whether it can be corrected. Refresh the page to try again."
                            : "Checking whether it can be corrected…"
                        : blocked ?? "To change who worked it or its times, correct it with a reason."}
                </span>
            </div>
            {policy && !blocked && (
                <Button
                    onClick={onCorrect}
                    className="h-11 sm:h-10 w-full sm:w-auto shrink-0 rounded-xl border-0 bg-amber-600 font-semibold text-white shadow-sm hover:bg-amber-700 dark:bg-amber-500 dark:text-amber-950 dark:hover:bg-amber-400"
                    id="open-past-shift-correction-btn"
                >
                    <History size={16} className="mr-2" /> Correct this shift
                </Button>
            )}
        </div>
    );
}
