"use client";

import React from "react";
import { format, parseISO } from "date-fns";
import { CalendarDays, ChevronLeft, ChevronRight, ChevronUp, Copy, Info, Settings2 } from "lucide-react";

import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    DialogFooter, Button, Label, NativeSelect, sheetHeaderClass,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import { addDaysISO } from "@/lib/shift-dnd";
import { businessToday } from "@/lib/business-time";
import { employeeName } from "@/lib/roster-view";
import { useBusinessTimezone } from "@/lib/timezone-context";

type RosterPeriod = "weekly" | "fortnightly" | "monthly";

interface EmployeeOption {
    employee_id: string;
    first_name?: string;
    last_name?: string;
}

interface SelectedShift {
    shift_id: string;
    shift_date: string;
    employee_id?: string | null;
}

interface PeriodOption {
    label: string;
    start: string; // YYYY-MM-DD
    end: string;
    offset: number;
}

interface CopySelectedDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    shifts: SelectedShift[];
    employees: EmployeeOption[];
    /** The roster's period options (same list the Duplicate dialog uses). */
    periods: PeriodOption[];
    /** Offset of the period currently on screen (the selected shifts live in it). */
    currentOffset: number;
    rosterPeriod: RosterPeriod;
    busy?: boolean;
    onConfirm: (opts: { target_start: string; employee_id: string | null }) => void;
}

const dateOf = (s: SelectedShift) => s.shift_date?.split("T")[0] ?? s.shift_date;
const pretty = (iso: string) => format(parseISO(iso), "EEE d MMM");
const daysBetween = (from: string, to: string) =>
    Math.round((new Date(to + "T00:00:00Z").getTime() - new Date(from + "T00:00:00Z").getTime()) / 86_400_000);

const PERIOD_NOUN: Record<RosterPeriod, string> = { weekly: "Week", fortnightly: "Fortnight", monthly: "Month" };

/**
 * "Copy selected shifts" — same shape as the Duplicate Roster dialog:
 * Quick Copy (next / previous period) or Advanced (any period, plus who the
 * copies go to). Every copy moves by the distance between the current period
 * and the chosen one, so shifts keep their weekday (or day of month) and times.
 */
export function CopySelectedDialog({
    open, onOpenChange, shifts, employees, periods = [], currentOffset, rosterPeriod, busy, onConfirm,
}: CopySelectedDialogProps) {
    const dates = React.useMemo(() => shifts.map(dateOf).sort(), [shifts]);
    const earliest = dates[0];
    const latest = dates[dates.length - 1];
    const spanDays = earliest && latest ? daysBetween(earliest, latest) : 0;

    const [advanced, setAdvanced] = React.useState(false);
    const [targetOffset, setTargetOffset] = React.useState(currentOffset + 1);
    const [employeeId, setEmployeeId] = React.useState("");

    React.useEffect(() => {
        if (!open) return;
        setAdvanced(false);
        setTargetOffset(currentOffset + 1);
        setEmployeeId("");
    }, [open, currentOffset]);

    const currentPeriod = periods.find(p => p.offset === currentOffset);
    const periodStart = (offset: number) => periods.find(p => p.offset === offset)?.start;

    /** Where the earliest selected shift lands if the copies move to `offset`'s period. */
    const targetStartFor = (offset: number): string | null => {
        const from = currentPeriod?.start;
        const to = periodStart(offset);
        if (!earliest || !from || !to) return null;
        return addDaysISO(earliest, daysBetween(from, to));
    };

    // "Past" on the business's calendar, not the viewer's (ROSTER_AUDIT.md 9.11).
    const { businessTimezone } = useBusinessTimezone();
    const today = businessToday(businessTimezone);
    const targetStart = targetStartFor(targetOffset);
    const targetEnd = targetStart ? addDaysISO(targetStart, spanDays) : null;
    const inPast = !!targetStart && targetStart < today;
    const samePlace = targetOffset === currentOffset && employeeId === "";
    const canSubmit = shifts.length > 0 && !!targetStart && !inPast && !samePlace && !busy;

    const noun = PERIOD_NOUN[rosterPeriod];
    const quickOptions = [
        { offset: currentOffset + 1, label: `Next ${noun}`, icon: ChevronRight },
        { offset: currentOffset - 1, label: `Prev ${noun}`, icon: ChevronLeft },
    ];
    const employeeLabel = (e: EmployeeOption) => employeeName(e);

    return (
        <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
            <DialogContent variant="sheet" className="sm:max-w-md">
                <DialogHeader className={sheetHeaderClass}>
                    <DialogTitle className="flex items-center gap-2 text-lg font-bold text-slate-800">
                        <Copy size={18} className="text-[hsl(var(--brand))]" />
                        Copy {shifts.length} selected shift{shifts.length === 1 ? "" : "s"}
                    </DialogTitle>
                    <DialogDescription className="text-xs text-slate-500">
                        {earliest && latest && (
                            earliest === latest
                                ? <>All on <span className="font-semibold text-slate-700">{pretty(earliest)}</span>.</>
                                : <>From <span className="font-semibold text-slate-700">{pretty(earliest)}</span> to <span className="font-semibold text-slate-700">{pretty(latest)}</span>.</>
                        )}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-5">
                    <div className="flex items-center justify-between pl-1">
                        <h3 className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                            {advanced ? "Advanced" : "Quick Copy"}
                        </h3>
                        <button
                            type="button"
                            onClick={() => setAdvanced(a => !a)}
                            className="flex items-center gap-1 text-[10px] font-black uppercase tracking-widest text-[hsl(var(--brand))] hover:underline"
                        >
                            {advanced ? <ChevronUp size={12} /> : <Settings2 size={12} />}
                            {advanced ? "Simplified" : "Advanced"}
                        </button>
                    </div>

                    {!advanced ? (
                        <div className="grid grid-cols-2 gap-3">
                            {quickOptions.map((opt) => {
                                const start = targetStartFor(opt.offset);
                                const disabled = !start || start < today;
                                const active = targetOffset === opt.offset;
                                return (
                                    <button
                                        key={opt.offset}
                                        type="button"
                                        disabled={disabled}
                                        onClick={() => setTargetOffset(opt.offset)}
                                        title={disabled ? "That period is in the past" : undefined}
                                        className={cn(
                                            "group flex flex-col items-center justify-center gap-3 rounded-xl border-2 p-4 transition-all disabled:cursor-not-allowed disabled:opacity-40",
                                            active
                                                ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand))]/5 text-[hsl(var(--brand))]"
                                                : "border-slate-100 bg-white text-slate-500 hover:border-slate-200"
                                        )}
                                    >
                                        <div className={cn(
                                            "flex h-10 w-10 items-center justify-center rounded-full transition-all",
                                            active ? "bg-[hsl(var(--brand))] text-white shadow-lg shadow-[hsl(var(--brand))]/20" : "bg-slate-50 text-slate-400"
                                        )}>
                                            <opt.icon size={18} />
                                        </div>
                                        <span className="text-xs font-black uppercase tracking-wider">{opt.label}</span>
                                    </button>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="space-y-4 rounded-2xl border border-slate-100 bg-slate-50 p-4 animate-in slide-in-from-top-2 duration-300">
                            <div className="space-y-2">
                                <Label className="pl-1 text-[10px] font-black uppercase tracking-widest text-slate-400">Copy shifts to</Label>
                                <NativeSelect
                                    value={String(targetOffset)}
                                    onChange={(e) => setTargetOffset(parseInt(e.target.value, 10))}
                                    className="h-11 rounded-xl bg-white text-sm font-bold text-slate-700 sm:h-11"
                                >
                                    {periods.map((p) => {
                                        const start = targetStartFor(p.offset);
                                        const past = !start || start < today;
                                        return (
                                            <option key={p.offset} value={p.offset} disabled={past}>
                                                {p.label}{p.offset === currentOffset ? " (Current View)" : ""}{past ? " — past" : ""}
                                            </option>
                                        );
                                    })}
                                </NativeSelect>
                            </div>

                            <div className="space-y-2">
                                <Label className="pl-1 text-[10px] font-black uppercase tracking-widest text-slate-400">Assign copies to</Label>
                                <NativeSelect
                                    value={employeeId}
                                    onChange={(e) => setEmployeeId(e.target.value)}
                                    className="h-11 rounded-xl bg-white text-sm font-bold text-slate-700 sm:h-11"
                                >
                                    <option value="">Keep each shift&apos;s own employee</option>
                                    {employees.map((e) => (
                                        <option key={e.employee_id} value={e.employee_id}>{employeeLabel(e)}</option>
                                    ))}
                                </NativeSelect>
                            </div>
                        </div>
                    )}

                    {targetStart && targetEnd && !inPast && !samePlace && (
                        <p className="flex items-center gap-1.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                            <CalendarDays size={12} className="shrink-0" />
                            <span>
                                Copies land on <span className="font-semibold text-slate-700">{pretty(targetStart)}</span>
                                {spanDays > 0 && <> – <span className="font-semibold text-slate-700">{pretty(targetEnd)}</span></>}, keeping each shift&apos;s day and times.
                            </span>
                        </p>
                    )}
                    {inPast && (
                        <p className="text-[11px] font-semibold text-red-600">Shifts cannot be copied into the past.</p>
                    )}
                    {samePlace && (
                        <p className="text-[11px] font-semibold text-amber-600">
                            That is the current period. Pick another period, or another employee, so the copies don&apos;t overlap the originals.
                        </p>
                    )}

                    <div className="flex gap-2 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/30 p-3 text-[11px] leading-relaxed text-[hsl(var(--muted-foreground))]">
                        <Info size={14} className="mt-0.5 shrink-0 text-[hsl(var(--brand))]" />
                        <p>
                            Copies are created as <span className="font-semibold">drafts</span> with their checklist snapshots, so nobody is notified until you publish.
                            Any copy that would overlap an existing shift is skipped and listed afterwards; you can undo the whole copy from that summary.
                        </p>
                    </div>
                </DialogBody>

                <DialogFooter>
                    <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={() => onOpenChange(false)}
                        className="h-11 sm:h-10 w-full sm:w-auto rounded-xl"
                    >
                        Cancel
                    </Button>
                    <Button
                        type="button"
                        disabled={!canSubmit}
                        loading={busy}
                        onClick={() => targetStart && onConfirm({ target_start: targetStart, employee_id: employeeId || null })}
                        className="h-11 sm:h-10 w-full sm:w-auto rounded-xl"
                    >
                        <Copy size={14} /> Copy {shifts.length} shift{shifts.length === 1 ? "" : "s"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
