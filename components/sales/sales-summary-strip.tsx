"use client";

import { cn, formatCurrency } from "@/lib/utils";

/* ============================================
   The period's takings in one card, replacing three stacked metric cards.

   On a phone the three cards cost three full rows to say three numbers. Here:
   the total, large, with the sale count; Cash and Card side by side on ONE
   line; and a thin split bar between them — how the money came in, which the
   three separate numbers never showed.

   One accent (DESIGN.md "The One Accent Rule"): cash is Ops Indigo, card the
   same blue at a light tint. No status hues — nothing here is a status.
   ============================================ */

interface SalesSummaryStripProps {
    cash: number | null | undefined;
    card: number | null | undefined;
    total: number | null | undefined;
    salesCount?: number | null;
    /**
     * compact — one line, for the pinned header once the page is scrolled
     * (sales-page.tsx): total, cash and card, and the split as a hairline.
     */
    variant?: "full" | "compact";
    className?: string;
}

function pct(part: number, whole: number): number {
    return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

export function SalesSummaryStrip({ cash, card, total, salesCount, variant = "full", className }: SalesSummaryStripProps) {
    const known = typeof total === "number";
    const c = cash ?? 0;
    const k = card ?? 0;
    const t = total ?? 0;
    const cashPct = pct(c, t);
    const cardPct = t > 0 ? 100 - cashPct : 0;

    if (variant === "compact") {
        return (
            <div className={cn("overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]", className)}>
                <div className="flex items-baseline gap-3 px-3.5 py-2">
                    <span className="text-base font-bold tabular-nums tracking-tight">{known ? formatCurrency(t) : "—"}</span>
                    <span className="ml-auto flex items-baseline gap-3 text-xs tabular-nums text-[hsl(var(--muted-foreground))]">
                        <span className="inline-flex items-center gap-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-[hsl(var(--brand))]" aria-hidden="true" />
                            Cash <span className="font-semibold text-[hsl(var(--foreground))]">{known ? formatCurrency(c) : "—"}</span>
                        </span>
                        <span className="inline-flex items-center gap-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-[hsl(var(--brand))]/30" aria-hidden="true" />
                            Card <span className="font-semibold text-[hsl(var(--foreground))]">{known ? formatCurrency(k) : "—"}</span>
                        </span>
                    </span>
                </div>
                {/* The split, as the card's bottom edge. */}
                <div className="flex h-[3px] bg-[hsl(var(--muted))]" aria-hidden="true">
                    {t > 0 && (
                        <>
                            <span className="h-full bg-[hsl(var(--brand))]" style={{ width: `${cashPct}%` }} />
                            <span className="h-full bg-[hsl(var(--brand))]/30" style={{ width: `${cardPct}%` }} />
                        </>
                    )}
                </div>
            </div>
        );
    }

    return (
        <section
            aria-label="Sales for this period"
            className={cn("rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4 md:p-5", className)}
        >
            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between md:gap-8">
                {/* The bottom line. */}
                <div>
                    <p className="text-sm text-[hsl(var(--muted-foreground))]">Total sales</p>
                    <p className="mt-0.5 flex items-baseline gap-2">
                        <span className="text-[1.75rem] font-bold leading-none tabular-nums tracking-tight md:text-3xl">
                            {known ? formatCurrency(t) : "—"}
                        </span>
                        {typeof salesCount === "number" && (
                            <span className="text-sm text-[hsl(var(--muted-foreground))]">
                                {salesCount} {salesCount === 1 ? "sale" : "sales"}
                            </span>
                        )}
                    </p>
                </div>

                {/* Cash and card: one line, always. */}
                <dl className="grid grid-cols-2 gap-x-6 md:min-w-[22rem]">
                    <div>
                        <dt className="flex items-center gap-1.5 text-sm text-[hsl(var(--muted-foreground))]">
                            <span className="h-2 w-2 rounded-full bg-[hsl(var(--brand))]" aria-hidden="true" />
                            Cash
                            {t > 0 && <span className="tabular-nums">· {cashPct}%</span>}
                        </dt>
                        <dd className="mt-0.5 text-lg font-semibold tabular-nums">{known ? formatCurrency(c) : "—"}</dd>
                    </div>
                    <div>
                        <dt className="flex items-center gap-1.5 text-sm text-[hsl(var(--muted-foreground))]">
                            <span className="h-2 w-2 rounded-full bg-[hsl(var(--brand))]/30" aria-hidden="true" />
                            Card
                            {t > 0 && <span className="tabular-nums">· {cardPct}%</span>}
                        </dt>
                        <dd className="mt-0.5 text-lg font-semibold tabular-nums">{known ? formatCurrency(k) : "—"}</dd>
                    </div>
                </dl>
            </div>

            {/* How it came in: cash against card. */}
            <div
                role="img"
                aria-label={t > 0 ? `Cash ${cashPct} percent, card ${cardPct} percent of sales` : "No sales yet"}
                className="mt-4 flex h-2 overflow-hidden rounded-full bg-[hsl(var(--muted))]"
            >
                {t > 0 && (
                    <>
                        <span className="h-full bg-[hsl(var(--brand))] transition-[width] duration-300 ease-out" style={{ width: `${cashPct}%` }} />
                        <span className="h-full bg-[hsl(var(--brand))]/30 transition-[width] duration-300 ease-out" style={{ width: `${cardPct}%` }} />
                    </>
                )}
            </div>
        </section>
    );
}
