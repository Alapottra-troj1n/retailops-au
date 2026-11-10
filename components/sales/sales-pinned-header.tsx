"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { SalesSummaryStrip } from "./sales-summary-strip";

/* ============================================
   The top of the Sales page: the toolbar (passed as children) and the
   period's summary card.

   Phone (< 768 px): the toolbar is pinned while the days scroll. Once the
   full summary card has scrolled up under it, a one-line summary appears
   pinned beneath the toolbar. That line is laid OVER the list (absolute),
   not in the flow: swapping the card's height in place made the list jump
   under the thumb and, on a short list, flip back and forth.

   From 768 px: an ordinary row and the full card, nothing pinned.
   The scroller is the layout's <main> (DashboardLayout), not the window.
   ============================================ */

interface SalesPinnedHeaderProps {
    cash: number | null | undefined;
    card: number | null | undefined;
    total: number | null | undefined;
    salesCount?: number | null;
    children: React.ReactNode;
}

export function SalesPinnedHeader({ cash, card, total, salesCount, children }: SalesPinnedHeaderProps) {
    const barRef = React.useRef<HTMLDivElement>(null);
    const cardRef = React.useRef<HTMLDivElement>(null);
    const [pinned, setPinned] = React.useState(false);

    React.useEffect(() => {
        const bar = barRef.current;
        const full = cardRef.current;
        const scroller = bar?.closest("main");
        if (!bar || !full || !scroller) return;
        const phone = window.matchMedia("(max-width: 767px)");
        let frame = 0;
        const check = () => {
            frame = 0;
            setPinned(phone.matches && full.getBoundingClientRect().bottom <= bar.getBoundingClientRect().bottom + 1);
        };
        const onScroll = () => { if (!frame) frame = requestAnimationFrame(check); };
        scroller.addEventListener("scroll", onScroll, { passive: true });
        phone.addEventListener("change", check);
        check();
        return () => {
            scroller.removeEventListener("scroll", onScroll);
            phone.removeEventListener("change", check);
            if (frame) cancelAnimationFrame(frame);
        };
    }, []);

    return (
        <>
            <div
                ref={barRef}
                className={cn(
                    // Pinned to the very top of the scroller: the layout's <main> has
                    // 12 px (16 from 640) of top padding, which a top-0 bar sat
                    // below, letting the list show through above it. The bar
                    // covers that padding and puts it back inside itself.
                    "sticky -top-3 z-20 -mx-4 -mt-3 mb-3 bg-[hsl(var(--background))]/95 px-4 pb-3 pt-4 backdrop-blur-md sm:-top-4 sm:-mt-4 sm:pt-5",
                    "md:static md:mx-0 md:mt-0 md:mb-6 md:bg-transparent md:p-0 md:backdrop-blur-none",
                )}
            >
                {children}

                {/* Scrolled: the summary in one line, over the list. */}
                <div
                    aria-hidden={!pinned}
                    className={cn(
                        "absolute inset-x-0 top-full border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-4 pb-2.5 backdrop-blur-md md:hidden",
                        "transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none",
                        pinned ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-1 opacity-0",
                    )}
                >
                    <SalesSummaryStrip variant="compact" cash={cash} card={card} total={total} />
                </div>
            </div>

            <div ref={cardRef} className="mb-6">
                <SalesSummaryStrip cash={cash} card={card} total={total} salesCount={salesCount} />
            </div>
        </>
    );
}
