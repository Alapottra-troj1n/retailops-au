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
import { Clock, ChevronDown, ChevronUp, CheckCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { WEEKDAY_NAMES } from "@/lib/calendar-period";
import {
    ROUNDING_OPTIONS,
    MAX_GRACE_MINUTES,
    MAX_TOLERANCE_MINUTES,
    MAX_SUPER_RATE,
    TIMESHEET_SETTINGS_DEFAULTS,
    normaliseTimesheetSettings,
    roundWorkedMinutes,
    type TimesheetSettings,
} from "@/lib/timesheet-settings";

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

    const { data: saved, isLoading } = useQuery({
        queryKey: QUERY_KEY,
        queryFn: () => apiGet<TimesheetSettings>("/business/timesheet-settings"),
    });

    /**
     * Local copy of the form. Reset whenever the server value changes so a
     * save elsewhere (or the first load) is reflected without a refresh.
     */
    const [draft, setDraft] = React.useState<TimesheetSettings>(TIMESHEET_SETTINGS_DEFAULTS);
    React.useEffect(() => {
        if (saved) setDraft(normaliseTimesheetSettings(saved));
    }, [saved]);

    const dirty = !!saved && JSON.stringify(normaliseTimesheetSettings(saved)) !== JSON.stringify(draft);

    const mutation = useMutation({
        mutationFn: (updates: Partial<TimesheetSettings>) =>
            apiPatch<TimesheetSettings>("/business/timesheet-settings", updates),
        onSuccess: (data) => {
            queryClient.setQueryData(QUERY_KEY, data);
            queryClient.invalidateQueries({ queryKey: QUERY_KEY });
            // The timesheet pages read the pay-week start and super rate from
            // this; make them pick the change up on their next look.
            queryClient.invalidateQueries({ queryKey: ["timesheets"] });
            toast.success("Timesheet settings saved");
        },
        onError: (err: Error) => toast.error(err.message || "Failed to save timesheet settings"),
    });

    const set = <K extends keyof TimesheetSettings>(key: K, value: TimesheetSettings[K]) =>
        setDraft(d => ({ ...d, [key]: value }));

    const handleSave = () => mutation.mutate(draft);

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
                        Grace period, rounding, automatic approval, pay week and superannuation. These apply when
                        timesheets are generated; existing timesheets are not changed.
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
                            {/* ── Auto-approve ─────────────────────── */}
                            <section className="space-y-4 pb-6">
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
                                        onClick={() => saved && setDraft(normaliseTimesheetSettings(saved))}
                                        disabled={mutation.isPending}
                                        className="w-full sm:w-auto"
                                    >
                                        Discard changes
                                    </Button>
                                )}
                                <Button
                                    onClick={handleSave}
                                    loading={mutation.isPending}
                                    disabled={!dirty}
                                    className="w-full sm:w-auto"
                                >
                                    <CheckCircle size={16} aria-hidden="true" /> Save timesheet rules
                                </Button>
                            </div>
                        </div>
                    )}
                </CardContent>
            )}
        </Card>
    );
}
