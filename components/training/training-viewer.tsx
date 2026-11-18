"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Clock, ExternalLink, Hourglass, Loader2, RefreshCw, ShieldAlert, XCircle } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiGet, apiPost } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useBusinessTimezone } from "@/lib/timezone-context";
import { CONTENT_TYPE_LABEL, RETRAIN_LABEL, SOURCE_LABEL, checklistLines, toEmbedUrl, type TrainingItem } from "@/lib/training-rules";
import { isRichText } from "@/lib/training-rich-text";
import { StatusPill } from "@/components/training/status-pill";
import { MY_TRAINING_KEY, TRAINING_HUB_KEY, formatDay, formatStamp, type CompleteResult, type TrainingDetail } from "@/components/training/types";

/**
 * One training item, opened.
 *
 *   itemId   a staff member doing their training: loads /api/training/me/[id],
 *            shows the video or document, and ends with "I have watched / read
 *            and understood this" (AC3–AC5).
 *   preview  a manager looking at a library item as staff will see it. Nothing
 *            is recorded.
 *
 * Videos and Google files are embedded where the host allows it; anything else
 * opens in a new tab (PDF §15).
 *
 * A quiz (migration 055) is answered here and marked on the server; staff
 * must pass before the item counts as done. A refresher that has fallen due
 * is done again from the same screen.
 *
 * Callers key it by the item, so the ticks and answers start empty for each one.
 */
export function TrainingViewer({
    itemId, preview, categoryName, onClose,
}: {
    itemId?: string | null;
    preview?: TrainingItem | null;
    categoryName?: string | null;
    onClose: () => void;
}) {
    const open = !!itemId || !!preview;
    const queryClient = useQueryClient();
    const { businessTimezone } = useBusinessTimezone();
    const [ticked, setTicked] = useState<number[]>([]);
    const [answers, setAnswers] = useState<(number | null)[]>([]);
    const [failed, setFailed] = useState<{ score: number; pass_percent: number; wrong: number[] } | null>(null);

    const { data: loaded, isLoading, error } = useQuery<TrainingDetail>({
        queryKey: ["training-me-item", itemId],
        queryFn: () => apiGet<TrainingDetail>(`/training/me/${itemId}`),
        enabled: !!itemId,
    });

    const detail: TrainingDetail | undefined = preview
        ? {
            item_id: preview.item_id,
            title: preview.title,
            description: preview.description,
            category: categoryName ?? null,
            content_type: preview.content_type,
            source: preview.source,
            url: preview.url,
            embed_url: toEmbedUrl(preview.url),
            steps: preview.steps,
            checklist: preview.content_type === "checklist" ? checklistLines(preview.steps) : [],
            estimated_minutes: preview.estimated_minutes,
            version: preview.version,
            updated_at: preview.updated_at,
            is_sensitive: preview.is_sensitive,
            retrain_months: preview.retrain_months ?? null,
            quiz: (preview.quiz ?? []).map(q => ({ question: q.question, options: q.options })),
            quiz_pass_percent: preview.quiz?.length ? preview.quiz_pass_percent ?? 80 : null,
            assignment: null,
        }
        : loaded;

    const complete = useMutation({
        mutationFn: () => apiPost<CompleteResult>(`/training/me/${itemId}`, {
            ...(detail?.content_type === "checklist" ? { checked: ticked.length } : {}),
            ...(quiz.length > 0 ? { answers } : {}),
        }),
        onSuccess: (res) => {
            if (!res.passed) {
                setFailed({ score: res.score, pass_percent: res.pass_percent, wrong: res.wrong });
                toast.error(`You scored ${res.score}% — ${res.pass_percent}% is needed. Check the questions marked and try again.`);
                return;
            }
            toast.success(res.awaiting_signoff ? "Completed — a manager will sign it off" : res.quiz_score !== null ? `Passed with ${res.quiz_score}% — completed` : "Marked as completed");
            queryClient.invalidateQueries({ queryKey: MY_TRAINING_KEY });
            queryClient.invalidateQueries({ queryKey: ["training-me-item", itemId] });
            queryClient.invalidateQueries({ queryKey: TRAINING_HUB_KEY });
            onClose();
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const a = detail?.assignment;
    const done = a?.status === "completed";
    const isChecklist = detail?.content_type === "checklist";
    const allTicked = !isChecklist || ticked.length >= (detail?.checklist.length ?? 0);
    const quiz = detail?.quiz ?? [];
    const allAnswered = quiz.every((_, i) => answers[i] !== null && answers[i] !== undefined);
    // Done before, and now due again (refresher_due, or overdue after running out).
    const isRefresher = !!a?.completed_at && !done;
    const confirmLabel = isRefresher ? "I've done the refresher"
        : detail?.content_type === "video" ? "I have watched and understood this" : "I have read and understood this";
    const blocked = !allTicked ? "Tick every line first" : !allAnswered ? "Answer every question first" : null;
    // Correct answers are only known in a manager's preview (the server never sends them to staff).
    const previewAnswers = preview?.quiz?.map(q => q.answer) ?? [];
    const showSteps = !!detail?.steps && !isChecklist;

    return (
        <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-3xl">
                <DialogHeader>
                    <DialogTitle>{detail?.title ?? "Training"}</DialogTitle>
                    <DialogDescription>
                        {detail
                            ? [detail.category, CONTENT_TYPE_LABEL[detail.content_type], detail.estimated_minutes ? `${detail.estimated_minutes} min` : null]
                                .filter(Boolean).join(" · ")
                            : "Loading…"}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-5">
                    {isLoading && !preview ? (
                        <div className="flex items-center justify-center py-16 text-[hsl(var(--muted-foreground))]">
                            <Loader2 size={22} className="animate-spin" aria-hidden="true" />
                            <span className="sr-only">Loading</span>
                        </div>
                    ) : error && !preview ? (
                        <p className="rounded-lg bg-[hsl(var(--danger-light))] p-4 text-sm text-[hsl(var(--danger-fg))]">{(error as Error).message}</p>
                    ) : detail ? (
                        <>
                            {preview && (
                                <p className="rounded-lg bg-[hsl(var(--info-light))] px-3 py-2.5 text-sm text-[hsl(var(--info-fg))]">
                                    Preview — this is what staff see. {!preview.is_active && <strong>This item is inactive, so staff can&apos;t see it.</strong>}
                                </p>
                            )}

                            {detail.is_sensitive && (
                                <p className="flex gap-2.5 rounded-lg bg-[hsl(var(--warning-light))] p-3 text-sm leading-relaxed text-[hsl(var(--warning-fg))]">
                                    <ShieldAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                                    <span><strong>Restricted.</strong> Don&apos;t share, screenshot or forward this. Opening it is recorded.</span>
                                </p>
                            )}

                            {isRefresher && (
                                <p className="flex gap-2.5 rounded-lg bg-[hsl(var(--info-light))] p-3 text-sm leading-relaxed text-[hsl(var(--info-fg))]">
                                    <RefreshCw size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                                    <span>
                                        You completed this on {formatStamp(a?.completed_at, businessTimezone)}. It needs a refresher
                                        {a?.refresher_date ? <> by <strong>{formatDay(a.refresher_date)}</strong></> : null} — go through it again and confirm below.
                                    </span>
                                </p>
                            )}

                            {a && (
                                <div className="flex flex-wrap items-center gap-2 text-sm">
                                    <StatusPill status={a.status} awaitingSignoff={a.awaiting_signoff} signedOff={!!a.signed_off_at} />
                                    {a.due_date && !done && <span className="text-[hsl(var(--muted-foreground))]">Due {formatDay(a.due_date)}</span>}
                                    {done && a.completed_at && <span className="text-[hsl(var(--muted-foreground))]">Completed {formatStamp(a.completed_at, businessTimezone)}</span>}
                                    {done && a.quiz_score != null && <span className="text-[hsl(var(--muted-foreground))]">· Quiz {a.quiz_score}%</span>}
                                    {done && a.refresher_date && <span className="text-[hsl(var(--muted-foreground))]">· Refresher due {formatDay(a.refresher_date)}</span>}
                                </div>
                            )}

                            {detail.description && (
                                <p className="whitespace-pre-line text-sm leading-relaxed text-[hsl(var(--foreground))]">{detail.description}</p>
                            )}

                            {detail.embed_url ? (
                                <div className="space-y-2">
                                    <div className={cn("overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-black", detail.source === "youtube" || detail.content_type === "video" ? "aspect-video" : "h-[60vh] min-h-80 bg-white")}>
                                        <iframe
                                            src={detail.embed_url}
                                            title={detail.title}
                                            className="h-full w-full"
                                            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                                            allowFullScreen
                                            referrerPolicy="strict-origin-when-cross-origin"
                                            loading="lazy"
                                        />
                                    </div>
                                    {detail.url && (
                                        <a href={detail.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm font-medium text-[hsl(var(--brand))] hover:underline">
                                            <ExternalLink size={14} aria-hidden="true" /> Not loading? Open in a new tab
                                        </a>
                                    )}
                                </div>
                            ) : detail.url ? (
                                <a
                                    href={detail.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="flex items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] p-4 transition-colors hover:bg-[hsl(var(--muted))]/50"
                                >
                                    <span className="min-w-0">
                                        <span className="block text-sm font-semibold text-[hsl(var(--foreground))]">Open the {CONTENT_TYPE_LABEL[detail.content_type].toLowerCase()}</span>
                                        <span className="block truncate text-xs text-[hsl(var(--muted-foreground))]">{SOURCE_LABEL[detail.source]} · opens in a new tab</span>
                                    </span>
                                    <ExternalLink size={18} className="shrink-0 text-[hsl(var(--brand))]" aria-hidden="true" />
                                </a>
                            ) : null}

                            {showSteps && (
                                <section>
                                    <h3 className="mb-2 text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                        {detail.content_type === "quick_guide" ? "Guide" : "Steps & notes"}
                                    </h3>
                                    {isRichText(detail.steps) ? (
                                        // Cleaned to an allow-list on the server before it was
                                        // saved (lib/training-html.ts): formatting, links and
                                        // https images only.
                                        <div
                                            className="rich-text rounded-xl bg-[hsl(var(--muted))]/50 p-4 text-sm"
                                            dangerouslySetInnerHTML={{ __html: detail.steps! }}
                                        />
                                    ) : (
                                        <div className="whitespace-pre-line rounded-xl bg-[hsl(var(--muted))]/50 p-4 text-sm leading-relaxed text-[hsl(var(--foreground))]">{detail.steps}</div>
                                    )}
                                </section>
                            )}

                            {isChecklist && (
                                <section>
                                    <h3 className="mb-2 text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                        Checklist {!done && !preview && <span className="tabular-nums">({ticked.length}/{detail.checklist.length})</span>}
                                    </h3>
                                    <ul className="overflow-hidden rounded-xl border border-[hsl(var(--border))]">
                                        {detail.checklist.map((line, i) => {
                                            const checked = done || ticked.includes(i);
                                            return (
                                                <li key={i} className="border-b border-[hsl(var(--border))]/70 last:border-0">
                                                    <label className={cn("flex min-h-12 items-start gap-3 px-3.5 py-3", !done && !preview && "cursor-pointer hover:bg-[hsl(var(--muted))]/40")}>
                                                        <input
                                                            type="checkbox"
                                                            className="mt-0.5 h-4 w-4 shrink-0 accent-[hsl(var(--brand))]"
                                                            checked={checked}
                                                            disabled={done || !!preview}
                                                            onChange={() => setTicked(t => t.includes(i) ? t.filter(x => x !== i) : [...t, i])}
                                                        />
                                                        <span className={cn("text-sm", checked && "text-[hsl(var(--muted-foreground))] line-through")}>{line}</span>
                                                    </label>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                </section>
                            )}

                            {quiz.length > 0 && (done ? null : (
                                <section>
                                    <h3 className="mb-1 text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                                        Quick quiz · {quiz.length} {quiz.length === 1 ? "question" : "questions"}
                                    </h3>
                                    <p className="mb-3 text-xs text-[hsl(var(--muted-foreground))]">
                                        {preview ? "Staff answer these before they can complete it. The right answers are ticked." : `You need ${detail.quiz_pass_percent ?? 80}% to pass. You can try again.`}
                                    </p>
                                    {failed && (
                                        <p className="mb-3 flex gap-2 rounded-lg bg-[hsl(var(--danger-light))] p-3 text-sm text-[hsl(var(--danger-fg))]" role="alert">
                                            <XCircle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                                            <span>You scored {failed.score}% — {failed.pass_percent}% is needed. {failed.wrong.length} {failed.wrong.length === 1 ? "answer was" : "answers were"} wrong; they&apos;re marked below.</span>
                                        </p>
                                    )}
                                    <ol className="space-y-4">
                                        {quiz.map((q, qi) => {
                                            const wrong = failed?.wrong.includes(qi);
                                            return (
                                                <li key={qi} className={cn("rounded-xl border p-3.5", wrong ? "border-[hsl(var(--danger))]/50 bg-[hsl(var(--danger-light))]/40" : "border-[hsl(var(--border))]")}>
                                                    <fieldset>
                                                        <legend className="text-sm font-medium text-[hsl(var(--foreground))]">
                                                            <span className="tabular-nums text-[hsl(var(--muted-foreground))]">{qi + 1}.</span> {q.question}
                                                            {wrong && <span className="ml-2 text-xs font-semibold text-[hsl(var(--danger-fg))]">Try again</span>}
                                                        </legend>
                                                        <div className="mt-2 space-y-1">
                                                            {q.options.map((opt, oi) => {
                                                                const chosen = preview ? previewAnswers[qi] === oi : answers[qi] === oi;
                                                                return (
                                                                    <label key={oi} className={cn("flex min-h-11 items-center gap-3 rounded-lg px-2.5", !preview && "cursor-pointer hover:bg-[hsl(var(--muted))]/50", chosen && "bg-[hsl(var(--brand))]/5")}>
                                                                        <input
                                                                            type="radio"
                                                                            name={`q-${qi}`}
                                                                            className="h-4 w-4 shrink-0 accent-[hsl(var(--brand))]"
                                                                            checked={chosen}
                                                                            disabled={!!preview}
                                                                            onChange={() => {
                                                                                setAnswers(list => { const next = [...list]; next[qi] = oi; return next; });
                                                                                if (failed) setFailed(f => f && { ...f, wrong: f.wrong.filter(x => x !== qi) });
                                                                            }}
                                                                        />
                                                                        <span className="text-sm">{opt}</span>
                                                                    </label>
                                                                );
                                                            })}
                                                        </div>
                                                    </fieldset>
                                                </li>
                                            );
                                        })}
                                    </ol>
                                </section>
                            ))}

                            <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-[hsl(var(--muted-foreground))]">
                                {detail.retrain_months ? <span className="inline-flex items-center gap-1"><RefreshCw size={12} aria-hidden="true" /> Refresher {RETRAIN_LABEL[detail.retrain_months]?.toLowerCase()}</span> : null}
                                <span className="inline-flex items-center gap-1"><Clock size={12} aria-hidden="true" /> Last updated {formatStamp(detail.updated_at, businessTimezone)}</span>
                                {detail.version && <span>Version {detail.version}</span>}
                            </p>
                        </>
                    ) : null}
                </DialogBody>

                <DialogFooter>
                    {preview || !detail ? (
                        <Button variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={onClose}>Close</Button>
                    ) : done ? (
                        <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                            <p className="flex items-center gap-2 text-sm font-medium text-[hsl(var(--success-fg))]">
                                {a?.awaiting_signoff ? <><Hourglass size={16} aria-hidden="true" /> Done — waiting for a manager to sign off</> : <><CheckCircle2 size={16} aria-hidden="true" /> You&apos;ve completed this</>}
                            </p>
                            <Button variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={onClose}>Close</Button>
                        </div>
                    ) : (
                        <>
                            <Button variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={onClose}>Later</Button>
                            <Button variant="success" className="h-11 w-full sm:h-10 sm:w-auto" disabled={!!blocked} loading={complete.isPending} onClick={() => complete.mutate()}>
                                <CheckCircle2 size={16} aria-hidden="true" />
                                {blocked ?? (quiz.length > 0 ? "Submit answers and complete" : confirmLabel)}
                            </Button>
                        </>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
