"use client";

import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { apiGet, apiPatch } from "@/lib/api-client";
import { toast } from "sonner";
import { useConfirm } from "@/components/ui/use-confirm";
import { Clock, ChevronDown, ChevronUp, CheckCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { WEEKDAY_NAMES, toDateKey, tradingDateSentence } from "@/lib/calendar-period";
import {
    ROUNDING_OPTIONS,
    MAX_GRACE_MINUTES,
    MAX_TOLERANCE_MINUTES,
    MAX_SUPER_RATE,
    TIMESHEET_SETTINGS_DEFAULTS,
    normaliseTimesheetSettings,
    roundWorkedMinutes,
    weekdayOfDateKey,
    type GenerationFrequency,
    type TimesheetSettings,
} from "@/lib/timesheet-settings";
import {
    describeSchedule,
    defaultAnchorFor,
    formatRunTime,
    nextRunDate,
    ordinal,
} from "@/lib/timesheet-schedule";

/** The fields the schedule section's own Save button writes. */
const SCHEDULE_KEYS = [
    "timesheet_auto_generate",
    "timesheet_generation_frequency",
    "timesheet_generation_day",
    "timesheet_generation_hour",
    "timesheet_generation_minute",
    "timesheet_generation_anchor",
] as const satisfies ReadonlyArray<keyof TimesheetSettings>;

/** The scheduler ticks every 15 minutes, so these are the minutes worth offering. */
const RUN_MINUTE_OPTIONS = [0, 15, 30, 45] as const;

const pickSchedule = (s: TimesheetSettings): Partial<TimesheetSettings> =>
    Object.fromEntries(SCHEDULE_KEYS.map(k => [k, s[k]]));

/* ============================================
   TimesheetSettingsCard — the owner's rules for how hours become pay

   Same collapsible shell as ManagerAttendanceSetting so the settings page
   reads as one list. Unlike the notification toggles it saves on a button,
   not per field: half the controls are numbers, and firing a PATCH on every
   keystroke of "12" would first save "1".
   ============================================ */

const QUERY_KEY = ["timesheet-settings"];

export function TimesheetSettingsCard() {
    const queryClient = useQueryClient();
    const [expanded, setExpanded] = React.useState(false);
    const [confirm, confirmDialog] = useConfirm();

    const { data: saved, isLoading } = useQuery({
        queryKey: QUERY_KEY,
        queryFn: () => apiGet<TimesheetSettings>("/business/timesheet-settings"),
    });

    /**
     * Local copy of the form, filled from the server once. Saves update it
     * explicitly below: a full save replaces it, the schedule section's own
     * save merges only its fields, so an unsaved grace period typed above is
     * not thrown away by saving the schedule.
     */
    const [draft, setDraft] = React.useState<TimesheetSettings>(TIMESHEET_SETTINGS_DEFAULTS);
    const loadedRef = React.useRef(false);
    React.useEffect(() => {
        if (saved && !loadedRef.current) {
            setDraft(normaliseTimesheetSettings(saved));
            loadedRef.current = true;
        }
    }, [saved]);

    const dirty = !!saved && JSON.stringify(normaliseTimesheetSettings(saved)) !== JSON.stringify(draft);
    const scheduleDirty = !!saved
        && JSON.stringify(pickSchedule(normaliseTimesheetSettings(saved))) !== JSON.stringify(pickSchedule(draft));

    const mutation = useMutation({
        mutationFn: ({ updates }: { updates: Partial<TimesheetSettings>; scope: "all" | "schedule" }) =>
            apiPatch<TimesheetSettings>("/business/timesheet-settings", updates),
        onSuccess: (data, { scope }) => {
            const next = normaliseTimesheetSettings(data);
            queryClient.setQueryData(QUERY_KEY, data);
            queryClient.invalidateQueries({ queryKey: QUERY_KEY });
            // The timesheet pages read the pay-week start and super rate from
            // this; make them pick the change up on their next look.
            queryClient.invalidateQueries({ queryKey: ["timesheets"] });
            setDraft(d => scope === "schedule"
                ? { ...d, ...pickSchedule(next), timesheet_generated_through: next.timesheet_generated_through }
                : next);
            toast.success(scope === "schedule" ? "Generation schedule saved" : "Timesheet settings saved");
        },
        onError: (err: Error) => toast.error(err.message || "Failed to save timesheet settings"),
    });
    const saving = (scope: "all" | "schedule") => mutation.isPending && mutation.variables?.scope === scope;

    const set = <K extends keyof TimesheetSettings>(key: K, value: TimesheetSettings[K]) =>
        setDraft(d => ({ ...d, [key]: value }));

    const handleSave = () => {
        // The last-generated marker belongs to the runner; the route refuses it.
        const updates: Partial<TimesheetSettings> = { ...draft };
        delete updates.timesheet_generated_through;
        mutation.mutate({ updates, scope: "all" });
    };

    const handleSaveSchedule = () => mutation.mutate({ updates: pickSchedule(draft), scope: "schedule" });

    /* ── Generation schedule ──────────────────────────────── */

    // Browser-local today, for the "next run" preview and the fortnightly
    // anchor default. A preview only: the run itself is timed by the business
    // timezone on the server.
    const today = toDateKey(new Date());

    /**
     * Changing the frequency re-fits the day to its new meaning (a weekday for
     * weekly and fortnightly, a day of the month for monthly) and gives a
     * fortnightly schedule a first run date to count from.
     */
    const setFrequency = (frequency: GenerationFrequency) =>
        setDraft(d => {
            let day = d.timesheet_generation_day;
            if (frequency === "monthly" && (day < 1 || day > 28)) day = 1;
            if ((frequency === "weekly" || frequency === "fortnightly") && day > 6) day = 1;
            const keepAnchor = d.timesheet_generation_anchor && weekdayOfDateKey(d.timesheet_generation_anchor) === day;
            return {
                ...d,
                timesheet_generation_frequency: frequency,
                timesheet_generation_day: day,
                timesheet_generation_anchor: frequency === "fortnightly"
                    ? (keepAnchor ? d.timesheet_generation_anchor : defaultAnchorFor(day, today))
                    : null,
            };
        });

    const setDay = (day: number) =>
        setDraft(d => ({
            ...d,
            timesheet_generation_day: day,
            timesheet_generation_anchor: d.timesheet_generation_frequency === "fortnightly"
                ? defaultAnchorFor(day, today)
                : d.timesheet_generation_anchor,
        }));

    const nextRun = React.useMemo(
        () => (draft.timesheet_auto_generate ? nextRunDate(draft, today, new Date().getHours() * 60 + new Date().getMinutes()) : null),
        [draft, today]
    );

    const frequency = draft.timesheet_generation_frequency;
    const weekdayDriven = frequency === "weekly" || frequency === "fortnightly";

    /** A worked example, so "round up to 10 minutes" is seen, not imagined. */
    const example = React.useMemo(() => {
        const inc = draft.timesheet_rounding_minutes;
        if (inc <= 0) return "Worked time is recorded to the minute.";
        const sample = 7 * 60 + 5;
        const out = roundWorkedMinutes(sample, inc, draft.timesheet_rounding_mode);
        const fmt = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
        return `${fmt(sample)} worked is paid as ${fmt(out)}.`;
    }, [draft.timesheet_rounding_minutes, draft.timesheet_rounding_mode]);

    return (
        <Card className="animate-in fade-in duration-200">
            <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                aria-expanded={expanded}
                className={cn(
                    "w-full p-6 flex items-center justify-between hover:bg-[hsl(var(--muted))]/10 transition-colors text-left",
                    expanded ? "rounded-t-xl border-b border-[hsl(var(--border))]" : "rounded-xl"
                )}
            >
                <div className="space-y-1">
                    <CardTitle className="flex items-center gap-2 text-base font-bold">
                        <Clock size={20} /> Timesheet Rules
                    </CardTitle>
                    <CardDescription>
                        When timesheets are generated, then grace period, rounding, automatic approval, pay week
                        and superannuation. The rules apply as timesheets are generated; existing timesheets are
                        not changed.
                    </CardDescription>
                </div>
                <div className="text-[hsl(var(--muted-foreground))]">
                    {expanded ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                </div>
            </button>

            {expanded && (
                <CardContent className="p-6">
                    {isLoading ? (
                        <div className="space-y-4">
                            {[1, 2, 3].map(i => (
                                <div key={i} className="h-12 w-full animate-pulse bg-[hsl(var(--muted))] rounded-lg" />
                            ))}
                        </div>
                    ) : (
                        <div className="divide-y divide-[hsl(var(--border))]">
                            {/* ── Automatic generation ─────────────── */}
                            <section className="space-y-4 pb-6">
                                <div className="flex items-start justify-between gap-4">
                                    <div className="space-y-0.5">
                                        <Label htmlFor="ts-auto-generate" className="text-sm font-semibold cursor-pointer">
                                            Generate timesheets automatically
                                        </Label>
                                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                            On the schedule you choose, every day since the last run is turned into
                                            timesheets from attendance and the roster. Nothing is skipped, and a run the
                                            server missed is caught up by the next one. Approved timesheets are never
                                            overwritten. Switched off, timesheets are made only from the Generate button.
                                        </p>
                                    </div>
                                    <Switch
                                        id="ts-auto-generate"
                                        checked={draft.timesheet_auto_generate}
                                        onCheckedChange={v => set("timesheet_auto_generate", v)}
                                    />
                                </div>

                                {draft.timesheet_auto_generate && (
                                    <div className="space-y-4 animate-in fade-in duration-200">
                                        <div className={cn("grid gap-4", frequency === "daily" ? "sm:grid-cols-2" : "sm:grid-cols-3")}>
                                            <div className="space-y-1.5">
                                                <Label htmlFor="ts-gen-frequency" className="text-sm font-medium">How often</Label>
                                                <NativeSelect
                                                    id="ts-gen-frequency"
                                                    value={frequency}
                                                    onChange={e => setFrequency(e.target.value as GenerationFrequency)}
                                                >
                                                    <option value="daily">Every day</option>
                                                    <option value="weekly">Every week</option>
                                                    <option value="fortnightly">Every fortnight</option>
                                                    <option value="monthly">Every month</option>
                                                </NativeSelect>
                                            </div>

                                            {weekdayDriven && (
                                                <div className="space-y-1.5">
                                                    <Label htmlFor="ts-gen-day" className="text-sm font-medium">On</Label>
                                                    <NativeSelect
                                                        id="ts-gen-day"
                                                        value={draft.timesheet_generation_day}
                                                        onChange={e => setDay(Number(e.target.value))}
                                                    >
                                                        {WEEKDAY_NAMES.map((name, i) => (
                                                            <option key={name} value={i}>{name}</option>
                                                        ))}
                                                    </NativeSelect>
                                                </div>
                                            )}

                                            {frequency === "monthly" && (
                                                <div className="space-y-1.5">
                                                    <Label htmlFor="ts-gen-dom" className="text-sm font-medium">On the</Label>
                                                    <NativeSelect
                                                        id="ts-gen-dom"
                                                        value={draft.timesheet_generation_day}
                                                        onChange={e => setDay(Number(e.target.value))}
                                                    >
                                                        {Array.from({ length: 28 }, (_, i) => i + 1).map(d => (
                                                            <option key={d} value={d}>{ordinal(d)}</option>
                                                        ))}
                                                    </NativeSelect>
                                                </div>
                                            )}

                                            <div className="space-y-1.5">
                                                <Label htmlFor="ts-gen-hour" className="text-sm font-medium">At (24-hour)</Label>
                                                {/* Two native selects rather than <input type="time">, which
                                                    shows 12- or 24-hour by device locale and cannot be told
                                                    otherwise. These always read 02:30. */}
                                                <div className="grid grid-cols-2 gap-2">
                                                    <NativeSelect
                                                        id="ts-gen-hour"
                                                        aria-label="Hour"
                                                        value={draft.timesheet_generation_hour}
                                                        onChange={e => set("timesheet_generation_hour", Number(e.target.value))}
                                                    >
                                                        {Array.from({ length: 24 }, (_, h) => (
                                                            <option key={h} value={h}>{String(h).padStart(2, "0")}</option>
                                                        ))}
                                                    </NativeSelect>
                                                    <NativeSelect
                                                        id="ts-gen-minute"
                                                        aria-label="Minute"
                                                        value={draft.timesheet_generation_minute}
                                                        onChange={e => set("timesheet_generation_minute", Number(e.target.value))}
                                                    >
                                                        {RUN_MINUTE_OPTIONS.map(m => (
                                                            <option key={m} value={m}>{String(m).padStart(2, "0")}</option>
                                                        ))}
                                                    </NativeSelect>
                                                </div>
                                                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                                    {formatRunTime(draft.timesheet_generation_hour, draft.timesheet_generation_minute)} in the business&apos;s timezone.
                                                </p>
                                            </div>
                                        </div>

                                        {frequency === "fortnightly" && (
                                            <div className="max-w-xs animate-in fade-in duration-200">
                                                <Input
                                                    id="ts-gen-anchor"
                                                    label="First run on"
                                                    type="date"
                                                    value={draft.timesheet_generation_anchor ?? ""}
                                                    onChange={e => set("timesheet_generation_anchor", e.target.value || null)}
                                                    hint={`Decides which ${WEEKDAY_NAMES[draft.timesheet_generation_day]} of the two. Runs repeat every second week from this date.`}
                                                />
                                            </div>
                                        )}

                                    </div>
                                )}

                                {/* Outside the on/off block so switching automatic generation
                                    off can be saved right here as well. */}
                                <div className="flex flex-col gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 p-4 sm:flex-row sm:items-center sm:justify-between">
                                    <div className="space-y-0.5 text-xs">
                                        <p className="font-semibold text-[hsl(var(--foreground))]">
                                            {draft.timesheet_auto_generate ? describeSchedule(draft) : "Automatic generation is off"}
                                            {draft.timesheet_auto_generate && nextRun && (
                                                <span className="font-normal text-[hsl(var(--muted-foreground))]"> · next run {tradingDateSentence(nextRun)}</span>
                                            )}
                                        </p>
                                        <p className="text-[hsl(var(--muted-foreground))]">
                                            {saved?.timesheet_generated_through
                                                ? `Generated through ${tradingDateSentence(saved.timesheet_generated_through)}.`
                                                : "No automatic run has completed yet."}
                                            {draft.timesheet_auto_generate
                                                ? " Each run covers every day up to yesterday."
                                                : " Timesheets are made only from the Generate button."}
                                        </p>
                                    </div>
                                    <Button
                                        type="button"
                                        onClick={handleSaveSchedule}
                                        loading={saving("schedule")}
                                        disabled={!scheduleDirty || mutation.isPending}
                                        className="h-9 shrink-0"
                                    >
                                        <CheckCircle size={14} aria-hidden="true" /> Save schedule
                                    </Button>
                                </div>
                            </section>

                            {/* ── Auto-approve ─────────────────────── */}
                            <section className="space-y-4 py-6">
                                <div className="flex items-start justify-between gap-4">
                                    <div className="space-y-0.5">
                                        <Label htmlFor="ts-auto-approve" className="text-sm font-semibold cursor-pointer">
                                            Auto-approve timesheets that match the roster
                                        </Label>
                                        <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                            A generated timesheet is approved immediately when the clock-in and
                                            clock-out match the rostered shift and nothing on it needs a look. Anything
                                            else stays pending. Auto-approved records are flagged so they can be told
                                            apart from a manager&apos;s decision, and can be reopened.
                                        </p>
                                    </div>
                                    <Switch
                                        id="ts-auto-approve"
                                        checked={draft.timesheet_auto_approve}
                                        onCheckedChange={v => set("timesheet_auto_approve", v)}
                                    />
                                </div>
                                {draft.timesheet_auto_approve && (
                                    <div className="max-w-xs animate-in fade-in duration-200">
                                        <Input
                                            id="ts-tolerance"
                                            label="Match tolerance"
                                            type="number"
                                            inputMode="numeric"
                                            min={0}
                                            max={MAX_TOLERANCE_MINUTES}
                                            step={1}
                                            value={draft.timesheet_auto_approve_tolerance_minutes}
                                            onChange={e => set("timesheet_auto_approve_tolerance_minutes", Number(e.target.value))}
                                            suffix={<span className="text-xs text-[hsl(var(--muted-foreground))]">min</span>}
                                            hint={`How far the worked times may sit from the roster and still count as a match, after the grace period. 0 means only exact (snapped) times approve. Up to ${MAX_TOLERANCE_MINUTES}.`}
                                        />
                                    </div>
                                )}
                            </section>

                            {/* ── Grace + rounding ─────────────────── */}
                            <section className="grid gap-4 py-6 sm:grid-cols-2">
                                <Input
                                    id="ts-grace"
                                    label="Grace period"
                                    type="number"
                                    inputMode="numeric"
                                    min={0}
                                    max={MAX_GRACE_MINUTES}
                                    step={1}
                                    value={draft.timesheet_grace_minutes}
                                    onChange={e => set("timesheet_grace_minutes", Number(e.target.value))}
                                    suffix={<span className="text-xs text-[hsl(var(--muted-foreground))]">min</span>}
                                    hint={`A clock-in or clock-out within this many minutes of the rostered time counts as on time and is paid as rostered. Up to ${MAX_GRACE_MINUTES}.`}
                                />
                                <div className="space-y-1.5">
                                    <Label htmlFor="ts-rounding" className="text-sm font-medium">Round worked time</Label>
                                    <div className="grid grid-cols-2 gap-2">
                                        <NativeSelect
                                            id="ts-rounding"
                                            value={draft.timesheet_rounding_minutes}
                                            onChange={e => set("timesheet_rounding_minutes", Number(e.target.value))}
                                        >
                                            {ROUNDING_OPTIONS.map(m => (
                                                <option key={m} value={m}>{m === 0 ? "No rounding" : `To ${m} minutes`}</option>
                                            ))}
                                        </NativeSelect>
                                        <NativeSelect
                                            aria-label="Rounding direction"
                                            value={draft.timesheet_rounding_mode}
                                            disabled={draft.timesheet_rounding_minutes === 0}
                                            onChange={e => set("timesheet_rounding_mode", e.target.value as TimesheetSettings["timesheet_rounding_mode"])}
                                        >
                                            <option value="up">Round up</option>
                                            <option value="nearest">Round to nearest</option>
                                        </NativeSelect>
                                    </div>
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        {example} Shifts that match the roster exactly are not rounded.
                                    </p>
                                </div>
                            </section>

                            {/* ── Pay week + super ─────────────────── */}
                            <section className="grid gap-4 py-6 sm:grid-cols-2">
                                <div className="space-y-1.5">
                                    <Label htmlFor="ts-week-start" className="text-sm font-medium">Pay week starts on</Label>
                                    <NativeSelect
                                        id="ts-week-start"
                                        value={draft.pay_week_start_day}
                                        onChange={e => set("pay_week_start_day", Number(e.target.value))}
                                    >
                                        {WEEKDAY_NAMES.map((name, i) => (
                                            <option key={name} value={i}>{name}</option>
                                        ))}
                                    </NativeSelect>
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                                        Sets what &ldquo;this week&rdquo; and &ldquo;this fortnight&rdquo; mean in the timesheet
                                        list, calendar and Generate dialog.
                                    </p>
                                </div>
                                <Input
                                    id="ts-super"
                                    label="Superannuation rate"
                                    type="number"
                                    inputMode="decimal"
                                    min={0}
                                    max={MAX_SUPER_RATE}
                                    step={0.5}
                                    value={draft.super_rate}
                                    onChange={e => set("super_rate", Number(e.target.value))}
                                    suffix={<span className="text-xs text-[hsl(var(--muted-foreground))]">%</span>}
                                    hint="Shown beside gross on timesheets and written to each payroll line. The superannuation guarantee is 12% from 1 July 2025."
                                />
                            </section>

                            <div className="flex flex-col-reverse gap-2 pt-6 sm:flex-row sm:items-center sm:justify-end">
                                {dirty && (
                                    <Button
                                        variant="ghost"
                                        onClick={async () => {
                                            if (!saved) return;
                                            if (!(await confirm({
                                                title: "Discard changes to timesheet rules?",
                                                description: "Your unsaved edits are thrown away and the saved rules stay as they are. This cannot be undone.",
                                                confirmLabel: "Discard changes",
                                                variant: "warning",
                                            }))) return;
                                            setDraft(normaliseTimesheetSettings(saved));
                                        }}
                                        disabled={mutation.isPending}
                                        className="w-full sm:w-auto"
                                    >
                                        Discard changes
                                    </Button>
                                )}
                                <Button
                                    onClick={handleSave}
                                    loading={saving("all")}
                                    disabled={!dirty || mutation.isPending}
                                    className="w-full sm:w-auto"
                                >
                                    <CheckCircle size={16} aria-hidden="true" /> Save timesheet rules
                                </Button>
                            </div>
                        </div>
                    )}
                </CardContent>
            )}
            {confirmDialog}
        </Card>
    );
}
