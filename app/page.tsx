"use client";

import * as React from "react";
import Link from "next/link";
import Image from "next/image";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
    ArrowRight,
    BarChart3,
    BellRing,
    CalendarClock,
    ClipboardCheck,
    Download,
    FileCheck2,
    GraduationCap,
    KeyRound,
    MonitorSmartphone,
    Receipt,
    ShieldCheck,
    Store,
    UserPlus,
    Users,
    Wallet,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { usePWA } from "@/hooks/use-pwa";
import { IosInstallPrompt } from "@/components/pwa/ios-install-prompt";
import { PwaInstallBanner } from "@/components/pwa/pwa-install-banner";
import {
    PaperChecklist,
    PaperDocket,
    PaperFridgeLog,
    PaperOrder,
    PaperRoster,
    ScreenChecklist,
    ScreenCompliance,
    ScreenOrder,
    ScreenSales,
    ScreenInstall,
    ScreenShifts,
} from "@/components/landing/paper-and-screens";

/*
 * Inside the installed app the marketing page never shows: go straight to sign
 * in. Runs as the HTML is parsed, before the page paints. Signed-in people
 * never reach "/" (the middleware sends them to their dashboard), and new
 * installs start at /app (public/manifest.json); this covers installs made
 * before that, which iOS keeps pointed at "/".
 */
const STANDALONE_REDIRECT = `try{if(window.matchMedia('(display-mode: standalone)').matches||window.navigator.standalone===true){window.location.replace('/login')}}catch(e){}`;

const EASE = [0.16, 1, 0.3, 1] as const;

/* ── The swaps: each paper thing and the screen that replaces it ───────────── */

const SWAPS = [
    {
        id: "roster",
        tab: "The roster",
        paper: "Pinned by the till, fixed in pen",
        title: "Publish the week once. Everyone has it.",
        points: [
            "Build from templates and publish; every shift lands on the right phone with a push.",
            "Staff swap or hand off shifts in the app, and you approve the change.",
            "Availability and leave show on the roster before you assign anyone.",
        ],
        Paper: PaperRoster,
        Screen: ScreenShifts,
    },
    {
        id: "fridge",
        tab: "The fridge log",
        paper: "On a clipboard, with gaps",
        title: "Compliance logs that get done on the day.",
        points: [
            "Your own templates — temperatures, cleaning, deliveries — attached to the shift.",
            "A reading out of range is flagged at once, with the photo that proves it.",
            "A record you can show an inspector, with who logged it and when.",
        ],
        Paper: PaperFridgeLog,
        Screen: ScreenCompliance,
    },
    {
        id: "docket",
        tab: "The takings docket",
        paper: "In the safe, added up by hand",
        title: "Takings from a photo of the docket.",
        points: [
            "Staff photograph the shift docket and safe-drop slip; the figures are read for them to check.",
            "A drawer over or short by your limit is flagged before anyone goes home.",
            "You approve each entry from your phone; only approved sales count in your totals.",
        ],
        Paper: PaperDocket,
        Screen: ScreenSales,
    },
    {
        id: "order",
        tab: "The order notepad",
        paper: "Scribbled, then phoned through",
        title: "The daily order, one category at a time.",
        points: [
            "Staff open one category — Dairy, Grocery, Liquor — and see only its products.",
            "Each item carries its min and max, so the count tells them what to order.",
            "Each order is recorded with who sent it and when, for you to check.",
        ],
        Paper: PaperOrder,
        Screen: ScreenOrder,
    },
    {
        id: "checklist",
        tab: "The closing checklist",
        paper: "Ticked, or not, by somebody",
        title: "Opening and closing tasks tied to the shift.",
        points: [
            "Each shift brings its own checklist to the person working it.",
            "Required tasks must be done, or marked not done with a reason.",
            "Clock-out waits until they are, and the kiosk says why.",
        ],
        Paper: PaperChecklist,
        Screen: ScreenChecklist,
    },
] as const;

/* ── Everything else it runs, grouped the way an owner thinks about it ─────── */

const MODULES: Array<{ group: string; items: Array<{ icon: React.ReactNode; name: string; text: string }> }> = [
    {
        group: "People and time",
        items: [
            { icon: <KeyRound size={18} />, name: "Kiosk clock-in", text: "A shared tablet by the door; each person clocks in and out with their own PIN." },
            { icon: <UserPlus size={18} />, name: "Team onboarding", text: "Invite by email; staff add their own bank, super and emergency contact details." },
            { icon: <CalendarClock size={18} />, name: "Leave and availability", text: "Requests with certificates attached, decided by a manager — or by you, for a manager's own leave." },
            { icon: <Users size={18} />, name: "Roles and permissions", text: "Owner, manager, supervisor and staff, plus your own roles built module by module." },
        ],
    },
    {
        group: "Pay and money",
        items: [
            { icon: <Wallet size={18} />, name: "Timesheets and payroll", text: "Hours from the kiosk become timesheets; weekend and public-holiday rates by state." },
            { icon: <FileCheck2 size={18} />, name: "Xero", text: "Send approved payroll to Xero instead of keying it in again." },
            { icon: <Receipt size={18} />, name: "Sales", text: "Takings by day and by clerk, from staff entries you have approved." },
            { icon: <BarChart3 size={18} />, name: "Labour against takings", text: "See what each day cost in wages next to what it took." },
        ],
    },
    {
        group: "Running the venue",
        items: [
            { icon: <GraduationCap size={18} />, name: "Training", text: "Courses with quizzes and refreshers, assigned to the people who need them." },
            { icon: <Store size={18} />, name: "Visitor register", text: "Contractors and visitors sign in on the kiosk, no account needed." },
            { icon: <BellRing size={18} />, name: "Notifications", text: "Pushes for new rosters, approvals waiting, and tasks still open near the end of a shift." },
            { icon: <ShieldCheck size={18} />, name: "Audit trail", text: "Every privileged change recorded; view the app as any staff member, read-only." },
        ],
    },
];

/* ── Pieces ────────────────────────────────────────────────────────────────── */

function Mark({ small = false }: { small?: boolean }) {
    return (
        <span className="flex items-center gap-2.5">
            <span className={cn("grid place-items-center rounded-lg bg-[hsl(var(--brand))] font-bold text-white", small ? "h-8 w-8 text-[11px]" : "h-9 w-9 text-xs")}>AP</span>
            <span className={cn("whitespace-nowrap font-bold tracking-tight", small ? "text-base" : "max-[419px]:sr-only text-lg")}>AU Payroll</span>
        </span>
    );
}

const btnBase =
    "inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-[background-color,box-shadow,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--brand)/0.3)] focus-visible:ring-offset-2 active:scale-[0.98]";
const btnPrimary = cn(btnBase, "bg-[hsl(var(--brand))] text-white shadow-sm hover:bg-[hsl(var(--brand-hover))] hover:shadow-md");
const btnOutline = cn(btnBase, "border border-[hsl(var(--border))] bg-[hsl(var(--card))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]");
const btnGhost = cn(btnBase, "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]");

/** The signature: choose a piece of paper; its screen rises over it. */
function SwapStage({ index, compact = false }: { index: number; compact?: boolean }) {
    const reduce = useReducedMotion();
    const swap = SWAPS[index];
    const { Paper, Screen } = swap;
    return (
        <div className={cn("relative mx-auto grid w-full place-items-center", compact ? "min-h-[min(820px,215vw)] sm:min-h-[640px]" : "min-h-[min(860px,225vw)] sm:min-h-[680px]")}>
            <AnimatePresence mode="popLayout" initial={false}>
                <motion.div
                    key={`paper-${swap.id}`}
                    className="absolute left-0 top-2 sm:left-2 sm:top-6"
                    initial={reduce ? false : { opacity: 0, y: 16, rotate: -1 }}
                    animate={{ opacity: 1, y: 0, rotate: 0 }}
                    exit={reduce ? { opacity: 0 } : { opacity: 0, y: -8, transition: { duration: 0.18 } }}
                    transition={{ duration: 0.45, ease: EASE }}
                >
                    <Paper tilt={-2.5} />
                </motion.div>
                <motion.div
                    key={`screen-${swap.id}`}
                    className="absolute bottom-0 right-0 sm:right-4"
                    initial={reduce ? false : { opacity: 0, y: 64 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduce ? { opacity: 0 } : { opacity: 0, y: 24, transition: { duration: 0.18 } }}
                    transition={{ duration: 0.6, ease: EASE, delay: reduce ? 0 : 0.12 }}
                >
                    <Screen />
                </motion.div>
            </AnimatePresence>
        </div>
    );
}

/* ── Page ──────────────────────────────────────────────────────────────────── */

export default function LandingPage() {
    const { isInstallable, installPWA, isIOS } = usePWA();
    const [showIosPrompt, setShowIosPrompt] = React.useState(false);
    const [showBanner, setShowBanner] = React.useState(false);
    // Opens on the fridge log: the hero has just shown the roster.
    const [active, setActive] = React.useState(1);
    const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
    
    React.useEffect(() => {
        if (!isInstallable) return;
        const timer = setTimeout(() => setShowBanner(true), 2500);
        return () => clearTimeout(timer);
    }, [isInstallable]);

    const handleInstall = async () => {
        if (isIOS) {
            // iOS cannot install from script; show the Share → Add to Home Screen steps.
            setShowIosPrompt(true);
            return;
        }
        await installPWA();
        setShowBanner(false);
    };

    // Arrow keys move along the tabs, as a tab list should.
    const onTabKey = (e: React.KeyboardEvent, i: number) => {
        const last = SWAPS.length - 1;
        const next = e.key === "ArrowRight" ? (i === last ? 0 : i + 1)
            : e.key === "ArrowLeft" ? (i === 0 ? last : i - 1)
            : e.key === "Home" ? 0 : e.key === "End" ? last : null;
        if (next === null) return;
        e.preventDefault();
        setActive(next);
        tabRefs.current[next]?.focus();
    };

    // Keep the chosen tab inside the scrolling strip on phones. Scrolls the
    // strip only, never the page (scrollIntoView would jump the window).
    const stripRef = React.useRef<HTMLDivElement | null>(null);
    React.useEffect(() => {
        const strip = stripRef.current;
        const tab = tabRefs.current[active];
        if (!strip || !tab || strip.scrollWidth <= strip.clientWidth) return;
        const left = tab.offsetLeft - strip.offsetLeft;
        if (left < strip.scrollLeft || left + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) {
            strip.scrollTo({ left: Math.max(0, left - 20), behavior: "smooth" });
        }
    }, [active]);

    const canInstall = isInstallable || isIOS;
    const swap = SWAPS[active];

    return (
        <div className="min-h-screen bg-[hsl(var(--background))] text-[hsl(var(--foreground))] selection:bg-[hsl(var(--brand)/0.18)] selection:text-[hsl(var(--foreground))]">
            <script dangerouslySetInnerHTML={{ __html: STANDALONE_REDIRECT }} />

            {/* Nav */}
            <header className="sticky top-0 z-40 border-b border-[hsl(var(--border))] bg-[hsl(var(--card))]/90 backdrop-blur-md">
                <nav className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-5 sm:px-8" aria-label="Main">
                    <Link href="/" className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--brand)/0.3)]" aria-label="AU Payroll home">
                        <Mark />
                    </Link>
                    <div className="hidden items-center gap-1 text-sm md:flex">
                        <a href="#paper" className={cn(btnGhost, "h-9 px-3")}>How it works</a>
                        <a href="#everything" className={cn(btnGhost, "h-9 px-3")}>Features</a>
                        <a href="#app" className={cn(btnGhost, "h-9 px-3")}>Install</a>
                        <Link href="/pricing" className={cn(btnGhost, "h-9 px-3")}>Pricing</Link>
                    </div>
                    <div className="flex items-center gap-2">
                        <Link href="/login" className={cn(btnGhost, "h-10 whitespace-nowrap px-3 text-sm sm:px-4")}>Sign in</Link>
                        <Link href="/register" className={cn(btnPrimary, "h-10 whitespace-nowrap px-4 text-sm")}>
                            Get started <ArrowRight size={16} aria-hidden="true" />
                        </Link>
                    </div>
                </nav>
            </header>

            <main>
                {/* First viewport: the paper, and the phone that replaces it */}
                <section className="mx-auto grid max-w-7xl items-center gap-12 px-5 pb-16 pt-12 sm:px-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-10 lg:pb-24 lg:pt-16">
                    <div className="max-w-xl">
                        <h1 className="text-[clamp(2.5rem,1.4rem+3.4vw,4.25rem)] font-bold leading-[1.02] tracking-[-0.035em]">
                            <span className="block">Roster the week.</span>
                            <span className="block">Run the day.</span>
                            <span className="block text-[hsl(var(--brand))]">All from one app.</span>
                        </h1>
                        <p className="mt-6 max-w-[34rem] text-lg leading-relaxed text-[hsl(var(--muted-foreground))] sm:text-xl">
                            For cafés, bars and independent grocers. The roster by the till, the fridge log on the clipboard, the docket in the safe — AU Payroll moves each one onto your team&apos;s phones, and puts the result in front of you.
                        </p>
                        <div className="mt-9 flex flex-col gap-3 sm:flex-row">
                            <Link href="/register" className={cn(btnPrimary, "h-12 rounded-xl px-6 text-base")}>
                                Get started <ArrowRight size={18} aria-hidden="true" />
                            </Link>
                            <Link href="/pricing" className={cn(btnOutline, "h-12 rounded-xl px-6 text-base")}>
                                See pricing
                            </Link>
                        </div>
                        <p className="mt-6 text-sm text-[hsl(var(--muted-foreground))]">
                            Already on a team?{" "}
                            <Link href="/login" className="font-medium text-[hsl(var(--brand))] underline-offset-4 hover:underline">Sign in</Link>
                            {canInstall && (
                                <>
                                    {" "}or{" "}
                                    <button type="button" onClick={handleInstall} className="font-medium text-[hsl(var(--brand))] underline-offset-4 hover:underline">
                                        install the app
                                    </button>
                                </>
                            )}
                            .
                        </p>
                    </div>

                    <div className="relative mx-auto w-full max-w-[640px]" aria-label="A paper roster beside the same week in the AU Payroll app" role="img">
                        <div className="relative min-h-[min(820px,215vw)] sm:min-h-[640px]">
                            <div className="animate-landing-rise absolute left-0 top-4 [--rise:10px]">
                                <PaperRoster tilt={-3} />
                            </div>
                            <div className="animate-landing-rise absolute bottom-0 right-0 [animation-delay:0.2s] sm:right-2">
                                <ScreenShifts />
                            </div>
                        </div>
                        <p className="mt-4 text-center text-xs text-[hsl(var(--muted-foreground))] lg:text-right">Sample venue: names and figures are illustrative.</p>
                    </div>
                </section>

                {/* The swaps */}
                <section id="paper" className="scroll-mt-16 border-y border-[hsl(var(--border))] bg-[hsl(var(--card))] py-20 lg:py-28">
                    <div className="mx-auto max-w-7xl px-5 sm:px-8">
                        <h2 className="max-w-3xl text-[clamp(2rem,1.4rem+2vw,3rem)] font-bold leading-[1.08] tracking-[-0.03em] [text-wrap:balance]">
                            Pick a piece of paper. Here is what replaces it.
                        </h2>

                        <div
                            ref={stripRef}
                            role="tablist"
                            aria-label="Paper the app replaces"
                            className="no-scrollbar -mx-5 mt-10 flex gap-2 overflow-x-auto px-5 pb-1 sm:mx-0 sm:flex-wrap sm:px-0"
                        >
                            {SWAPS.map((s, i) => {
                                const on = i === active;
                                return (
                                    <button
                                        key={s.id}
                                        ref={(el) => { tabRefs.current[i] = el; }}
                                        role="tab"
                                        id={`swap-tab-${s.id}`}
                                        aria-selected={on}
                                        aria-controls={`swap-panel-${s.id}`}
                                        tabIndex={on ? 0 : -1}
                                        onClick={() => setActive(i)}
                                        onKeyDown={(e) => onTabKey(e, i)}
                                        className={cn(
                                            "shrink-0 rounded-lg border px-4 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--brand)/0.3)]",
                                            on
                                                ? "border-[hsl(var(--brand))]/30 bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]"
                                                : "border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]",
                                        )}
                                    >
                                        <span className="block text-sm font-semibold">{s.tab}</span>
                                        <span className={cn("block text-xs", on ? "text-[hsl(var(--brand))]/80" : "text-[hsl(var(--muted-foreground))]")}>{s.paper}</span>
                                    </button>
                                );
                            })}
                        </div>

                        <div
                            role="tabpanel"
                            id={`swap-panel-${swap.id}`}
                            aria-labelledby={`swap-tab-${swap.id}`}
                            className="mt-10 grid items-center gap-10 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)] lg:gap-16"
                        >
                            <div>
                                <SwapStage index={active} compact />
                                <p className="mt-3 text-center text-xs text-[hsl(var(--muted-foreground))]">Sample venue: names and figures are illustrative.</p>
                            </div>
                            <div className="max-w-lg">
                                <h3 className="text-2xl font-bold leading-tight tracking-[-0.02em] sm:text-3xl">{swap.title}</h3>
                                <ul className="mt-6 space-y-4">
                                    {swap.points.map((p) => (
                                        <li key={p} className="flex gap-3 text-base leading-relaxed">
                                            <span className="mt-[0.6rem] h-1.5 w-1.5 shrink-0 rounded-full bg-[hsl(var(--brand))]" aria-hidden="true" />
                                            <span>{p}</span>
                                        </li>
                                    ))}
                                </ul>
                                <button
                                    type="button"
                                    onClick={() => setActive((active + 1) % SWAPS.length)}
                                    className={cn(btnOutline, "mt-8 h-10 px-4 text-sm")}
                                >
                                    Next: {SWAPS[(active + 1) % SWAPS.length].tab.replace(/^The /, "the ")} <ArrowRight size={16} aria-hidden="true" />
                                </button>
                            </div>
                        </div>
                    </div>
                </section>

                {/* Everything else */}
                <section id="everything" className="scroll-mt-16 py-20 lg:py-28">
                    <div className="mx-auto max-w-7xl px-5 sm:px-8">
                        <div className="grid gap-6 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] lg:gap-16">
                            <div>
                                <h2 className="text-[clamp(2rem,1.4rem+2vw,3rem)] font-bold leading-[1.08] tracking-[-0.03em] [text-wrap:balance]">
                                    And the rest of the week, in the same app.
                                </h2>
                                <p className="mt-5 max-w-sm text-base leading-relaxed text-[hsl(var(--muted-foreground))]">
                                    Hours, pay, leave and the people behind them, built for Australian venues: Saturday, Sunday and public-holiday rates set for your state.
                                </p>
                            </div>
                            <div className="grid gap-x-10 gap-y-12 sm:grid-cols-2 xl:grid-cols-3">
                                {MODULES.map((m) => (
                                    <div key={m.group}>
                                        <h3 className="border-b border-[hsl(var(--border))] pb-3 text-[11px] font-black uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]">{m.group}</h3>
                                        <dl className="divide-y divide-[hsl(var(--border))]">
                                            {m.items.map((it) => (
                                                <div key={it.name} className="flex gap-3 py-4">
                                                    <span className="mt-0.5 text-[hsl(var(--brand))]" aria-hidden="true">{it.icon}</span>
                                                    <div>
                                                        <dt className="text-[15px] font-semibold">{it.name}</dt>
                                                        <dd className="mt-1 text-sm leading-relaxed text-[hsl(var(--muted-foreground))]">{it.text}</dd>
                                                    </div>
                                                </div>
                                            ))}
                                        </dl>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                </section>

                {/* The app */}
                <section id="app" className="scroll-mt-16 border-y border-[hsl(var(--border))] bg-[hsl(var(--card))] py-20 lg:py-28">
                    <div className="mx-auto grid max-w-7xl items-center gap-14 px-5 sm:px-8 lg:grid-cols-2">
                        <div className="order-2 flex justify-center lg:order-1">
                            <ScreenInstall icon={<Image src="/icons/icon-192x192.png" alt="" width={96} height={96} priority className="h-full w-full" />} />
                        </div>
                        <div className="order-1 max-w-lg lg:order-2">
                            <h2 className="text-[clamp(2rem,1.4rem+2vw,3rem)] font-bold leading-[1.08] tracking-[-0.03em] [text-wrap:balance]">
                                On every phone, without an app store.
                            </h2>
                            <p className="mt-5 text-lg leading-relaxed text-[hsl(var(--muted-foreground))]">
                                Staff add AU Payroll to their home screen from the browser. It opens straight to their shifts, works one-handed mid-shift, and pushes the roster, swaps and approvals to them as they happen.
                            </p>
                            <ul className="mt-7 space-y-3 text-base">
                                <li className="flex items-center gap-3"><MonitorSmartphone size={18} className="text-[hsl(var(--brand))]" aria-hidden="true" />iPhone, Android and desktop</li>
                                <li className="flex items-center gap-3"><BellRing size={18} className="text-[hsl(var(--brand))]" aria-hidden="true" />Push notifications for rosters and approvals</li>
                                <li className="flex items-center gap-3"><ClipboardCheck size={18} className="text-[hsl(var(--brand))]" aria-hidden="true" />Owners approve from wherever they are</li>
                            </ul>
                            {canInstall ? (
                                <button type="button" onClick={handleInstall} className={cn(btnPrimary, "mt-9 h-12 rounded-xl px-6 text-base")}>
                                    <Download size={18} aria-hidden="true" /> Install the app
                                </button>
                            ) : (
                                <p className="mt-9 rounded-lg bg-[hsl(var(--muted))] px-4 py-3 text-sm text-[hsl(215_20%_40%)]">
                                    On your phone, open this page and choose <strong className="font-semibold text-[hsl(var(--foreground))]">Add to Home Screen</strong> from the browser menu.
                                </p>
                            )}
                        </div>
                    </div>
                </section>

                {/* Close */}
                <section className="py-24 lg:py-32">
                    <div className="mx-auto max-w-4xl px-5 text-center sm:px-8">
                        <h2 className="text-[clamp(2.25rem,1.5rem+3vw,4rem)] font-bold leading-[1.04] tracking-[-0.035em] [text-wrap:balance]">
                            Take the roster off the wall.
                        </h2>
                        <p className="mx-auto mt-5 max-w-xl text-lg leading-relaxed text-[hsl(var(--muted-foreground))]">
                            Register your business, invite your team by email, and publish your first week.
                        </p>
                        <div className="mt-9 flex flex-col justify-center gap-3 sm:flex-row">
                            <Link href="/register" className={cn(btnPrimary, "h-12 rounded-xl px-6 text-base")}>
                                Get started <ArrowRight size={18} aria-hidden="true" />
                            </Link>
                            <Link href="/pricing" className={cn(btnOutline, "h-12 rounded-xl px-6 text-base")}>
                                See pricing
                            </Link>
                        </div>
                    </div>
                </section>
            </main>

            <footer className="border-t border-[hsl(var(--border))]">
                <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-6 px-5 py-10 sm:flex-row sm:items-center sm:px-8">
                    <Mark small />
                    <nav className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-[hsl(var(--muted-foreground))]" aria-label="Footer">
                        <Link href="/pricing" className="hover:text-[hsl(var(--foreground))]">Pricing</Link>
                        <Link href="/login" className="hover:text-[hsl(var(--foreground))]">Sign in</Link>
                        <Link href="/register" className="hover:text-[hsl(var(--foreground))]">Get started</Link>
                    </nav>
                    <p className="text-sm text-[hsl(var(--muted-foreground))]">
                        © <span suppressHydrationWarning>{new Date().getFullYear()}</span> AU Payroll. Built by Bevarlabs.
                    </p>
                </div>
            </footer>

            <IosInstallPrompt isOpen={showIosPrompt} onClose={() => setShowIosPrompt(false)} />
            <PwaInstallBanner isVisible={showBanner} onInstall={handleInstall} onClose={() => setShowBanner(false)} />
        </div>
    );
}
