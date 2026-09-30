/**
 * "When" the way a manager says it: Today 21:43 · Yesterday 09:12 ·
 * Thu 18 Sept · 18 Sept 25.
 *
 * The compliance hub shows dozens of timestamps in small rows — last logged,
 * submitted at, waiting since — and a full `25/09/2026, 9:43:12 pm` on each
 * is what made those rows wrap on a phone. This keeps the part that answers
 * the question ("was it done today?") and drops the rest. Pure, browser-
 * local, no timezone maths: it labels an instant relative to the device's
 * own day, which for staff in the venue is the business day.
 */

const TIME: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hour12: false };

function dayKey(d: Date): string {
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export function whenLabel(iso: string | null | undefined, now: Date = new Date()): string {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";

    const time = d.toLocaleTimeString("en-AU", TIME).replace(/[^\d:]/g, "");
    const today = dayKey(now);
    if (dayKey(d) === today) return `Today ${time}`;

    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (dayKey(d) === dayKey(yesterday)) return `Yesterday ${time}`;

    if (d.getFullYear() === now.getFullYear()) {
        return d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
    }
    return d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "2-digit" });
}

/**
 * The same, without the time: Today · Yesterday · Thu 18 Sept · 18 Sept 25.
 * For lists where only the day matters, such as the compliance log history.
 */
export function dayLabel(iso: string | null | undefined, now: Date = new Date()): string {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";

    if (dayKey(d) === dayKey(now)) return "Today";
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (dayKey(d) === dayKey(yesterday)) return "Yesterday";

    if (d.getFullYear() === now.getFullYear()) {
        return d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
    }
    return d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "2-digit" });
}
