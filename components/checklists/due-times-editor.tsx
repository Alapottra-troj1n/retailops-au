"use client";

import * as React from "react";
import { Clock, Info, Plus, X } from "lucide-react";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { NewFeatureBadge } from "@/components/sales-entry/sales-entry-badges";
import { cn } from "@/lib/utils";
import {
    EARLY_OPEN_MINUTES,
    LATE_REASON_AFTER_MINUTES,
    MAX_DUE_TIMES,
    OVERDUE_GRACE_MINUTES,
    REMIND_EVERY_DEFAULT_MINUTES,
    describeDueTime,
    parseDueTimes,
    type DueTime,
} from "@/lib/scheduled-tasks";

/* ============================================
   Due times on a template task (migration 069, Task_Scheduling_Plan.md
   phase 2) — one editor for the owner and manager Task Management pages and
   the Add task dialog.

   "Start of day" and any clock times (12:00, 16:00, ...). A task with due
   times becomes a shared check: done once for the shop by whoever is on
   shift at that time, with reminders until it is done.
   ============================================ */

const REMIND_OPTIONS = [5, 10, 15, 20, 30, 45, 60, 90, 120];

/** The rules, in one sentence each, under the editor. */
function RulesNote({ required }: { required?: boolean }) {
    return (
        <div className="flex gap-2 rounded-xl bg-[hsl(var(--info-light))] p-3 text-xs leading-relaxed text-[hsl(var(--info-fg))]">
            <Info size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div className="space-y-1">
                <p>Done <strong>once for the shop</strong> by whoever is on shift at that time; it appears on every shift working then.</p>
                <p>It can be ticked from {EARLY_OPEN_MINUTES} minutes before, and is overdue {OVERDUE_GRACE_MINUTES} minutes after. Ticked more than {LATE_REASON_AFTER_MINUTES / 60} hour late needs a reason.</p>
                <p>{required
                    ? "Required: once overdue, nobody on shift can clock out until someone does it (or marks it not done with a reason)."
                    : "Optional: reminders only, it never stops anyone clocking out. Turn on Required to block clock-out once overdue."}</p>
            </div>
        </div>
    );
}

/** Controlled editor: the due times and how often to remind. */
export function DueTimesFields({
    value,
    onChange,
    remindEvery,
    onRemindEveryChange,
    required,
    idPrefix = "due",
}: {
    value: DueTime[];
    onChange: (next: DueTime[]) => void;
    remindEvery: number;
    onRemindEveryChange: (next: number) => void;
    required?: boolean;
    idPrefix?: string;
}) {
    const [time, setTime] = React.useState("12:00");
    const hasStart = value.some((d) => d.type === "shift_start");
    const full = value.length >= MAX_DUE_TIMES;

    const set = (next: DueTime[]) => onChange(parseDueTimes(next));
    const addTime = () => {
        if (!/^\d{2}:\d{2}$/.test(time) || full) return;
        set([...value, { type: "clock", time }]);
    };

    return (
        <div className="space-y-3">
            {value.length > 0 ? (
                <ul className="flex flex-wrap gap-1.5" aria-label="Due times">
                    {value.map((d) => (
                        <li key={d.type === "clock" ? d.time : "start"}
                            className="inline-flex h-8 items-center gap-1 rounded-full border border-[hsl(var(--brand))]/30 bg-[hsl(var(--brand))]/10 pl-2.5 pr-1 text-xs font-semibold text-[hsl(var(--brand))]">
                            <Clock size={12} aria-hidden="true" />
                            {describeDueTime(d)}
                            <button
                                type="button"
                                onClick={() => set(value.filter((x) => x !== d))}
                                aria-label={`Remove ${describeDueTime(d)}`}
                                className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-[hsl(var(--brand))]/20"
                            >
                                <X size={12} aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="text-xs text-[hsl(var(--muted-foreground))]">No due time: it can be done any time during the shift, as now.</p>
            )}

            <div className="flex flex-wrap items-center gap-2">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-10 sm:h-9"
                    disabled={hasStart || full}
                    onClick={() => set([...value, { type: "shift_start" }])}
                >
                    <Plus size={14} aria-hidden="true" /> Start of day
                </Button>
                <div className="flex items-center gap-1.5">
                    <label htmlFor={`${idPrefix}-time`} className="sr-only">Time</label>
                    <input
                        id={`${idPrefix}-time`}
                        type="time"
                        value={time}
                        onChange={(e) => setTime(e.target.value)}
                        className="h-10 rounded-lg border border-[hsl(var(--input))] bg-transparent px-2 text-sm sm:h-9"
                    />
                    <Button type="button" variant="outline" size="sm" className="h-10 sm:h-9" disabled={full} onClick={addTime}>
                        <Plus size={14} aria-hidden="true" /> Add time
                    </Button>
                </div>
            </div>
            <p className="text-[11px] text-[hsl(var(--muted-foreground))]">“Start of day” is due when the day&apos;s first shift starts, and only the people on at that time get it.</p>

            {value.length > 0 && (
                <>
                    <div className="flex items-center gap-2">
                        <label htmlFor={`${idPrefix}-remind`} className="shrink-0 whitespace-nowrap text-sm font-medium text-[hsl(var(--foreground))]">Remind every</label>
                        {/* NativeSelect fills its parent: this box sets its width. */}
                        <div className="w-28 shrink-0">
                            <NativeSelect
                                id={`${idPrefix}-remind`}
                                value={String(remindEvery)}
                                onChange={(e) => onRemindEveryChange(Number(e.target.value))}
                            >
                                {REMIND_OPTIONS.map((m) => <option key={m} value={m}>{m} min</option>)}
                            </NativeSelect>
                        </div>
                        <span className="whitespace-nowrap text-xs text-[hsl(var(--muted-foreground))]">until it&apos;s done</span>
                    </div>
                    <RulesNote required={required} />
                </>
            )}
        </div>
    );
}

/** "Due time" chip on a task row in Task Management; opens the editor. */
export function TaskDueTimesChip({
    item,
    onSave,
    saving,
}: {
    item: { task_text?: string; due_times?: unknown; remind_every_minutes?: number | null; is_required?: boolean };
    onSave: (fields: { due_times: DueTime[] | null; remind_every_minutes: number }) => void;
    saving?: boolean;
}) {
    const current = parseDueTimes(item.due_times);
    const [open, setOpen] = React.useState(false);
    const [draft, setDraft] = React.useState<DueTime[]>(current);
    const [remind, setRemind] = React.useState(item.remind_every_minutes ?? REMIND_EVERY_DEFAULT_MINUTES);

    const openEditor = () => {
        setDraft(parseDueTimes(item.due_times));
        setRemind(item.remind_every_minutes ?? REMIND_EVERY_DEFAULT_MINUTES);
        setOpen(true);
    };

    return (
        <>
            <button
                type="button"
                onClick={openEditor}
                className={cn(
                    "h-6.5 sm:h-7 px-2 sm:px-2.5 rounded-lg text-[10.5px] sm:text-[11px] font-bold flex items-center gap-1 transition-all select-none active:scale-95",
                    current.length
                        ? "bg-[hsl(var(--brand))]/15 text-[hsl(var(--brand))] border border-[hsl(var(--brand))]/30 shadow-xs"
                        : "bg-[hsl(var(--muted))]/40 text-slate-400 border border-transparent hover:border-slate-300 hover:text-slate-600"
                )}
                title={current.length ? "Change when this is due" : "Set a time this must be done by"}
            >
                <Clock size={12} className={current.length ? "" : "opacity-60"} aria-hidden="true" />
                <span>{current.length ? current.map((d) => describeDueTime(d)).join(", ") : "Due time"}</span>
                {!current.length && <NewFeatureBadge feature="timed_tasks" />}
            </button>

            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent variant="sheet" className="sm:max-w-md">
                    <DialogHeader className="space-y-1 border-b border-[hsl(var(--border))] text-left">
                        <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
                            <Clock size={18} className="text-[hsl(var(--brand))]" aria-hidden="true" /> Due times <NewFeatureBadge feature="timed_tasks" />
                        </DialogTitle>
                        <DialogDescription className="text-sm">{item.task_text ? <>When <strong>{item.task_text}</strong> must be done each day.</> : "When this task must be done each day."}</DialogDescription>
                    </DialogHeader>
                    <DialogBody className="py-4">
                        <DueTimesFields value={draft} onChange={setDraft} remindEvery={remind} onRemindEveryChange={setRemind} required={item.is_required} idPrefix="row-due" />
                    </DialogBody>
                    <DialogFooter className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
                        <Button variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={() => setOpen(false)}>Cancel</Button>
                        <Button
                            className="h-11 w-full sm:h-10 sm:w-auto"
                            loading={saving}
                            onClick={() => { onSave({ due_times: draft.length ? draft : null, remind_every_minutes: remind }); setOpen(false); }}
                        >
                            Save
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
