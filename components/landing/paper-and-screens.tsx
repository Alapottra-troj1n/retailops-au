import * as React from "react";
import { CalendarClock, CalendarDays, Check, Clock, LayoutDashboard, Menu } from "lucide-react";
import { cn } from "@/lib/utils";

/* ============================================
   Landing page artefacts: the paper a venue runs on, and the phone screen
   that replaces each one. Drawn in HTML from the app's own tokens and status
   language, so the screens read as the product, not a picture of it.
   Names and figures are illustrative.
   ============================================ */

/* ── Shared pieces ─────────────────────────────────────────────────────────── */

/** Warm off-white sheet with a hairline edge and a faint lift: the paper. */
export function PaperSheet({ className, children, tilt = -2 }: { className?: string; children: React.ReactNode; tilt?: number }) {
    return (
        <div
            className={cn(
                "relative rounded-[3px] border border-[hsl(40_20%_86%)] bg-[hsl(45_60%_98%)] text-[hsl(222_30%_22%)]",
                "shadow-[0_18px_40px_-24px_rgb(15_23_41/0.35),0_2px_4px_-2px_rgb(15_23_41/0.12)]",
                className,
            )}
            style={{ transform: `rotate(${tilt}deg)` }}
        >
            {children}
        </div>
    );
}

/** A handwritten correction: the thing paper gets wrong. */
function Scrawl({ children, className }: { children: React.ReactNode; className?: string }) {
    return <span className={cn("italic text-[hsl(222_25%_38%)]", className)}>{children}</span>;
}

function Struck({ children }: { children: React.ReactNode }) {
    return <span className="text-[hsl(0_60%_42%)] line-through decoration-2">{children}</span>;
}

/** The phone: an Ink frame around a real-looking app screen. */
/** The staff bottom bar as the app draws it: icon over a short label (components/layout/mobile-nav.tsx). */
const BAR = ["Dashboard", "My Shifts", "Attendance", "Leave", "More"] as const;
const BAR_ICONS = {
    Dashboard: LayoutDashboard,
    "My Shifts": CalendarClock,
    Attendance: Clock,
    Leave: CalendarDays,
    More: Menu,
} as const;

export function Phone({ title, badge, active = "My Shifts", bar = true, children, className }: { title: string; badge?: React.ReactNode; active?: (typeof BAR)[number] | null; bar?: boolean; children: React.ReactNode; className?: string }) {
    return (
        <div className={cn("w-[min(300px,76vw)] rounded-[2.6rem] bg-[hsl(var(--foreground))] p-2.5 shadow-[0_30px_60px_-28px_rgb(15_23_41/0.55)]", className)}>
            <div className="relative flex h-[min(600px,152vw)] flex-col overflow-hidden rounded-[2.05rem] bg-[hsl(var(--background))]">
                <div className="mx-auto mt-2 h-5 w-24 rounded-full bg-[hsl(var(--foreground))]" aria-hidden="true" />
                <div className="flex items-center justify-between border-b border-[hsl(var(--border))] bg-[hsl(var(--card))] px-4 pb-3 pt-2">
                    <span className="text-[15px] font-bold tracking-tight">{title}</span>
                    {badge}
                </div>
                <div className="flex-1 space-y-2.5 overflow-hidden p-3">{children}</div>
                {bar && (
                    <div className="grid h-14 grid-cols-5 items-center border-t border-[hsl(var(--border))] bg-[hsl(var(--card))]/95 px-1 text-[hsl(var(--muted-foreground))]" aria-hidden="true">
                        {BAR.map((b) => {
                            const Icon = BAR_ICONS[b];
                            const on = b === active;
                            return (
                                <span key={b} className={cn("flex min-w-0 flex-col items-center gap-0.5", on && "text-[hsl(var(--brand))]")}>
                                    <Icon size={18} strokeWidth={on ? 2.4 : 2} />
                                    <span className={cn("w-full truncate text-center text-[10px] leading-none", on ? "font-bold" : "font-medium")}>{b}</span>
                                </span>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}

type Tone = "ok" | "pending" | "info" | "neutral" | "bad";
const TONES: Record<Tone, string> = {
    ok: "bg-[hsl(var(--success-light))] text-[hsl(var(--success-fg))]",
    pending: "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]",
    info: "bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]",
    neutral: "bg-[hsl(var(--muted))] text-[hsl(215_20%_40%)]",
    bad: "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",
};

export function Chip({ tone, children }: { tone: Tone; children: React.ReactNode }) {
    return <span className={cn("inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[12px] font-medium", TONES[tone])}>{children}</span>;
}

function Card({ label, children, edge }: { label?: string; children: React.ReactNode; edge?: "pending" | "brand" }) {
    return (
        <div
            className={cn(
                "rounded-xl border bg-[hsl(var(--card))] px-3.5 py-3",
                edge === "pending" ? "border-[hsl(var(--warning))]/50" : edge === "brand" ? "border-[hsl(var(--brand))]/35 bg-[hsl(var(--brand-light))]/50" : "border-[hsl(var(--border))]",
            )}
        >
            {label && <p className="mb-1.5 text-[11px] font-black uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]">{label}</p>}
            {children}
        </div>
    );
}

function Row({ left, right, strong }: { left: React.ReactNode; right?: React.ReactNode; strong?: boolean }) {
    return (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[13px] first:mt-0">
            <span className={cn("min-w-0 truncate", strong && "font-semibold")}>{left}</span>
            {right}
        </div>
    );
}

/* ── 1. The roster ─────────────────────────────────────────────────────────── */

const ROSTER: Array<[string, string[]]> = [
    ["Mia · Barista", ["7–3", "7–3", "", "7–3?", "7–3", "swap?", ""]],
    ["Josh · Floor", ["", "11–7", "11–7", "x", "4–11", "4–11", "10–6"]],
    ["Priya · Kitchen", ["6–2", "6–2", "6–2", "6–2", "", "", "8–4"]],
    ["Tom · Kitchen", ["", "", "2–10", "2–10", "2–10", "", "6–2"]],
    ["Lena · Bar", ["", "", "", "5–12", "5–1", "5–1", "4–10"]],
];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function PaperRoster({ className, tilt }: { className?: string; tilt?: number }) {
    return (
        <PaperSheet className={cn("w-[min(560px,92vw)] p-4 sm:p-6", className)} tilt={tilt}>
            <div className="absolute -top-3 left-1/2 h-6 w-28 -translate-x-1/2 rotate-2 bg-[hsl(45_30%_88%)]/90 shadow-[0_1px_2px_rgb(15_23_41/0.12)]" aria-hidden="true" />
            <div className="flex items-baseline justify-between gap-3">
                <p className="text-sm font-bold uppercase tracking-wide">Roster · week of 10 Nov</p>
                <Scrawl className="hidden text-xs sm:inline">pinned by the till</Scrawl>
            </div>
            <div className="mt-3 grid grid-cols-[minmax(84px,1.6fr)_repeat(7,minmax(0,1fr))] border-t border-[hsl(40_15%_78%)] text-[11px] sm:text-xs">
                <span className="border-b border-[hsl(40_15%_78%)] py-1.5" />
                {DAYS.map((d) => (
                    <span key={d} className="border-b border-[hsl(40_15%_78%)] py-1.5 text-center font-bold uppercase">{d}</span>
                ))}
                {ROSTER.map(([who, shifts]) => (
                    <React.Fragment key={who}>
                        <span className="truncate border-b border-[hsl(40_15%_84%)] py-2 pr-1">{who}</span>
                        {shifts.map((s, i) => (
                            <span key={i} className="border-b border-l border-[hsl(40_15%_88%)] py-2 text-center">
                                {s === "x" ? <Struck>11–7</Struck> : s.endsWith("?") ? <Scrawl>{s}</Scrawl> : s}
                            </span>
                        ))}
                    </React.Fragment>
                ))}
            </div>
        </PaperSheet>
    );
}

export function ScreenShifts() {
    return (
        <Phone title="My Shifts" badge={<Chip tone="ok">Published</Chip>}>
            <Card label="Today · Thu 13 Nov" edge="brand">
                <Row strong left="Barista · 7:00 – 3:00" right={<Chip tone="ok">On shift</Chip>} />
                <Row left="Tasks" right={<span className="text-[12px] text-[hsl(var(--muted-foreground))]">4 of 6 done</span>} />
            </Card>
            <Card label="Fri 14 Nov">
                <Row strong left="Barista · 7:00 – 3:00" />
                <Row left="Opening checklist · 6 tasks" />
            </Card>
            <Card label="Sat 15 Nov" edge="pending">
                <Row strong left="Barista · 8:00 – 4:00" right={<Chip tone="pending">Swap</Chip>} />
                <Row left="With Tom · waiting for the manager" />
            </Card>
        </Phone>
    );
}

/* ── 2. The fridge log ─────────────────────────────────────────────────────── */

export function PaperFridgeLog({ className, tilt }: { className?: string; tilt?: number }) {
    const rows: Array<[string, string, string, string]> = [
        ["7:10", "3.1", "4.0", "PS"],
        ["11:00", "3.4", "", ""],
        ["15:05", "", "6.2", "JB"],
    ];
    return (
        <PaperSheet className={cn("w-[min(400px,86vw)] p-5 sm:p-6", className)} tilt={tilt}>
            <div className="mx-auto -mt-8 mb-3 h-6 w-24 rounded-md bg-[hsl(215_14%_70%)]" aria-hidden="true" />
            <p className="text-sm font-bold uppercase tracking-wide">Cool room temperature log</p>
            <p className="mt-0.5 text-xs">Keep below 5 °C · initial every check</p>
            <div className="mt-3 grid grid-cols-4 text-xs">
                {["Time", "Fridge 1", "Fridge 2", "Init."].map((h) => (
                    <span key={h} className="border-b border-[hsl(40_15%_78%)] py-1.5 font-bold">{h}</span>
                ))}
                {rows.flatMap((r, i) =>
                    r.map((c, j) => (
                        <span key={`${i}-${j}`} className="border-b border-[hsl(40_15%_86%)] py-2.5">
                            {c === "" ? <span className="text-[hsl(40_10%_60%)]">—</span> : j === 2 && c === "6.2" ? <Scrawl>6.2 ??</Scrawl> : c}
                        </span>
                    )),
                )}
            </div>
            <Scrawl className="mt-3 block text-xs">Fridge 2 warm again — tell Sam</Scrawl>
        </PaperSheet>
    );
}

export function ScreenCompliance() {
    return (
        <Phone title="Compliance" active="More" badge={<Chip tone="pending">1 due</Chip>}>
            <Card label="Cool room · 11:00 check">
                <Row strong left="Fridge 1" right={<span className="text-[13px] font-semibold tabular-nums">3.4 °C</span>} />
                <Row strong left="Fridge 2" right={<span className="text-[13px] font-semibold tabular-nums">3.8 °C</span>} />
                <Row left="Priya · with photo" right={<Chip tone="ok">In range</Chip>} />
            </Card>
            <Card label="15:00 check" edge="pending">
                <Row strong left="Fridge 2" right={<span className="text-[13px] font-semibold tabular-nums text-[hsl(var(--danger-fg))]">6.2 °C</span>} />
                <Row left="Manager alerted" right={<Chip tone="bad">Over 5 °C</Chip>} />
            </Card>
            <Card label="Due next">
                <Row left="Hot-hold · 17:00" right={<Chip tone="neutral">Later</Chip>} />
            </Card>
        </Phone>
    );
}

/* ── 3. The takings docket ─────────────────────────────────────────────────── */

export function PaperDocket({ className, tilt }: { className?: string; tilt?: number }) {
    const lines: Array<[string, string]> = [
        ["OPENING FLOAT", "200.00"],
        ["CASH SALES", "412.10"],
        ["EFTPOS SALES", "872.50"],
        ["LESS SAFE DROP", "410.00"],
        ["CASH IN DRAWER", "202.10"],
    ];
    return (
        <PaperSheet className={cn("w-[min(270px,72vw)] px-5 pb-6 pt-5", className)} tilt={tilt}>
            {/* A POS docket is printed in a fixed-pitch face; this is measurement, not costume. */}
            <div className="font-mono text-[12px] leading-relaxed">
                <p className="text-center font-bold">SHIFT REPORT</p>
                <p className="text-center">REG 1 · CLERK 2 · 13/11</p>
                <p className="my-2 border-t border-dashed border-[hsl(40_15%_70%)]" />
                {lines.map(([k, v]) => (
                    <p key={k} className="flex justify-between gap-3"><span>{k}</span><span className="tabular-nums">{v}</span></p>
                ))}
                <p className="my-2 border-t border-dashed border-[hsl(40_15%_70%)]" />
                <p className="flex justify-between"><span>GST INCL</span><span className="tabular-nums">116.78</span></p>
            </div>
            <Scrawl className="mt-3 block text-xs">drop $2.10 short of cash sales?</Scrawl>
        </PaperSheet>
    );
}

export function ScreenSales() {
    return (
        <Phone title="Sales entry" badge={<Chip tone="pending">Waiting</Chip>}>
            <Card label="Docket · read from your photo" edge="brand">
                <Row left="Cash sales" right={<span className="text-[13px] font-semibold tabular-nums">$412.10</span>} />
                <Row left="Card sales" right={<span className="text-[13px] font-semibold tabular-nums">$872.50</span>} />
                <Row left="Safe drop" right={<span className="text-[13px] font-semibold tabular-nums">$410.00</span>} />
            </Card>
            <Card label="Safe drop against cash sales" edge="pending">
                <Row strong left="$2.10 short" right={<Chip tone="pending">Over your limit</Chip>} />
                <Row left="Your owner sees this before approving" />
            </Card>
            <Card label="Sent to the owner">
                <Row strong left="Mia Chen · $1,284.60" right={<Chip tone="pending">Waiting</Chip>} />
            </Card>
        </Phone>
    );
}

/* ── 4. The order notepad ──────────────────────────────────────────────────── */

export function PaperOrder({ className, tilt }: { className?: string; tilt?: number }) {
    const items: Array<[string, string, boolean?]> = [
        ["Full cream milk 2L", "x 24"],
        ["Lite milk 2L", "x 12"],
        ["Oat milk 1L", "x 18", true],
        ["Thickened cream", "x 6"],
        ["Butter 250g", "?"],
    ];
    return (
        <PaperSheet className={cn("w-[min(320px,80vw)] overflow-hidden pb-5", className)} tilt={tilt}>
            <div className="h-4 bg-[hsl(0_50%_60%)]/80" aria-hidden="true" />
            <div className="px-5 pt-3">
                <p className="text-sm font-bold">Dairy — Thurs</p>
                <ul className="mt-2 text-[13px]">
                    {items.map(([name, qty, crossed]) => (
                        <li key={name} className="flex justify-between gap-3 border-b border-[hsl(210_40%_86%)] py-2">
                            {crossed ? <Struck>{name}</Struck> : <span>{name}</span>}
                            {qty === "?" ? <Scrawl>?</Scrawl> : <span className="tabular-nums">{qty}</span>}
                        </li>
                    ))}
                </ul>
                <Scrawl className="mt-2 block text-xs">ring supplier before 11</Scrawl>
            </div>
        </PaperSheet>
    );
}

export function ScreenOrder() {
    const items: Array<[string, number, string]> = [
        ["Full cream milk 2L", 24, "min 12 · max 30"],
        ["Lite milk 2L", 12, "min 6 · max 18"],
        ["Oat milk 1L", 18, "min 12 · max 24"],
        ["Butter 250g", 8, "min 4 · max 10"],
    ];
    return (
        <Phone title="Orders · Dairy" active="More" badge={<Chip tone="info">Key items</Chip>}>
            {items.map(([name, qty, range]) => (
                <Card key={name}>
                    <Row strong left={name} right={<span className="inline-flex h-7 min-w-10 items-center justify-center rounded-md border border-[hsl(var(--border))] px-2 text-[13px] font-semibold tabular-nums">{qty}</span>} />
                    <Row left={<span className="text-[12px] text-[hsl(var(--muted-foreground))]">{range}</span>} />
                </Card>
            ))}
            <div className="rounded-lg bg-[hsl(var(--brand))] py-2.5 text-center text-[13px] font-semibold text-white">Send order</div>
        </Phone>
    );
}

/* ── 5. The closing checklist ──────────────────────────────────────────────── */

export function PaperChecklist({ className, tilt }: { className?: string; tilt?: number }) {
    const tasks: Array<[string, "done" | "skip" | "open"]> = [
        ["Coffee machine back-flushed", "done"],
        ["Floors mopped", "done"],
        ["Bins out", "skip"],
        ["Fridge seals wiped", "open"],
        ["Till counted", "done"],
    ];
    return (
        <PaperSheet className={cn("w-[min(360px,84vw)] p-5 sm:p-6", className)} tilt={tilt}>
            <p className="text-sm font-bold uppercase tracking-wide">Closing checklist</p>
            <ul className="mt-3 space-y-2 text-[13px]">
                {tasks.map(([t, s]) => (
                    <li key={t} className="flex items-center gap-2.5">
                        <span className="grid h-4 w-4 shrink-0 place-items-center border border-[hsl(222_20%_40%)]">{s === "done" && <Check size={12} strokeWidth={3} aria-label="done" />}</span>
                        {s === "skip" ? <Struck>{t}</Struck> : <span>{t}</span>}
                    </li>
                ))}
            </ul>
            <Scrawl className="mt-3 block text-xs">who closed Tues?? no initials</Scrawl>
        </PaperSheet>
    );
}

export function ScreenChecklist() {
    return (
        <Phone title="Closing tasks" badge={<Chip tone="pending">2 left</Chip>}>
            <Card label="Fri 14 Nov · Josh">
                <Row left="Machine flushed" right={<Chip tone="ok">Done</Chip>} />
                <Row left="Floors mopped" right={<Chip tone="ok">Done</Chip>} />
                <Row left="Bins out" right={<Chip tone="neutral">N/A</Chip>} />
                <Row strong left="Fridge seals wiped" right={<Chip tone="pending">Required</Chip>} />
                <Row strong left="Sales entry" right={<Chip tone="pending">Required</Chip>} />
            </Card>
            <Card edge="pending">
                <Row strong left="Clock-out waits for these two" />
                <Row left="The kiosk tells Josh why" />
            </Card>
        </Phone>
    );
}

/* ── The app on the home screen ────────────────────────────────────────────── */

export function ScreenInstall({ icon }: { icon: React.ReactNode }) {
    return (
        <Phone title="Install RetailOps AU" bar={false}>
            <Card label="iPhone · Safari">
                <Row strong left="Share, then Add to Home Screen" />
            </Card>
            <Card label="Android · Chrome">
                <Row strong left="Menu (three dots), then Install app" />
            </Card>
            <Card label="Then, on your home screen" edge="brand">
                <div className="mt-1 flex items-center gap-3">
                    <span className="h-12 w-12 shrink-0 overflow-hidden rounded-[22%]">{icon}</span>
                    <div className="min-w-0">
                        <p className="text-[13px] font-semibold">RetailOps AU</p>
                        <p className="text-[12px] text-[hsl(var(--muted-foreground))]">Opens straight to your shifts</p>
                    </div>
                </div>
            </Card>
            <Card>
                <Row left="Allow notifications" right={<Chip tone="ok">On</Chip>} />
                <Row left="New roster, swaps and approvals" />
            </Card>
        </Phone>
    );
}
