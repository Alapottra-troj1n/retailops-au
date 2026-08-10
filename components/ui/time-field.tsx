"use client";

import * as React from "react";
import { Clock } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Searchable 24-hour time picker.
 *
 * Modelled on the shift start/end control in the roster pages, which is inline
 * JSX duplicated four times across app/{owner,manager}/roster/page.tsx (plus
 * four more near-copies in components/attendance/manual-entry-modal.tsx). This
 * is the shared version; those sites can adopt it later.
 *
 * Deliberately NOT `<input type="time">`. That control renders in the BROWSER's
 * locale, so a machine set to en-US shows an AM/PM picker no matter what the
 * application wants, and the format cannot be forced from HTML, CSS or `lang`.
 *
 * Three things it fixes versus the roster original:
 *   1. Search state is per-instance. The roster shares one `timeSearch` between
 *      the start and end fields, so text typed while picking a start time
 *      persists into the end-time dropdown.
 *   2. Off-grid values are selectable. The roster lists only 15-minute
 *      increments, so a stored 09:07 shows in the trigger but matches no
 *      option — nothing highlights and auto-scroll does nothing. Here an
 *      off-grid value is pinned to the top of the list, and typing an exact
 *      time offers it directly. That matters for a visitor register, where the
 *      real arrival minute is the point.
 *   3. Escape closes it.
 */

/** 15-minute grid across 24 hours — 96 options, matching the roster picker. */
export const TIME_OPTIONS: string[] = Array.from({ length: 24 * 4 }, (_, i) => {
    const hours = Math.floor(i / 4).toString().padStart(2, "0");
    const minutes = ((i % 4) * 15).toString().padStart(2, "0");
    return `${hours}:${minutes}`;
});

/**
 * Pad a partial digit entry out to a real HH:mm and clamp it to a valid clock.
 *
 * Typing is positional, the way people abbreviate a time:
 *   "9" → 09:00   "14" → 14:00   "143" → 14:30   "1430" → 14:30
 * Out-of-range values clamp (25 → 23, :75 → :59).
 */
export function normaliseTimeDigits(digits: string): string {
    if (digits.length === 0) return "";

    let hh: string;
    let mm: string;

    if (digits.length === 1) {
        hh = digits.padStart(2, "0");
        mm = "00";
    } else if (digits.length === 2) {
        hh = digits;
        mm = "00";
    } else {
        hh = digits.slice(0, 2);
        // A single minute digit is the TENS digit — "143" means 14:30, not 14:03.
        mm = digits.slice(2).padEnd(2, "0");
    }

    const h = Math.min(23, Number(hh));
    const m = Math.min(59, Number(mm));

    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** True for a well-formed 24-hour HH:mm. */
export function isValidTimeString(value: string): boolean {
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/**
 * Interpret typed digits as an exact time, WITHOUT clamping.
 *
 * normaliseTimeDigits clamps, which is right while someone is typing into a
 * masked field but wrong here: "9999" would clamp to 23:59 and the picker would
 * cheerfully offer a time nobody asked for. Garbage should match nothing.
 */
function exactTypedTime(digits: string): string | null {
    if (digits.length < 3 || digits.length > 4) return null;

    const hh = Number(digits.slice(0, 2));
    const mm = digits.slice(2).padEnd(2, "0");   // "143" → minutes "30", not "03"

    if (hh > 23 || Number(mm) > 59) return null;
    return `${String(hh).padStart(2, "0")}:${mm}`;
}

/**
 * Build the option list for a given search term and current value.
 *
 * Exported for testing — the matching and ordering rules are the part worth
 * pinning down.
 *
 * Matching:
 *   "14:"  → substring, so 14:00-14:45; ":30" finds every half-hour
 *   "14"   → prefix on the compact form, so 14:xx only — NOT 01:40, which a
 *            loose substring match would wrongly include
 *   "9"    → padded to "09", so the 09:xx hour
 */
export function buildTimeOptions(search: string, value: string): string[] {
    const term = search.trim();
    const digits = term.replace(/\D/g, "");

    let matches: string[];
    if (!term) {
        matches = TIME_OPTIONS;
    } else if (term.includes(":")) {
        matches = TIME_OPTIONS.filter((t) => t.includes(term));
    } else if (digits) {
        const prefix = digits.length === 1 ? digits.padStart(2, "0") : digits;
        matches = TIME_OPTIONS.filter((t) => t.replace(":", "").startsWith(prefix));
    } else {
        matches = [];
    }

    const pinned: string[] = [];

    // An exact typed time that is not on the 15-minute grid — offer it anyway.
    const typed = exactTypedTime(digits);
    if (typed && !matches.includes(typed)) pinned.push(typed);

    // The current value, so it stays visible and highlightable even when
    // off-grid. Only when nothing is typed — searching "14" should not surface
    // an unrelated 09:07 just because it happens to be selected.
    if (!term && value && isValidTimeString(value) && !matches.includes(value)) {
        pinned.push(value);
    }

    return [...pinned, ...matches];
}

interface TimeSearchPickerProps {
    /** HH:mm, 24-hour. */
    value: string;
    onChange: (value: string) => void;
    /** Called when "Now" is pressed. The caller supplies the current time —
     *  this component has no opinion about which timezone that means. */
    onSelectNow?: () => void;
    disabled?: boolean;
    id?: string;
    className?: string;
    placeholder?: string;
}

export function TimeSearchPicker({
    value,
    onChange,
    onSelectNow,
    disabled,
    id,
    className,
    placeholder = "Select time",
}: TimeSearchPickerProps) {
    const [open, setOpen] = React.useState(false);
    const [search, setSearch] = React.useState("");

    const options = React.useMemo(() => buildTimeOptions(search, value), [search, value]);

    const close = React.useCallback(() => {
        setOpen(false);
        setSearch("");
    }, []);

    const select = (time: string) => {
        onChange(time);
        close();
    };

    return (
        <div className={cn("relative", className)}>
            <button
                id={id}
                type="button"
                disabled={disabled}
                onClick={() => setOpen((o) => !o)}
                className={cn(
                    "flex h-10 w-full items-center justify-between rounded-lg border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm transition-all",
                    "focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]/20 focus:border-[hsl(var(--brand))]",
                    disabled && "opacity-50 cursor-not-allowed"
                )}
            >
                <span className={cn(!value && "text-[hsl(var(--muted-foreground))]")}>
                    {value || placeholder}
                </span>
                <Clock size={14} className="text-[hsl(var(--muted-foreground))]" />
            </button>

            {open && (
                <>
                    {/* Click-outside scrim, matching the roster picker's approach. */}
                    <div className="fixed inset-0 z-60" onClick={close} />

                    <div
                        className="absolute top-full left-0 mt-1 w-full z-61 flex flex-col overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-2xl animate-in slide-in-from-top-1 duration-150"
                        onKeyDown={(e) => {
                            if (e.key === "Escape") {
                                e.stopPropagation();
                                close();
                            }
                            if (e.key === "Enter" && options.length > 0) {
                                e.preventDefault();
                                select(options[0]);
                            }
                        }}
                    >
                        <div className="sticky top-0 flex items-center gap-2 border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))]/30 p-2">
                            <input
                                autoFocus
                                type="text"
                                inputMode="numeric"
                                placeholder="Search time…"
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                className="h-8 w-full rounded-md border border-[hsl(var(--input))] bg-[hsl(var(--background))] px-2 text-xs focus:outline-none focus:ring-1 focus:ring-[hsl(var(--brand))]/40"
                            />
                            {onSelectNow && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        onSelectNow();
                                        close();
                                    }}
                                    className="h-8 shrink-0 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2.5 text-[10px] font-semibold uppercase tracking-wide hover:bg-[hsl(var(--muted))]"
                                >
                                    Now
                                </button>
                            )}
                        </div>

                        <div
                            className="max-h-48 overflow-y-auto p-1"
                            ref={(el) => {
                                // Scroll the selected row into view once per open.
                                if (el && !el.dataset.scrolled) {
                                    const selected = el.querySelector('[data-selected="true"]');
                                    if (selected) selected.scrollIntoView({ block: "center" });
                                    el.dataset.scrolled = "true";
                                }
                            }}
                        >
                            {options.length === 0 ? (
                                <p className="px-3 py-4 text-center text-xs text-[hsl(var(--muted-foreground))]">
                                    No matching time
                                </p>
                            ) : (
                                options.map((time) => (
                                    <button
                                        key={time}
                                        type="button"
                                        onClick={() => select(time)}
                                        data-selected={value === time}
                                        className={cn(
                                            "w-full rounded-lg px-3 py-2 text-left text-xs transition-colors",
                                            value === time
                                                ? "bg-[hsl(var(--brand))] text-white"
                                                : "text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]"
                                        )}
                                    >
                                        {time}
                                    </button>
                                ))
                            )}
                        </div>
                    </div>
                </>
            )}
        </div>
    );
}
