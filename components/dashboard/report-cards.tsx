"use client";

/**
 * Owner dashboard report cards. All read one /analytics/dashboard-report
 * response, so they always agree on the range.
 *
 * Chart rules (dataviz skill, checked 2026-11-06):
 *  - series colours are --chart-1..3 in fixed order; status hues are never
 *    used for a series, and a status (labour % over target) always carries an
 *    icon and a word;
 *  - one $ axis per chart; hours get their own chart rather than a second axis;
 *  - solid hairline grid, thin bars with rounded tops, 2px gap between bars;
 *  - every chart has a table view (slot 3 is under 3:1 on white, so this is
 *    required, not optional).
 *
 * Phone pass (2026-11-06): x-axis labels are spaced from the chart's measured
 * width so they never collide, day bars get a two-line weekday/date label,
 * cards drop to 16px padding and shorter plots below 640px, and every grid
 * child is min-w-0 so a chart can't push the page wider than the phone.
 */

import React, { useEffect, useRef, useState } from "react";
import {
    ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Cell,
} from "recharts";
import {
    AlertTriangle, CheckCircle2, ArrowUpRight, ArrowDownRight, Minus, Table2, BarChart3, Trash2, Info,
} from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { shortRangeLabel } from "@/lib/dashboard-period";

/* ── Types: the dashboard-report response ───────────────────────────────── */

export interface ReportBucket {
    key: string;
    label: string;
    fullLabel: string;
    from: string;
    to: string;
    card: number;
    cash: number;
    unsplit: number;
    sales: number;
    rostered_hours: number;
    clocked_hours: number;
    timesheet_hours: number;
    timesheet_cost: number;
    estimated_cost: number;
    labour_cost: number;
    labour_percentage: number | null;
    tasks_total: number;
    tasks_done: number;
    tasks_not_done: number;
    tasks_na: number;
    completion_percentage: number | null;
    fallback_rate_days: number;
}

export interface TrendPoint {
    key: string;
    label: string;
    fullLabel: string;
    from: string;
    to: string;
    sales: number;
    labour_cost: number;
    labour_percentage: number | null;
    sales_change: number | null;
    labour_change: number | null;
    in_progress: boolean;
    future: boolean;
}

export type Grain = "day" | "week" | "month";

export interface DashboardReport {
    period: string;
    anchor: string;
    today: string;
    range: { from: string; to: string };
    title: string;
    grain: Grain;
    buckets: ReportBucket[];
    totals: ReportBucket;
    threshold_min: number;
    threshold_max: number;
    alert_status: "normal" | "critical_high" | "critical_low";
    trend: { weekly: TrendPoint[]; monthly: TrendPoint[] };
    checklist: { waste: { tracked: boolean } };
}

/* ── Formatting ─────────────────────────────────────────────────────────── */

export function money(n: number | null | undefined, decimals = 2): string {
    return `$${Number(n || 0).toLocaleString("en-AU", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

const axisMoney = (v: number) => (Math.abs(v) >= 1000 ? `$${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : `$${v}`);
const hours = (n: number) => `${Number(n || 0).toLocaleString("en-AU", { maximumFractionDigits: 1 })} h`;
const pct = (n: number | null) => (n === null ? "—" : `${n.toFixed(1)}%`);
const signedPct = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);

const SERIES = {
    one: "hsl(var(--chart-1))",
    two: "hsl(var(--chart-2))",
    three: "hsl(var(--chart-3))",
};

/* ── Width-aware bar chart ──────────────────────────────────────────────── */

/** The element's rendered width, kept current as the viewport changes. */
function useWidth<T extends HTMLElement>() {
    const ref = useRef<T>(null);
    const [width, setWidth] = useState(0);
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    return [ref, width] as const;
}

/** Roughly how wide one x label is, by grain, plus breathing room. */
const LABEL_PX: Record<Grain, number> = { day: 34, week: 52, month: 36 };

/**
 * Show every Nth label so labels never touch: the plot width divided by the
 * label width says how many fit. Recharts' own "preserveStartEnd" still lets
 * 14 day labels collide at phone width, which is what this replaces.
 */
function labelInterval(count: number, plotWidth: number, grain: Grain): number {
    if (plotWidth <= 0) return 0;
    const fit = Math.max(1, Math.floor(plotWidth / LABEL_PX[grain]));
    return Math.max(0, Math.ceil(count / fit) - 1);
}

type TickProps = { x?: number | string; y?: number | string; payload?: { value?: unknown } };

/** Day bars: weekday over date ("Mon" / "26"), which is half the width of "Mon 26". */
function AxisTick({ x: rawX = 0, y: rawY = 0, payload, grain }: TickProps & { grain: Grain }) {
    const x = Number(rawX);
    const y = Number(rawY);
    const label = String(payload?.value ?? "");
    if (grain === "day") {
        const [weekday, day] = label.split(" ");
        return (
            <g transform={`translate(${x},${y})`}>
                <text dy={11} textAnchor="middle" fontSize={10} fill="hsl(var(--muted-foreground))">{weekday}</text>
                <text dy={25} textAnchor="middle" fontSize={11} fontWeight={600} fill="hsl(var(--foreground))">{day}</text>
            </g>
        );
    }
    return (
        <text x={x} y={y} dy={13} textAnchor="middle" fontSize={11} fill="hsl(var(--muted-foreground))">{label}</text>
    );
}

interface SeriesDef {
    key: string;
    name: string;
    color: string;
}

function BarPlot<T extends { key: string; label: string }>({
    data, series, grain, yFormat, yDomain, yTicks, tooltip, busy, faded, tall = true, stacked = false,
}: {
    data: T[];
    series: SeriesDef[];
    grain: Grain;
    yFormat: (v: number) => string;
    yDomain?: [number, number];
    yTicks?: number[];
    tooltip: (row: T) => React.ReactNode;
    busy: boolean;
    /** Rows drawn at reduced opacity (in-progress periods). */
    faded?: (row: T) => boolean;
    tall?: boolean;
    /** One bar per category with the series stacked (parts of a whole). */
    stacked?: boolean;
}) {
    const [ref, width] = useWidth<HTMLDivElement>();
    const narrow = width > 0 && width < 480;
    const yWidth = narrow ? 40 : 52;
    const plotWidth = width - yWidth - 8;
    const interval = labelInterval(data.length, plotWidth, grain);
    // A category's share of the width, so a bar is never a hairline nor a slab.
    const perCategory = data.length > 0 ? plotWidth / data.length : 0;
    const across = stacked ? 1 : series.length;
    const barSize = Math.max(3, Math.min(28, Math.floor((perCategory * 0.72 - 2 * (across - 1)) / across)));

    return (
        <div
            ref={ref}
            className={cn(
                "w-full min-w-0 transition-opacity duration-200",
                tall ? "h-56 sm:h-72" : "h-52 sm:h-60",
                busy && "opacity-50"
            )}
            aria-busy={busy}
        >
            {width > 0 && (
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }} barGap={2} barCategoryGap="28%">
                        <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                        <XAxis
                            dataKey="label"
                            axisLine={false}
                            tickLine={false}
                            interval={interval}
                            height={grain === "day" ? 34 : 24}
                            tick={(p: TickProps) => <AxisTick {...p} grain={grain} />}
                        />
                        <YAxis
                            axisLine={false}
                            tickLine={false}
                            width={yWidth}
                            tick={{ fill: "hsl(var(--muted-foreground))", fontSize: narrow ? 10 : 11 }}
                            tickFormatter={yFormat}
                            domain={yDomain}
                            ticks={yTicks}
                        />
                        <Tooltip
                            cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }}
                            content={({ active, payload }) =>
                                active && payload?.length ? tooltip(payload[0].payload as T) : null
                            }
                        />
                        {series.map((s, i) => (
                            <Bar
                                key={s.key}
                                dataKey={s.key}
                                name={s.name}
                                fill={s.color}
                                stackId={stacked ? "stack" : undefined}
                                // Stacked: only the top segment is rounded, and a 1px card-coloured
                                // edge keeps the segments apart without a border.
                                radius={!stacked || i === series.length - 1 ? [3, 3, 0, 0] : [0, 0, 0, 0]}
                                stroke={stacked ? "hsl(var(--card))" : undefined}
                                strokeWidth={stacked ? 1 : 0}
                                barSize={barSize}
                                // Drawn at once: a dashboard reread on every filter change
                                // shouldn't replay a grow-in each time.
                                isAnimationActive={false}
                            >
                                {faded && data.map((row) => <Cell key={row.key} fillOpacity={faded(row) ? 0.4 : 1} />)}
                            </Bar>
                        ))}
                    </BarChart>
                </ResponsiveContainer>
            )}
        </div>
    );
}

/* ── Building blocks ────────────────────────────────────────────────────── */

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
    return (
        <section className={cn("flex min-w-0 flex-col rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4 sm:p-6", className)}>
            {children}
        </section>
    );
}

function CardHeader({
    title, subtitle, view, onView,
}: {
    title: string;
    subtitle?: React.ReactNode;
    view?: "chart" | "table";
    onView?: (v: "chart" | "table") => void;
}) {
    return (
        <div className="mb-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
                <h3 className="text-base font-semibold tracking-tight text-[hsl(var(--foreground))] sm:text-lg">{title}</h3>
                {subtitle && <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))] sm:text-sm">{subtitle}</p>}
            </div>
            {view && onView && (
                <button
                    type="button"
                    onClick={() => onView(view === "chart" ? "table" : "chart")}
                    className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-[hsl(var(--border))] px-3 text-xs font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] sm:h-8"
                    aria-pressed={view === "table"}
                >
                    {view === "chart" ? <Table2 size={14} aria-hidden /> : <BarChart3 size={14} aria-hidden />}
                    {view === "chart" ? "Table" : "Chart"}
                </button>
            )}
        </div>
    );
}

/** The figures under a card's title: 2-up on a phone, 4-up from 640px. */
function Figures({ children }: { children: React.ReactNode }) {
    return (
        <dl className="mb-4 grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg bg-[hsl(var(--muted))]/50 p-3 sm:mb-5 sm:grid-cols-4">
            {children}
        </dl>
    );
}

function Figure({ label, value, swatch, note }: { label: string; value: string; swatch?: string; note?: React.ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="flex items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]">
                {swatch && <span className="h-2 w-2 shrink-0 rounded-sm" style={{ background: swatch }} aria-hidden />}
                {label}
            </dt>
            <dd className="mt-0.5 truncate text-sm font-semibold tabular-nums text-[hsl(var(--foreground))] sm:text-base">{value}</dd>
            {note && <dd className="truncate text-xs text-[hsl(var(--muted-foreground))]">{note}</dd>}
        </div>
    );
}

function Legend({ items }: { items: { label: string; color: string }[] }) {
    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[hsl(var(--muted-foreground))]">
            {items.map((i) => (
                <span key={i.label} className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: i.color }} aria-hidden />
                    <span className="font-medium">{i.label}</span>
                </span>
            ))}
        </div>
    );
}

function CardFooter({ children }: { children: React.ReactNode }) {
    return (
        <div className="mt-4 flex flex-col gap-3 border-t border-[hsl(var(--border))] pt-3 sm:flex-row sm:items-center sm:justify-between">
            {children}
        </div>
    );
}

function FooterLink({ href, children }: { href: string; children: React.ReactNode }) {
    return (
        <Link href={href} className="inline-flex min-h-10 items-center text-sm font-semibold text-[hsl(var(--brand))] hover:text-[hsl(var(--brand-hover))] sm:min-h-0 sm:text-xs">
            {children}
        </Link>
    );
}

function TooltipBox({ title, rows }: {
    title: string;
    rows: { label: string; value: string; color?: string; sub?: boolean }[];
}) {
    return (
        <div className="min-w-48 max-w-64 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 text-xs shadow-lg">
            <p className="mb-1.5 border-b border-[hsl(var(--border))] pb-1.5 font-semibold text-[hsl(var(--foreground))]">{title}</p>
            <div className="space-y-1">
                {rows.map((r) => (
                    <div key={r.label} className={cn("flex items-center justify-between gap-4", r.sub && "pl-3.5")}>
                        <span className="flex items-center gap-1.5 text-[hsl(var(--muted-foreground))]">
                            {r.color && <span className="h-2 w-2 rounded-sm" style={{ background: r.color }} aria-hidden />}
                            {r.label}
                        </span>
                        <span className={cn("tabular-nums text-[hsl(var(--foreground))]", r.sub ? "font-medium" : "font-semibold")}>{r.value}</span>
                    </div>
                ))}
            </div>
        </div>
    );
}

/** Wide tables scroll sideways inside the card; the period column stays put. */
function DataTable({ columns, rows, total }: {
    columns: string[];
    rows: (string | number)[][];
    total?: (string | number)[];
}) {
    const first = "sticky left-0 bg-[hsl(var(--card))] text-left";
    return (
        <div className="max-h-80 overflow-auto rounded-lg border border-[hsl(var(--border))]">
            <table className="w-full text-xs">
                <thead className="sticky top-0 z-10">
                    <tr className="bg-[hsl(var(--muted))]">
                        {columns.map((c, i) => (
                            <th key={c} scope="col" className={cn("whitespace-nowrap px-3 py-2 font-semibold text-[hsl(var(--foreground))]", i === 0 ? "sticky left-0 bg-[hsl(var(--muted))] text-left" : "text-right")}>{c}</th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r, ri) => (
                        <tr key={ri} className="border-t border-[hsl(var(--border))]">
                            {r.map((cell, ci) => (
                                <td key={ci} className={cn("whitespace-nowrap px-3 py-2 tabular-nums text-[hsl(var(--foreground))]", ci === 0 ? first : "text-right")}>{cell}</td>
                            ))}
                        </tr>
                    ))}
                </tbody>
                {total && (
                    <tfoot>
                        <tr className="border-t-2 border-[hsl(var(--border))] font-semibold">
                            {total.map((cell, ci) => (
                                <td key={ci} className={cn("whitespace-nowrap px-3 py-2 tabular-nums", ci === 0 ? first : "text-right")}>{cell}</td>
                            ))}
                        </tr>
                    </tfoot>
                )}
            </table>
        </div>
    );
}

function EmptyChart({ text }: { text: string }) {
    return (
        <div className="flex h-40 items-center justify-center rounded-lg bg-[hsl(var(--muted))]/50 px-6 text-center text-sm text-[hsl(var(--muted-foreground))] sm:h-56">
            {text}
        </div>
    );
}

function grainNoun(grain: Grain): string {
    return grain === "day" ? "day" : grain === "week" ? "week" : "month";
}

/* ── KPI row ────────────────────────────────────────────────────────────── */

export function KpiRow({ report, loading }: { report: DashboardReport | undefined; loading: boolean }) {
    const t = report?.totals;
    const over = t?.labour_percentage != null && report && t.labour_percentage > report.threshold_max;
    const under = t?.labour_percentage != null && report && t.labour_percentage < report.threshold_min;

    // Metric cards per DESIGN.md: 2-up compact on phones, 4-up from 1280px.
    const tile = (label: string, value: string, sub: React.ReactNode) => (
        <div className="flex min-w-0 flex-col rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3.5 sm:p-5">
            <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] sm:text-sm">{label}</span>
            <span className="mt-1 truncate text-xl font-bold tracking-tight text-[hsl(var(--foreground))] sm:text-2xl xl:text-3xl">
                {loading ? "—" : value}
            </span>
            <div className="mt-1 text-xs leading-snug text-[hsl(var(--muted-foreground))]">{loading ? " " : sub}</div>
        </div>
    );

    return (
        <div className="mb-4 grid grid-cols-2 gap-3 sm:mb-6 sm:gap-4 xl:grid-cols-4">
            {tile("Total sales", money(t?.sales, 0), (
                <>Card {money(t?.card, 0)}<span className="hidden sm:inline"> · </span><br className="sm:hidden" />Cash {money(t?.cash, 0)}{(t?.unsplit ?? 0) > 0 && <> · Unsplit {money(t?.unsplit, 0)}</>}</>
            ))}
            {tile("Labour cost", money(t?.labour_cost, 0), (
                (t?.estimated_cost ?? 0) > 0
                    ? <>Incl. {money(t?.estimated_cost, 0)} estimated</>
                    : <>From timesheets</>
            ))}
            {tile("Labour % of sales", pct(t?.labour_percentage ?? null), (
                t?.labour_percentage == null ? <>No sales yet</> : (
                    <span className={cn(
                        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium",
                        over ? "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]"
                            : under ? "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]"
                                : "bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]"
                    )}>
                        {over || under ? <AlertTriangle size={12} aria-hidden /> : <CheckCircle2 size={12} aria-hidden />}
                        {over ? "Above target" : under ? "Below target" : "On target"}
                        <span className="hidden sm:inline">({report?.threshold_min}–{report?.threshold_max}%)</span>
                    </span>
                )
            ))}
            {tile("Checklists done", t?.completion_percentage == null ? "—" : `${t.completion_percentage}%`, (
                (t?.tasks_total ?? 0) > 0
                    ? <>{t?.tasks_done} of {(t?.tasks_total ?? 0) - (t?.tasks_na ?? 0)} tasks</>
                    : <>No tasks on shifts</>
            ))}
        </div>
    );
}

/* ── Labour vs revenue ──────────────────────────────────────────────────── */

export function LabourVsRevenueCard({ report, busy }: { report: DashboardReport; busy: boolean }) {
    const [view, setView] = useState<"chart" | "table">("chart");
    const { buckets, totals, grain, threshold_min: min, threshold_max: max } = report;
    const hasData = buckets.some((b) => b.sales > 0 || b.labour_cost > 0);
    const p = totals.labour_percentage;
    const state = p === null ? null : p > max ? "over" : p < min ? "under" : "ok";

    return (
        <Card>
            <CardHeader title="Labour vs revenue" subtitle={`Revenue and labour cost by ${grainNoun(grain)}`} view={view} onView={setView} />

            <Figures>
                <Figure label="Revenue" value={money(totals.sales)} swatch={SERIES.one} />
                <Figure label="Labour cost" value={money(totals.labour_cost)} swatch={SERIES.two}
                    note={totals.estimated_cost > 0 ? `${money(totals.estimated_cost, 0)} estimated` : undefined} />
                <div className="min-w-0">
                    <dt className="text-xs text-[hsl(var(--muted-foreground))]">Labour %</dt>
                    <dd className="mt-0.5 flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold tabular-nums text-[hsl(var(--foreground))] sm:text-base">{pct(p)}</span>
                        {state && (
                            <span className={cn(
                                "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium",
                                state === "over" ? "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]"
                                    : state === "under" ? "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]"
                                        : "bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]"
                            )}>
                                {state === "ok" ? <CheckCircle2 size={11} aria-hidden /> : <AlertTriangle size={11} aria-hidden />}
                                {state === "over" ? "Above" : state === "under" ? "Below" : "On target"}
                            </span>
                        )}
                    </dd>
                </div>
                <Figure label="Target" value={`${min}–${max}%`} />
            </Figures>

            {view === "table" ? (
                <DataTable
                    columns={["Period", "Revenue", "Labour cost", "of which estimated", "Labour %"]}
                    rows={buckets.map((b) => [b.fullLabel, money(b.sales), money(b.labour_cost), money(b.estimated_cost), pct(b.labour_percentage)])}
                    total={["Total", money(totals.sales), money(totals.labour_cost), money(totals.estimated_cost), pct(totals.labour_percentage)]}
                />
            ) : !hasData ? (
                <EmptyChart text="No revenue or labour recorded in this period." />
            ) : (
                <BarPlot
                    data={buckets}
                    grain={grain}
                    busy={busy}
                    yFormat={axisMoney}
                    series={[
                        { key: "sales", name: "Revenue", color: SERIES.one },
                        { key: "labour_cost", name: "Labour cost", color: SERIES.two },
                    ]}
                    tooltip={(b) => (
                        <TooltipBox
                            title={b.fullLabel}
                            rows={[
                                { label: "Revenue", value: money(b.sales), color: SERIES.one },
                                { label: "Labour cost", value: money(b.labour_cost), color: SERIES.two },
                                ...(b.estimated_cost > 0 ? [{ label: "Estimated", value: money(b.estimated_cost), sub: true }] : []),
                                { label: "Labour %", value: pct(b.labour_percentage) },
                            ]}
                        />
                    )}
                />
            )}

            <CardFooter>
                <Legend items={[{ label: "Revenue", color: SERIES.one }, { label: "Labour cost", color: SERIES.two }]} />
            </CardFooter>
            <EstimateNote report={report} />
        </Card>
    );
}

/* ── Sales report: takings by tender ────────────────────────────────────── */

export function SalesReportCard({ report, busy }: { report: DashboardReport; busy: boolean }) {
    const [view, setView] = useState<"chart" | "table">("chart");
    const { buckets, totals, grain } = report;
    const hasData = buckets.some((b) => b.sales > 0);
    const hasUnsplit = totals.unsplit > 0;
    const share = (v: number) => (totals.sales > 0 ? `${Math.round((v / totals.sales) * 100)}% of sales` : undefined);
    const tradingBuckets = buckets.filter((b) => b.sales > 0).length;

    return (
        <Card>
            <CardHeader title="Sales report" subtitle={`Takings by ${grainNoun(grain)}, card and cash`} view={view} onView={setView} />

            <Figures>
                <Figure label="Total sales" value={money(totals.sales)} />
                <Figure label="Card (EFTPOS)" value={money(totals.card)} swatch={SERIES.one} note={share(totals.card)} />
                <Figure label="Cash" value={money(totals.cash)} swatch={SERIES.two} note={share(totals.cash)} />
                <Figure
                    label={`Average per ${grainNoun(grain)}`}
                    value={money(tradingBuckets > 0 ? totals.sales / tradingBuckets : 0)}
                    note={hasUnsplit ? `${money(totals.unsplit, 0)} unsplit` : undefined}
                />
            </Figures>

            {view === "table" ? (
                <DataTable
                    columns={["Period", "Card", "Cash", ...(hasUnsplit ? ["Unsplit"] : []), "Total"]}
                    rows={buckets.map((b) => [b.fullLabel, money(b.card), money(b.cash), ...(hasUnsplit ? [money(b.unsplit)] : []), money(b.sales)])}
                    total={["Total", money(totals.card), money(totals.cash), ...(hasUnsplit ? [money(totals.unsplit)] : []), money(totals.sales)]}
                />
            ) : !hasData ? (
                <EmptyChart text="No approved sales in this period." />
            ) : (
                <BarPlot
                    data={buckets}
                    grain={grain}
                    busy={busy}
                    stacked
                    yFormat={axisMoney}
                    series={[
                        { key: "card", name: "Card", color: SERIES.one },
                        { key: "cash", name: "Cash", color: SERIES.two },
                        ...(hasUnsplit ? [{ key: "unsplit", name: "Unsplit", color: SERIES.three }] : []),
                    ]}
                    tooltip={(b) => (
                        <TooltipBox
                            title={b.fullLabel}
                            rows={[
                                { label: "Total", value: money(b.sales) },
                                { label: "Card", value: money(b.card), color: SERIES.one },
                                { label: "Cash", value: money(b.cash), color: SERIES.two },
                                ...(b.unsplit > 0 ? [{ label: "Unsplit", value: money(b.unsplit), color: SERIES.three }] : []),
                            ]}
                        />
                    )}
                />
            )}

            <CardFooter>
                <Legend items={[
                    { label: "Card (EFTPOS)", color: SERIES.one },
                    { label: "Cash", color: SERIES.two },
                    ...(hasUnsplit ? [{ label: "Unsplit (day total, no card/cash split)", color: SERIES.three }] : []),
                ]} />
                <FooterLink href="/owner/sales">View sales register →</FooterLink>
            </CardFooter>
        </Card>
    );
}

function EstimateNote({ report }: { report: DashboardReport }) {
    const t = report.totals;
    if (t.estimated_cost <= 0 && t.fallback_rate_days <= 0) return null;
    return (
        <p className="mt-3 flex items-start gap-1.5 text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
            <Info size={13} className="mt-0.5 shrink-0" aria-hidden />
            <span>
                {money(t.estimated_cost, 0)} of labour is estimated from clock-ins, for days with no timesheet yet. It&apos;s replaced when timesheets are generated.
                {t.fallback_rate_days > 0 && <> {t.fallback_rate_days} staff-day{t.fallback_rate_days === 1 ? "" : "s"} used $30/h because no pay rate is on file.</>}
            </span>
        </p>
    );
}

/* ── Labour hours: roster vs attendance vs timesheet ────────────────────── */

export function LabourHoursCard({ report, busy }: { report: DashboardReport; busy: boolean }) {
    const [view, setView] = useState<"chart" | "table">("chart");
    const { buckets, totals, grain } = report;
    const hasData = buckets.some((b) => b.rostered_hours > 0 || b.clocked_hours > 0 || b.timesheet_hours > 0);
    const gap = Math.round((totals.clocked_hours - totals.rostered_hours) * 10) / 10;

    return (
        <Card>
            <CardHeader title="Labour" subtitle={`Hours by ${grainNoun(grain)}: rostered, clocked and on timesheets`} view={view} onView={setView} />

            <Figures>
                <Figure label="Rostered" value={hours(totals.rostered_hours)} swatch={SERIES.one} />
                <Figure label="Clocked" value={hours(totals.clocked_hours)} swatch={SERIES.two} />
                <Figure label="Timesheets" value={hours(totals.timesheet_hours)} swatch={SERIES.three} />
                <Figure label="Clocked vs roster" value={`${gap > 0 ? "+" : ""}${hours(gap)}`} />
            </Figures>

            {view === "table" ? (
                <DataTable
                    columns={["Period", "Rostered", "Clocked", "Timesheets", "Labour cost"]}
                    rows={buckets.map((b) => [b.fullLabel, hours(b.rostered_hours), hours(b.clocked_hours), hours(b.timesheet_hours), money(b.labour_cost)])}
                    total={["Total", hours(totals.rostered_hours), hours(totals.clocked_hours), hours(totals.timesheet_hours), money(totals.labour_cost)]}
                />
            ) : !hasData ? (
                <EmptyChart text="No rostered, clocked or timesheet hours in this period." />
            ) : (
                <BarPlot
                    data={buckets}
                    grain={grain}
                    busy={busy}
                    yFormat={(v) => `${v}h`}
                    series={[
                        { key: "rostered_hours", name: "Rostered", color: SERIES.one },
                        { key: "clocked_hours", name: "Clocked", color: SERIES.two },
                        { key: "timesheet_hours", name: "Timesheets", color: SERIES.three },
                    ]}
                    tooltip={(b) => (
                        <TooltipBox
                            title={b.fullLabel}
                            rows={[
                                { label: "Rostered", value: hours(b.rostered_hours), color: SERIES.one },
                                { label: "Clocked", value: hours(b.clocked_hours), color: SERIES.two },
                                { label: "Timesheets", value: hours(b.timesheet_hours), color: SERIES.three },
                                { label: "Labour cost", value: money(b.labour_cost) },
                            ]}
                        />
                    )}
                />
            )}

            <CardFooter>
                <Legend items={[
                    { label: "Rostered", color: SERIES.one },
                    { label: "Clocked in", color: SERIES.two },
                    { label: "Timesheets", color: SERIES.three },
                ]} />
            </CardFooter>
        </Card>
    );
}

/* ── Trend report: weekly and monthly totals ────────────────────────────── */

function ChangeLine({ point, noun }: { point: TrendPoint | undefined; noun: string }) {
    if (!point) return null;
    const v = point.sales_change;
    const when = shortRangeLabel(point.from, point.to);
    if (v === null) {
        return <p className="text-xs text-[hsl(var(--muted-foreground))]">{when}: no earlier {noun} to compare</p>;
    }
    const Icon = v > 0 ? ArrowUpRight : v < 0 ? ArrowDownRight : Minus;
    return (
        <p className="flex items-center gap-1 text-xs text-[hsl(var(--muted-foreground))]">
            <Icon size={13} className="shrink-0" aria-hidden />
            <span>
                Sales {v > 0 ? "up" : v < 0 ? "down" : "level"} <strong className="font-semibold text-[hsl(var(--foreground))]">{Math.abs(v).toFixed(1)}%</strong> in {when} on the {noun} before
            </span>
        </p>
    );
}

function TrendPanel({ title, points, noun, grain, busy }: { title: string; points: TrendPoint[]; noun: string; grain: Grain; busy: boolean }) {
    // Compare the last COMPLETE bucket: an in-progress week against a full one always reads as a drop.
    const lastComplete = [...points].reverse().find((p) => !p.in_progress && !p.future);
    const current = [...points].reverse().find((p) => !p.future);

    return (
        <div className="min-w-0">
            <div className="mb-3 space-y-1">
                <h4 className="text-sm font-semibold text-[hsl(var(--foreground))]">{title}</h4>
                {current && (
                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        {shortRangeLabel(current.from, current.to)}{current.in_progress ? " so far" : ""}:{" "}
                        <strong className="font-semibold text-[hsl(var(--foreground))]">{money(current.sales, 0)}</strong> sales · {money(current.labour_cost, 0)} labour
                    </p>
                )}
                <ChangeLine point={lastComplete} noun={noun} />
            </div>
            <BarPlot
                data={points}
                grain={grain}
                busy={busy}
                tall={false}
                yFormat={axisMoney}
                faded={(p) => p.in_progress}
                series={[
                    { key: "sales", name: "Sales", color: SERIES.one },
                    { key: "labour_cost", name: "Labour cost", color: SERIES.two },
                ]}
                tooltip={(p) => (
                    <TooltipBox
                        title={`${p.fullLabel}${p.in_progress ? " (so far)" : ""}`}
                        rows={[
                            { label: "Sales", value: money(p.sales), color: SERIES.one },
                            { label: `vs ${noun} before`, value: signedPct(p.sales_change), sub: true },
                            { label: "Labour cost", value: money(p.labour_cost), color: SERIES.two },
                            { label: `vs ${noun} before`, value: signedPct(p.labour_change), sub: true },
                            { label: "Labour %", value: pct(p.labour_percentage) },
                        ]}
                    />
                )}
            />
        </div>
    );
}

export function TrendReportCard({ report, busy }: { report: DashboardReport; busy: boolean }) {
    const [view, setView] = useState<"chart" | "table">("chart");
    const { weekly, monthly } = report.trend;
    const row = (p: TrendPoint) => [
        `${p.fullLabel}${p.in_progress ? " (so far)" : ""}`,
        money(p.sales),
        signedPct(p.sales_change),
        money(p.labour_cost),
        signedPct(p.labour_change),
        pct(p.labour_percentage),
    ];

    return (
        <Card className="xl:col-span-2">
            <CardHeader
                title="Trend report"
                subtitle="Sales and labour cost, 12 weeks and 12 months up to the selected period"
                view={view}
                onView={setView}
            />
            {view === "table" ? (
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                    <DataTable columns={["Week", "Sales", "Change", "Labour", "Change", "Labour %"]} rows={weekly.map(row)} />
                    <DataTable columns={["Month", "Sales", "Change", "Labour", "Change", "Labour %"]} rows={monthly.map(row)} />
                </div>
            ) : (
                <div className="grid grid-cols-1 gap-8 lg:grid-cols-2 [&>*]:min-w-0">
                    <TrendPanel title="Weekly" points={weekly} noun="week" grain="week" busy={busy} />
                    <TrendPanel title="Monthly" points={monthly} noun="month" grain="month" busy={busy} />
                </div>
            )}
            <CardFooter>
                <Legend items={[{ label: "Sales", color: SERIES.one }, { label: "Labour cost", color: SERIES.two }]} />
                <span className="text-xs text-[hsl(var(--muted-foreground))]">Faded bars are still in progress.</span>
            </CardFooter>
        </Card>
    );
}

/* ── Checklist report ───────────────────────────────────────────────────── */

export function ChecklistReportCard({ report, busy }: { report: DashboardReport; busy: boolean }) {
    const [view, setView] = useState<"chart" | "table">("chart");
    const { buckets, totals, grain } = report;
    const open = Math.max(0, totals.tasks_total - totals.tasks_done - totals.tasks_not_done - totals.tasks_na);
    const hasData = totals.tasks_total > 0;
    const completion = (v: number | null) => (v === null ? "—" : `${v}%`);

    return (
        <Card className="xl:col-span-2">
            <CardHeader title="Checklist report" subtitle={`Shift task completion by ${grainNoun(grain)}`} view={view} onView={setView} />

            <Figures>
                <Figure label="Done" value={String(totals.tasks_done)} swatch={SERIES.one} />
                <Figure label="Not done" value={String(totals.tasks_not_done)} />
                <Figure label="Still open" value={String(open)} />
                <Figure label="Not applicable" value={String(totals.tasks_na)} />
            </Figures>

            {view === "table" ? (
                <DataTable
                    columns={["Period", "Tasks", "Done", "Not done", "N/A", "Completion"]}
                    rows={buckets.map((b) => [b.fullLabel, b.tasks_total, b.tasks_done, b.tasks_not_done, b.tasks_na, completion(b.completion_percentage)])}
                    total={["Total", totals.tasks_total, totals.tasks_done, totals.tasks_not_done, totals.tasks_na, completion(totals.completion_percentage)]}
                />
            ) : !hasData ? (
                <EmptyChart text="No tasks on published shifts in this period." />
            ) : (
                <BarPlot
                    data={buckets}
                    grain={grain}
                    busy={busy}
                    tall={false}
                    yFormat={(v) => `${v}%`}
                    yDomain={[0, 100]}
                    yTicks={[0, 25, 50, 75, 100]}
                    series={[{ key: "completion_percentage", name: "Completion", color: SERIES.one }]}
                    tooltip={(b) => (
                        <TooltipBox
                            title={b.fullLabel}
                            rows={[
                                { label: "Completion", value: completion(b.completion_percentage), color: SERIES.one },
                                { label: "Done", value: String(b.tasks_done), sub: true },
                                { label: "Not done", value: String(b.tasks_not_done), sub: true },
                                { label: "Not applicable", value: String(b.tasks_na), sub: true },
                            ]}
                        />
                    )}
                />
            )}

            {/* Waste: nothing records it yet, so say that rather than show $0. */}
            <div className="mt-4 flex items-start gap-3 rounded-lg bg-[hsl(var(--muted))]/50 p-3 sm:p-4">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--card))] text-[hsl(var(--muted-foreground))]">
                    <Trash2 size={16} aria-hidden />
                </div>
                <div className="min-w-0">
                    <p className="text-sm font-semibold text-[hsl(var(--foreground))]">Waste</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
                        Not recorded yet: none of your checklists or compliance forms capture waste. Once one does, its value and top items will show here.
                    </p>
                </div>
            </div>

            <CardFooter>
                <FooterLink href="/owner/checklists/audit">Open checklist audit →</FooterLink>
            </CardFooter>
        </Card>
    );
}
