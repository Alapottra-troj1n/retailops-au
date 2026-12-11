import * as React from "react";
import { cn } from "@/lib/utils";
import { APP_NAME } from "@/lib/brand";

/**
 * The RetailOps AU mark: a shop awning over a tick, on a rounded tile.
 * The shopfront, and the day's work done.
 *
 * Drawn inline so it takes the brand colour from the CSS tokens, stays sharp at
 * every size and costs no request. The same drawing is rasterised into
 * public/icons/* and app/favicon.ico for the installed app and the browser tab.
 *
 * tone="brand"   — indigo tile, white glyph. On Paper, Card White and Mist.
 * tone="inverse" — white tile, indigo glyph. On the indigo sign-in panel, where a
 *                  brand tile would disappear into the ground.
 *
 * No hooks and no "use client": it renders in server and client components alike.
 */
export function BrandMark({
    tone = "brand",
    className,
    title,
}: {
    tone?: "brand" | "inverse";
    className?: string;
    /** Give a title only when the mark stands alone, with no name beside it. */
    title?: string;
}) {
    const tile = tone === "brand" ? "hsl(var(--brand))" : "#fff";
    const glyph = tone === "brand" ? "#fff" : "hsl(var(--brand))";

    return (
        <svg
            viewBox="0 0 64 64"
            className={cn("h-9 w-9 shrink-0", className)}
            role={title ? "img" : undefined}
            aria-label={title}
            aria-hidden={title ? undefined : true}
            focusable="false"
        >
            <rect width="64" height="64" rx="15" fill={tile} />
            {/* Awning: a trapezoid canopy ending in four scallops. */}
            <path
                d="M21 15.5h22l7.5 10.5a4.625 4.625 0 0 1-9.25 0a4.625 4.625 0 0 1-9.25 0a4.625 4.625 0 0 1-9.25 0a4.625 4.625 0 0 1-9.25 0z"
                fill={glyph}
                stroke={glyph}
                strokeWidth="3"
                strokeLinejoin="round"
            />
            {/* Its stripes, cut out in the tile colour. */}
            <path
                d="M37.5 14.5l3.75 11.5M32 14.5V26M26.5 14.5L22.75 26"
                fill="none"
                stroke={tile}
                strokeWidth="1.75"
                strokeLinecap="round"
            />
            {/* The tick. */}
            <path
                d="M24.5 43.5l5.5 5.5 10-11"
                fill="none"
                stroke={glyph}
                strokeWidth="4.75"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
}

/** "RetailOps AU" as type: the name in the text colour, the country in the accent. */
export function BrandWordmark({
    tone = "brand",
    className,
}: {
    tone?: "brand" | "inverse";
    className?: string;
}) {
    // Split on the last space so the two halves always spell APP_NAME exactly.
    const cut = APP_NAME.lastIndexOf(" ");
    const name = APP_NAME.slice(0, cut);
    const country = APP_NAME.slice(cut + 1);

    return (
        <span className={cn("whitespace-nowrap font-bold tracking-tight", className)}>
            {name}{" "}
            <span className={tone === "brand" ? "text-[hsl(var(--brand))]" : "text-white/70"}>{country}</span>
        </span>
    );
}

const lockupSizes = {
    sm: { mark: "h-8 w-8", word: "text-base", gap: "gap-2.5" },
    md: { mark: "h-9 w-9", word: "text-lg", gap: "gap-2.5" },
    lg: { mark: "h-10 w-10", word: "text-xl", gap: "gap-3" },
} as const;

/** Mark and wordmark together. `wordClassName` is for hiding the name responsively. */
export function BrandLockup({
    tone = "brand",
    size = "lg",
    className,
    wordClassName,
}: {
    tone?: "brand" | "inverse";
    size?: keyof typeof lockupSizes;
    className?: string;
    wordClassName?: string;
}) {
    const s = lockupSizes[size];
    return (
        <span className={cn("flex items-center", s.gap, className)}>
            <BrandMark tone={tone} className={s.mark} />
            <BrandWordmark tone={tone} className={cn(s.word, wordClassName)} />
        </span>
    );
}
