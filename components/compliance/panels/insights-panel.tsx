"use client";

import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api-client";
import { NativeSelect } from "@/components/ui/native-select";
import { AlertTriangle, CheckCircle2, Clock, TrendingUp } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Compliance insights.
 *
 * History answers "show me the logs"; this answers the questions an auditor
 * or an owner actually opens the module for — is it being done, is it
 * passing, and what is being missed. Backed by /api/compliance-analytics.
 *
 * "Missed" is a compliance task still pending on a shift that has ended. It is
 * the number with no row behind it anywhere else in this module: every other
 * figure counts submissions that exist, and a missing check is precisely the
 * one that does not.
 *
 * Four tiles, not five: Rejected rides as the hint under Awaiting sign-off,
 * because both are the same question ("did sign-off happen, and how") and a
 * fifth tile on a phone pushed the activity strip below the fold.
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

type Tone = "neutral" | "good" | "warn" | "bad";

/* Status is stamped, not painted: a wash behind, the text tone on it. */
const TONES: Record<Tone, string> = {
    neutral: "border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))]",
    good: "border-[hsl(var(--success))]/30 bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]",
    warn: "border-[hsl(var(--warning))]/40 bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]",
    bad: "border-[hsl(var(--danger))]/30 bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",
};

function Stat({
    label,
    value,
    tone = "neutral",
    icon,
    hint,
}: {
    label: string;
    value: string | number;
    tone?: Tone;
    icon: React.ReactNode;
    hint?: string;
}) {
    return (
        <div className={cn("rounded-xl border p-3.5 sm:p-4", TONES[tone])}>
            <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest opacity-75">
                {icon}
                {label}
            </div>
            <div className="mt-1 text-2xl font-black tabular-nums leading-none sm:text-3xl">{value}</div>
            {hint && <p className="mt-1.5 text-[11px] font-semibold opacity-80">{hint}</p>}
        </div>
    );
}

function Skeleton() {
    return (
        <div className="space-y-4" aria-busy="true" aria-label="Loading insights">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {[0, 1, 2, 3].map(i => <div key={i} className="h-24 animate-pulse rounded-xl bg-[hsl(var(--muted))]" />)}
            </div>
            <div className="h-40 animate-pulse rounded-xl bg-[hsl(var(--muted))]" />
        </div>
    );
}

export function InsightsPanel() {
    const [days, setDays] = useState("30");

    const { data, isLoading } = useQuery({
        queryKey: ["compliance-analytics", days],
        queryFn: () => apiGet<Analytics>(`/compliance-analytics?days=${days}`),
    });

    const t = data?.totals;
    // The busiest day in the window sets the bar height, so a quiet period does
    // not render as a flat line at full height.
    const peak = Math.max(1, ...(data?.trend ?? []).map(d => d.submitted));

    return (
        <div className="space-y-4 sm:space-y-6">
            <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-[hsl(var(--muted-foreground))] sm:text-sm">
                    Is it being done, is it passing, and what is being missed.
                </p>
                <NativeSelect
                    aria-label="Period"
                    value={days}
                    onChange={(e) => setDays(e.target.value)}
                    className="w-auto min-w-36 sm:h-9 sm:text-xs"
                >
                    <option value="7">Last 7 days</option>
                    <option value="30">Last 30 days</option>
                    <option value="90">Last 90 days</option>
                    <option value="365">Last 12 months</option>
                </NativeSelect>
            </div>

            {isLoading || !data || !t ? (
                isLoading ? <Skeleton /> : (
                    <p className="rounded-xl border border-dashed border-[hsl(var(--border))] px-4 py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
                        No compliance activity to report yet.
                    </p>
                )
            ) : (
                <>
                    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                        <Stat label="Logged" value={t.submitted} icon={<TrendingUp size={12} />} />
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
                            hint={t.rejected > 0 ? `${t.rejected} rejected in this period` : undefined}
                        />
                    </div>

                    {/* Trend. Deliberately a plain bar strip rather than a charting
                        dependency — it answers "are logs being done every day, and
                        when did failures cluster" and nothing more. */}
                    <section className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4">
                        <h4 className="text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))]">
                            Daily activity
                        </h4>
                        <div className="mt-3 flex h-24 items-end gap-px overflow-x-auto">
                            {data.trend.map((d) => {
                                const height = Math.round((d.submitted / peak) * 100);
                                return (
                                    <div
                                        key={d.date}
                                        title={`${d.date}: ${d.submitted} logged, ${d.failed} out of range`}
                                        className="flex h-full min-w-1.5 flex-1 flex-col justify-end"
                                    >
                                        {d.submitted > 0 && (
                                            <div
                                                className={cn(
                                                    "w-full rounded-sm",
                                                    d.failed > 0 ? "bg-[hsl(var(--danger))]/70" : "bg-[hsl(var(--brand))]"
                                                )}
                                                style={{ height: `${Math.max(height, 4)}%` }}
                                            />
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                        <p className="mt-2 text-[11px] font-semibold text-[hsl(var(--muted-foreground))]">
                            Red bars are days where at least one reading fell out of range.
                        </p>
                    </section>

                    <div className="grid gap-4 lg:grid-cols-2">
                        <section className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4">
                            <h4 className="text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))]">By template</h4>
                            {data.per_template.length === 0 ? (
                                <p className="mt-3 text-xs italic text-[hsl(var(--muted-foreground))]">No templates.</p>
                            ) : (
                                <div className="mt-2 divide-y divide-[hsl(var(--border))]/60">
                                    {data.per_template.map((row) => (
                                        <div key={row.template_id} className="flex items-center justify-between gap-3 py-2">
                                            <span className="min-w-0 truncate text-sm font-semibold text-[hsl(var(--foreground))]">{row.name}</span>
                                            <span className="flex shrink-0 items-center gap-2 text-[11px] font-bold tabular-nums">
                                                <span className="text-[hsl(var(--muted-foreground))]">{row.submitted} logged</span>
                                                {row.failed > 0 && <span className="text-[hsl(var(--danger-fg))]">{row.failed} out of range</span>}
                                                {row.missed > 0 && <span className="text-[hsl(var(--warning-fg))]">{row.missed} missed</span>}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </section>

                        <section className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4">
                            <h4 className="text-[10px] font-black uppercase tracking-widest text-[hsl(var(--muted-foreground))]">By staff member</h4>
                            {data.per_user.length === 0 ? (
                                <p className="mt-3 text-xs italic text-[hsl(var(--muted-foreground))]">No logs in this period.</p>
                            ) : (
                                <div className="mt-2 divide-y divide-[hsl(var(--border))]/60">
                                    {data.per_user.map((row) => (
                                        <div key={row.user_id} className="flex items-center justify-between gap-3 py-2">
                                            <span className="min-w-0 truncate text-sm font-semibold text-[hsl(var(--foreground))]">{row.name}</span>
                                            <span className="flex shrink-0 items-center gap-2 text-[11px] font-bold tabular-nums">
                                                <span className="text-[hsl(var(--muted-foreground))]">{row.submitted} logged</span>
                                                {row.failed > 0 && <span className="text-[hsl(var(--danger-fg))]">{row.failed} out of range</span>}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </section>
                    </div>
                </>
            )}
        </div>
    );
}
