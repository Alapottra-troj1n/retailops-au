"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, GraduationCap, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { CONTENT_TYPE_LABEL } from "@/lib/training-rules";
import { apiGet } from "@/lib/api-client";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { CONTENT_ICON } from "@/components/training/content-icon";
import { StatusPill } from "@/components/training/status-pill";
import { TrainingViewer } from "@/components/training/training-viewer";
import { MY_TRAINING_KEY, formatDay, formatStamp, type MyTrainingCard, type MyTrainingData } from "@/components/training/types";

/**
 * "My Training" (PDF §7.3, §8): what the signed-in person has to do, overdue
 * first; then items meant for their role that nobody assigned; then what they
 * have finished. Tapping a card opens it in TrainingViewer.
 */
export function MyTraining() {
    const [openId, setOpenId] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const { data, isLoading, error } = useQuery<MyTrainingData>({
        queryKey: MY_TRAINING_KEY,
        queryFn: () => apiGet<MyTrainingData>("/training/me"),
    });

    // Search narrows every section at once; the stats above stay as the
    // person's real totals, not the filtered view.
    const terms = useMemo(() => searchTerms(query), [query]);
    const searching = terms.length > 0;
    const filtered = useMemo(() => {
        if (!data || !searching) return data;
        const keep = (cards: MyTrainingCard[]) => cards.filter(c => cardMatches(c, terms));
        return {
            ...data,
            overdue: keep(data.overdue),
            required: keep(data.required),
            completed: keep(data.completed),
            for_your_role: keep(data.for_your_role),
        };
    }, [data, terms, searching]);

    if (isLoading) {
        return (
            <div className="space-y-2.5">
                {[0, 1, 2].map(i => <div key={i} className="h-20 animate-pulse rounded-xl bg-[hsl(var(--muted))]" />)}
            </div>
        );
    }
    if (error) {
        return <p className="rounded-xl bg-[hsl(var(--danger-light))] p-4 text-sm text-[hsl(var(--danger-fg))]">{(error as Error).message}</p>;
    }
    if (!data || !filtered) return null;

    const todo = data.overdue.length + data.required.length;
    const nothing = todo === 0 && data.completed.length === 0 && data.for_your_role.length === 0;

    return (
        <div className="space-y-6">
            {nothing ? (
                <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-6 py-10 text-center">
                    <GraduationCap size={36} className="mx-auto mb-3 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
                    <p className="text-sm font-medium text-[hsl(var(--foreground))]">No training for you yet</p>
                    <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">When a manager assigns you training, it shows up here.</p>
                </div>
            ) : (
                <>
                    <div className="grid grid-cols-3 gap-2 sm:max-w-md">
                        <Stat label="To do" value={todo} />
                        <Stat label="Overdue" value={data.overdue.length} tone={data.overdue.length > 0 ? "danger" : undefined} />
                        <Stat label="Completed" value={data.completed.length} tone="success" />
                    </div>

                    <div className="relative sm:max-w-md">
                        <Search
                            size={16}
                            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]"
                            aria-hidden="true"
                        />
                        <input
                            type="search"
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            placeholder="Search training materials..."
                            aria-label="Search training materials"
                            className="w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] py-2.5 pl-9 pr-9 text-sm text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] outline-none focus:border-[hsl(var(--brand))] [&::-webkit-search-cancel-button]:hidden"
                        />
                        {query && (
                            <button
                                type="button"
                                onClick={() => setQuery("")}
                                aria-label="Clear search"
                                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                            >
                                <X size={16} />
                            </button>
                        )}
                    </div>

                    {searching && countCards(filtered) === 0 ? (
                        <p className="rounded-xl border border-dashed border-[hsl(var(--border))] px-4 py-6 text-center text-sm text-[hsl(var(--muted-foreground))]">
                            No training matches &ldquo;{query.trim()}&rdquo;
                        </p>
                    ) : (
                        <>
                            <Section title="Overdue" cards={filtered.overdue} onOpen={setOpenId} />
                            <Section title="Required" cards={filtered.required} onOpen={setOpenId}
                                empty={!searching && data.overdue.length === 0 ? "You're all caught up." : undefined} />
                            <Section title="For your role" hint="Not assigned to you, but useful for your job." cards={filtered.for_your_role} onOpen={setOpenId} />
                            <Section title="Completed" cards={filtered.completed} onOpen={setOpenId} />
                        </>
                    )}
                </>
            )}

            <TrainingViewer key={openId ?? "closed"} itemId={openId} onClose={() => setOpenId(null)} />
        </div>
    );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "danger" | "success" }) {
    return (
        <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2.5">
            <p className={cn(
                "text-xl font-semibold tabular-nums",
                tone === "danger" ? "text-[hsl(var(--danger-fg))]" : tone === "success" ? "text-[hsl(var(--success-fg))]" : "text-[hsl(var(--foreground))]"
            )}>{value}</p>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">{label}</p>
        </div>
    );
}

function Section({ title, hint, cards, onOpen, empty }: {
    title: string; hint?: string; cards: MyTrainingCard[]; onOpen: (id: string) => void; empty?: string;
}) {
    if (cards.length === 0 && !empty) return null;
    return (
        <section>
            <h2 className="text-base font-semibold text-[hsl(var(--foreground))]">
                {title} {cards.length > 0 && <span className="text-sm font-normal tabular-nums text-[hsl(var(--muted-foreground))]">{cards.length}</span>}
            </h2>
            {hint && <p className="text-xs text-[hsl(var(--muted-foreground))]">{hint}</p>}
            {cards.length === 0 ? (
                <p className="mt-2 rounded-xl border border-dashed border-[hsl(var(--border))] px-4 py-5 text-center text-sm text-[hsl(var(--muted-foreground))]">{empty}</p>
            ) : (
                <ul className="mt-2 space-y-2">
                    {cards.map(c => <TrainingCard key={c.item_id} card={c} onOpen={() => onOpen(c.item_id)} />)}
                </ul>
            )}
        </section>
    );
}

function TrainingCard({ card, onOpen }: { card: MyTrainingCard; onOpen: () => void }) {
    const { businessTimezone } = useBusinessTimezone();
    const Icon = CONTENT_ICON[card.content_type];
    const meta = [
        card.category,
        card.estimated_minutes ? `${card.estimated_minutes} min` : null,
        card.has_quiz ? "Quiz" : null,
        card.status === "completed"
            ? `Completed ${formatStamp(card.completed_at, businessTimezone)}${card.due_date ? ` · refresher ${formatDay(card.due_date)}` : ""}`
            : card.due_date ? `${card.status === "refresher_due" ? "Refresher due" : "Due"} ${formatDay(card.due_date)}` : null,
    ].filter(Boolean).join(" · ");

    return (
        <li>
            <button
                type="button"
                onClick={onOpen}
                className="flex w-full items-center gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3.5 text-left transition-colors hover:bg-[hsl(var(--muted))]/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
            >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))]" aria-hidden="true">
                    <Icon size={18} />
                </span>
                <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-[hsl(var(--foreground))] sm:text-base">{card.title}</span>
                    {meta && <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">{meta}</span>}
                </span>
                {card.status && <StatusPill status={card.status} awaitingSignoff={card.awaiting_signoff} signedOff={!!card.signed_off_at} />}
                <ChevronRight size={18} className="shrink-0 text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
            </button>
        </li>
    );
}

/** Lower-cased words of the query; every one must appear somewhere on the card. */
function searchTerms(query: string): string[] {
    return query.toLowerCase().split(/\s+/).filter(Boolean);
}

function cardMatches(card: MyTrainingCard, terms: string[]): boolean {
    const haystack = [
        card.title,
        card.description,
        card.category,
        CONTENT_TYPE_LABEL[card.content_type],
        card.has_quiz ? "quiz" : null,
    ].filter(Boolean).join(" ").toLowerCase();
    return terms.every(t => haystack.includes(t));
}

function countCards(d: MyTrainingData): number {
    return d.overdue.length + d.required.length + d.completed.length + d.for_your_role.length;
}
