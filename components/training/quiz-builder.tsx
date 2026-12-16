"use client";

import { Plus, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/use-confirm";
import { QUIZ_MAX_OPTIONS, QUIZ_MAX_QUESTIONS, QUIZ_TEXT_MAX } from "@/lib/training-rules";

/** A question while it is being written: `answer` is null until the manager ticks one. */
export interface DraftQuestion {
    question: string;
    options: string[];
    answer: number | null;
}

export const blankQuestion = (): DraftQuestion => ({ question: "", options: ["", ""], answer: null });

/** What is wrong with the draft quiz, in the words the save button shows; null when it is fine. */
export function quizProblem(quiz: DraftQuestion[]): string | null {
    for (let i = 0; i < quiz.length; i++) {
        const q = quiz[i];
        const n = i + 1;
        if (!q.question.trim()) return `Write question ${n}`;
        if (q.options.some(o => !o.trim())) return `Fill in question ${n}'s answers`;
        if (q.answer === null) return `Tick question ${n}'s right answer`;
    }
    return null;
}

const inputClass = "h-10 w-full min-w-0 rounded-lg border border-[hsl(var(--input))] bg-[hsl(var(--card))] px-3 text-base placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] md:text-sm";

/**
 * Multiple-choice questions staff answer before they can complete an item
 * (PDF §13 "simple quiz questions for compliance or high-risk processes").
 * The tick marks the right answer; staff never see it.
 */
export function QuizBuilder({ quiz, onChange }: { quiz: DraftQuestion[]; onChange: (q: DraftQuestion[]) => void }) {
    const update = (i: number, patch: Partial<DraftQuestion>) => onChange(quiz.map((q, j) => (j === i ? { ...q, ...patch } : q)));
    const [confirm, confirmDialog] = useConfirm();

    return (
        <div className="space-y-3">
            {quiz.map((q, qi) => (
                <div key={qi} className="rounded-xl border border-[hsl(var(--border))] p-3">
                    <div className="flex items-start gap-2">
                        <span className="mt-2.5 w-5 text-xs font-semibold tabular-nums text-[hsl(var(--muted-foreground))]">{qi + 1}.</span>
                        <input
                            value={q.question}
                            maxLength={QUIZ_TEXT_MAX}
                            onChange={e => update(qi, { question: e.target.value })}
                            placeholder="What do you do if the till is short?"
                            aria-label={`Question ${qi + 1}`}
                            className={inputClass}
                        />
                        <Button type="button" size="icon" variant="ghost" aria-label={`Remove question ${qi + 1}`} onClick={async () => {
                            if (!(await confirm({
                                title: `Remove question ${qi + 1}?`,
                                description: "The question and its answers will be taken out of this quiz.",
                                confirmLabel: "Remove question",
                                variant: "danger",
                            }))) return;
                            onChange(quiz.filter((_, j) => j !== qi));
                        }}>
                            <Trash2 size={15} />
                        </Button>
                    </div>

                    <div className="mt-2 space-y-1.5 pl-7" role="radiogroup" aria-label={`Answers to question ${qi + 1}`}>
                        {q.options.map((opt, oi) => (
                            <div key={oi} className="flex items-center gap-2">
                                <label className={cn("flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg", q.answer === oi ? "bg-[hsl(var(--success-light))]" : "hover:bg-[hsl(var(--muted))]")} title="Right answer">
                                    <input
                                        type="radio"
                                        name={`answer-${qi}`}
                                        checked={q.answer === oi}
                                        onChange={() => update(qi, { answer: oi })}
                                        aria-label={`Answer ${oi + 1} is right`}
                                        className="h-4 w-4 accent-[hsl(var(--success-solid))]"
                                    />
                                </label>
                                <input
                                    value={opt}
                                    maxLength={QUIZ_TEXT_MAX}
                                    onChange={e => update(qi, { options: q.options.map((o, k) => (k === oi ? e.target.value : o)) })}
                                    placeholder={`Answer ${oi + 1}`}
                                    aria-label={`Question ${qi + 1}, answer ${oi + 1}`}
                                    className={inputClass}
                                />
                                {q.options.length > 2 && (
                                    <Button
                                        type="button" size="icon" variant="ghost" aria-label={`Remove answer ${oi + 1}`}
                                        onClick={async () => {
                                            // A blank answer goes straight away; one with text asks first.
                                            if (opt.trim() && !(await confirm({
                                                title: `Remove answer ${oi + 1}?`,
                                                description: `"${opt.trim()}" will be taken out of question ${qi + 1}.`,
                                                confirmLabel: "Remove answer",
                                                variant: "danger",
                                            }))) return;
                                            update(qi, {
                                                options: q.options.filter((_, k) => k !== oi),
                                                answer: q.answer === null || q.answer === oi ? null : q.answer > oi ? q.answer - 1 : q.answer,
                                            });
                                        }}
                                    >
                                        <X size={15} />
                                    </Button>
                                )}
                            </div>
                        ))}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                            {q.options.length < QUIZ_MAX_OPTIONS ? (
                                <button type="button" onClick={() => update(qi, { options: [...q.options, ""] })} className="text-xs font-medium text-[hsl(var(--brand))] hover:underline">
                                    + Add an answer
                                </button>
                            ) : <span />}
                            <span className={cn("text-xs", q.answer === null ? "text-[hsl(var(--warning-fg))]" : "text-[hsl(var(--muted-foreground))]")}>
                                {q.answer === null ? "Tick the right answer" : "Right answer ticked"}
                            </span>
                        </div>
                    </div>
                </div>
            ))}

            {quiz.length < QUIZ_MAX_QUESTIONS && (
                <Button type="button" variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={() => onChange([...quiz, blankQuestion()])}>
                    <Plus size={15} aria-hidden="true" /> {quiz.length === 0 ? "Add a quiz question" : "Add another question"}
                </Button>
            )}
            {confirmDialog}
        </div>
    );
}
