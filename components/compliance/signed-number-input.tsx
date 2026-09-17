"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { normaliseSignedNumber } from "@/lib/compliance-units";

/* ============================================
   SignedNumberInput — a reading, its sign, and its unit

   A phone's numeric keypad has no minus key, so a freezer at −18 °C could
   not be logged from the kiosk or a staff phone at all. The sign is a
   two-button switch beside the number instead of a character inside it: the
   magnitude is typed on the keypad, the direction is a tap, and the unit sits
   in the box so nobody has to remember what "3" was a measure of.

   The box is a text input with a numeric keypad hint, not `type="number"`.
   A number input hands React "" for a half-typed "-" and then "-1" for the
   next keystroke; the old code stripped that minus as noise and the reading
   came out positive, so on a laptop keyboard the sign could never be typed.
   Here every keystroke is seen: a typed minus is the same as tapping "−",
   and anything that is not a digit or a point is dropped as it is typed.

   The stored value stays a plain ASCII number string ("-18", "3.5") — the
   validation engine and the reports read it exactly as before.
   ============================================ */

interface SignedNumberInputProps {
    value: string;
    onChange: (value: string) => void;
    /** Written inside the box after the figure: "°C", "kg", "$". */
    unit?: string | null;
    /** Offer the +/− switch. Off for weights and money, which are never negative. */
    allowNegative?: boolean;
    /** Whole numbers only (a count) get the numeric keypad; everything else the decimal one. */
    integer?: boolean;
    disabled?: boolean;
    id?: string;
    placeholder?: string;
    "aria-label"?: string;
    "aria-invalid"?: boolean;
    className?: string;
    /** Compact rows inside a grid table. */
    size?: "default" | "sm";
}

/** The magnitude as typed, reduced to digits and at most one decimal point. */
function cleanMagnitude(raw: string, integer: boolean): string {
    const digitsAndPoints = raw.replace(/[^\d.]/g, "");
    if (integer) return digitsAndPoints.replace(/\./g, "");
    const firstPoint = digitsAndPoints.indexOf(".");
    if (firstPoint === -1) return digitsAndPoints;
    return digitsAndPoints.slice(0, firstPoint + 1) + digitsAndPoints.slice(firstPoint + 1).replace(/\./g, "");
}

export function SignedNumberInput({
    value,
    onChange,
    unit,
    allowNegative = false,
    integer = false,
    disabled,
    id,
    placeholder,
    className,
    size = "default",
    ...aria
}: SignedNumberInputProps) {
    const normalised = normaliseSignedNumber(value);
    const storedNegative = normalised.startsWith("-");
    const magnitude = storedNegative ? normalised.slice(1) : normalised;

    // A sign chosen before any digits exist has no value to live in ("-" alone
    // is not a reading), so it is kept here until the first digit arrives.
    // Without this, tapping "−" and then typing 18 logged +18.
    const [pendingNegative, setPendingNegative] = React.useState(false);
    const negative = allowNegative && (magnitude === "" ? pendingNegative : storedNegative);

    const compose = (sign: boolean, mag: string) => (mag === "" ? "" : sign ? `-${mag}` : mag);

    const setSign = (isNeg: boolean) => {
        setPendingNegative(isNeg);
        onChange(compose(isNeg, magnitude));
    };

    const handleTyped = (raw: string) => {
        // A minus typed on a keyboard (ASCII or the typographic one a phone
        // offers) is the sign switch by another route; a plus is the other.
        const typedNegative = /^\s*[-−‐‑‒–—]/.test(raw);
        const typedPositive = /^\s*\+/.test(raw);
        const sign = allowNegative && (typedNegative || (negative && !typedPositive));
        setPendingNegative(sign);
        onChange(compose(sign, cleanMagnitude(raw, integer)));
    };

    const boxHeight = size === "sm" ? "h-8" : "h-11 sm:h-9";
    const text = size === "sm" ? "text-xs" : "text-base sm:text-sm";

    return (
        <div className={cn("flex items-stretch gap-1.5", className)}>
            {allowNegative && (
                // Two states, both always visible, so the reading's direction is
                // never a character someone has to notice is missing.
                <div
                    role="group"
                    aria-label="Sign"
                    className={cn("grid shrink-0 grid-cols-2 rounded-lg border border-slate-200 bg-slate-50 p-0.5", boxHeight)}
                >
                    {([["+", false], ["−", true]] as const).map(([glyph, isNeg]) => (
                        <button
                            key={glyph}
                            type="button"
                            disabled={disabled}
                            aria-pressed={negative === isNeg}
                            aria-label={isNeg ? "Below zero" : "Above zero"}
                            onClick={() => setSign(isNeg)}
                            className={cn(
                                "rounded-md px-2.5 font-bold transition-all",
                                size === "sm" ? "text-xs" : "text-sm",
                                negative === isNeg
                                    ? isNeg
                                        ? "bg-white text-[hsl(var(--info-fg))] shadow-sm"
                                        : "bg-white text-slate-800 shadow-sm"
                                    : "text-slate-400 hover:text-slate-700",
                                disabled && "cursor-default opacity-70"
                            )}
                        >
                            {glyph}
                        </button>
                    ))}
                </div>
            )}

            <div className="relative min-w-0 flex-1">
                <input
                    id={id}
                    type="text"
                    // The keypad is for the magnitude; the sign is the switch.
                    inputMode={integer ? "numeric" : "decimal"}
                    autoComplete="off"
                    value={magnitude}
                    disabled={disabled}
                    placeholder={placeholder}
                    onChange={e => handleTyped(e.target.value)}
                    aria-label={aria["aria-label"]}
                    aria-invalid={aria["aria-invalid"]}
                    className={cn(
                        "w-full rounded-lg border border-slate-200 bg-white px-3 text-right tabular-nums text-slate-800 transition-all",
                        "focus:border-[hsl(var(--brand))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20",
                        "disabled:cursor-not-allowed disabled:opacity-60",
                        boxHeight,
                        text,
                        unit && (size === "sm" ? "pr-8" : "pr-11")
                    )}
                />
                {unit && (
                    <span
                        aria-hidden="true"
                        className={cn(
                            "pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-semibold text-slate-500",
                            size === "sm" ? "text-[10px]" : "text-xs"
                        )}
                    >
                        {unit}
                    </span>
                )}
            </div>
        </div>
    );
}
