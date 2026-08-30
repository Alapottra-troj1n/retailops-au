"use client";

import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api-client";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { AlertTriangle, CheckCircle2, Clock, FileWarning, TrendingUp } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Compliance insights.
 *
 * The Reports tab answers "show me the logs"; this answers the questions an
 * auditor or an owner actually opens the module for — is it being done, is it
 * passing, and what is being missed. Backed by /api/compliance-analytics.
 *
 * "Missed" is a compliance task still pending on a shift that has ended. It is
 * the number with no row behind it anywhere else in this module: every other
 * figure counts submissions that exist, and a missing check is precisely the
 * one that does not.
 */

interface Totals {
    submitted: number;
    failed: number;
    pending_approval: number;
    rejected: number;
    missed: number;
    pass_rate: number | null;
}

interface Analytics {
    window_days: number;
    totals: Totals;
    per_template: {
        template_id: string;
        name: string;
        submitted: number;
        failed: number;
        missed: number;
        pass_rate: number | null;
    }[];
    per_user: { user_id: string; name: string; submitted: number; failed: number }[];
    trend: { date: string; submitted: number; failed: number }[];
}

function Stat({
    label,
    value,
    tone = "neutral",
    icon,
    hint,
}: {
    label: string;
    value: string | number;
    tone?: "neutral" | "good" | "warn" | "bad";
    icon: React.ReactNode;
    hint?: string;
}) {
    const tones = {
        neutral: "border-slate-200 bg-white text-slate-800",
        good: "border-emerald-200 bg-emerald-50 text-emerald-800",
        warn: "border-amber-200 bg-amber-50 text-amber-800",
        bad: "border-rose-200 bg-rose-50 text-rose-800",
    };

    return (
        <div className={cn("rounded-2xl border p-4 shadow-sm", tones[tone])}>
            <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest opacity-70">
                {icon}
                {label}
            </div>
            <div className="mt-1.5 text-2xl font-black tabular-nums">{value}</div>
            {hint && <p className="mt-0.5 text-[11px] font-semibold opacity-70">{hint}</p>}
        </div>
    );
}

export function InsightsPanel() {
    const [days, setDays] = useState("30");

    const { data, isLoading } = useQuery({
        queryKey: ["compliance-analytics", days],
        queryFn: () => apiGet<Analytics>(`/compliance-analytics?days=${days}`),
    });

    if (isLoading) {
        return <div className="py-12 text-center text-sm text-slate-400">Loading insights...</div>;
    }

    if (!data) {
        return <div className="py-12 text-center text-sm text-slate-400">No compliance activity to report.</div>;
    }

    const t = data.totals;
    // The busiest day in the window sets the bar height, so a quiet period does
    // not render as a flat line at full height.
    const peak = Math.max(1, ...data.trend.map((d) => d.submitted));

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                <div>
                    <h3 className="text-lg font-bold text-slate-800">Compliance Insights</h3>
                    <p className="text-xs text-slate-500">
                        Coverage and pass rates over the selected period.
                    </p>
                </div>
                <div className="space-y-1">
                    <Label className="text-xs font-semibold text-slate-600">Period</Label>
                    <NativeSelect
                        value={days}
                        onChange={(e) => setDays(e.target.value)}
                        className="rounded-lg border-slate-200 text-slate-700 sm:h-9 sm:text-xs"
                    >
                        <option value="7">Last 7 days</option>
                        <option value="30">Last 30 days</option>
                        <option value="90">Last 90 days</option>
                        <option value="365">Last 12 months</option>
                    </NativeSelect>
                </div>
            </div>

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <Stat
                    label="Submitted"
                    value={t.submitted}
                    icon={<TrendingUp size={12} />}
                />
                <Stat
                    label="Pass rate"
                    value={t.pass_rate === null ? "—" : `${t.pass_rate}%`}
                    tone={t.pass_rate === null ? "neutral" : t.pass_rate >= 95 ? "good" : t.pass_rate >= 80 ? "warn" : "bad"}
                    icon={<CheckCircle2 size={12} />}
                    hint={t.pass_rate === null ? "No logs yet" : `${t.failed} out of range`}
                />
                <Stat
                    label="Missed"
                    value={t.missed}
                    tone={t.missed > 0 ? "bad" : "good"}
                    icon={<AlertTriangle size={12} />}
                    hint="Due, never filled in"
                />
                <Stat
                    label="Awaiting sign-off"
                    value={t.pending_approval}
                    tone={t.pending_approval > 0 ? "warn" : "neutral"}
                    icon={<Clock size={12} />}
                />
                <Stat
                    label="Rejected"
                    value={t.rejected}
                    tone={t.rejected > 0 ? "warn" : "neutral"}
                    icon={<FileWarning size={12} />}
                />
            </div>

            {/* Trend. Deliberately a plain bar strip rather than a charting
                dependency — it answers "are logs being done every day, and when
                did failures cluster" and nothing more. */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <h4 className="text-xs font-black uppercase tracking-widest text-slate-400">
                    Daily activity
                </h4>
                <div className="mt-4 flex h-24 items-end gap-px overflow-x-auto">
                    {data.trend.map((d) => {
                        const height = Math.round((d.submitted / peak) * 100);
                        return (
                            <div
                                key={d.date}
                                title={`${d.date}: ${d.submitted} submitted, ${d.failed} failed`}
                                className="flex h-full min-w-1.5 flex-1 flex-col justify-end"
                            >
                                {d.submitted > 0 && (
                                    <div
                                        className={cn(
                                            "w-full rounded-sm",
                                            d.failed > 0 ? "bg-rose-400" : "bg-[hsl(var(--brand))]"
                                        )}
                                        style={{ height: `${Math.max(height, 4)}%` }}
                                    />
                                )}
                            </div>
                        );
                    })}
                </div>
                <p className="mt-2 text-[10px] font-semibold text-slate-400">
                    Rose bars are days where at least one reading fell out of range.
                </p>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <h4 className="text-xs font-black uppercase tracking-widest text-slate-400">By template</h4>
                    {data.per_template.length === 0 ? (
                        <p className="mt-3 text-xs italic text-slate-400">No templates.</p>
                    ) : (
                        <div className="mt-3 space-y-2">
                            {data.per_template.map((row) => (
                                <div key={row.template_id} className="flex items-center justify-between gap-3 border-b border-slate-50 pb-2 last:border-0">
                                    <span className="min-w-0 truncate text-sm font-bold text-slate-700">{row.name}</span>
                                    <span className="flex shrink-0 items-center gap-2 text-[11px] font-bold tabular-nums">
                                        <span className="text-slate-500">{row.submitted} logged</span>
                                        {row.failed > 0 && <span className="text-rose-600">{row.failed} failed</span>}
                                        {row.missed > 0 && <span className="text-amber-600">{row.missed} missed</span>}
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <h4 className="text-xs font-black uppercase tracking-widest text-slate-400">By staff member</h4>
                    {data.per_user.length === 0 ? (
                        <p className="mt-3 text-xs italic text-slate-400">No submissions in this period.</p>
                    ) : (
                        <div className="mt-3 space-y-2">
                            {data.per_user.map((row) => (
                                <div key={row.user_id} className="flex items-center justify-between gap-3 border-b border-slate-50 pb-2 last:border-0">
                                    <span className="min-w-0 truncate text-sm font-bold text-slate-700">{row.name}</span>
                                    <span className="flex shrink-0 items-center gap-2 text-[11px] font-bold tabular-nums">
                                        <span className="text-slate-500">{row.submitted} logged</span>
                                        {row.failed > 0 && <span className="text-rose-600">{row.failed} failed</span>}
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
