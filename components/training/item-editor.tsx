"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { apiPatch, apiPost } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
    CONTENT_TYPES, CONTENT_TYPE_LABEL, DESCRIPTION_MAX, RETRAIN_LABEL, RETRAIN_OPTIONS, SOURCES, SOURCE_LABEL, TITLE_MAX,
    checklistLines, guessSource, isHttpsUrl, needsUrl, toEmbedUrl,
    type AudienceRole, type ContentType, type Source, type TrainingCategory, type TrainingItem,
} from "@/lib/training-rules";
import { CONTENT_ICON } from "@/components/training/content-icon";
import { RoleChips } from "@/components/training/role-chips";
import { QuizBuilder, quizProblem, type DraftQuestion } from "@/components/training/quiz-builder";
import { TRAINING_HUB_KEY } from "@/components/training/types";
import { RichTextEditor } from "@/components/training/rich-text-editor";
import { htmlToPlainLines, isRichText, richTextIsEmpty } from "@/lib/training-rich-text";

const groupLabel = "text-[10px] font-black uppercase tracking-wider text-[hsl(var(--muted-foreground))]";
const textareaClass = "w-full resize-y rounded-lg border border-[hsl(var(--input))] bg-[hsl(var(--card))] px-3 py-2 text-base leading-relaxed placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] md:text-sm";

/**
 * Add or edit a training item (PDF §5.1, AC1). Only the link and details are
 * stored; the video or document stays where it is hosted (AC10).
 */
export function ItemEditor({
    open, editing, categories, customRoles, onClose,
}: {
    open: boolean;
    editing: TrainingItem | null;
    categories: TrainingCategory[];
    customRoles: { role_id: string; name: string }[];
    onClose: () => void;
}) {
    const queryClient = useQueryClient();
    // Mounted fresh for each open (the hub renders it only while open), so the
    // form starts from the item being edited, or blank.
    const e = editing;
    const [title, setTitle] = useState(e?.title ?? "");
    const [categoryId, setCategoryId] = useState(e?.category_id ?? "");
    const [type, setType] = useState<ContentType>(e?.content_type ?? "video");
    const [source, setSource] = useState<Source>(e?.source ?? "youtube");
    const [sourceTouched, setSourceTouched] = useState(!!e);
    const [url, setUrl] = useState(e?.url ?? "");
    const [description, setDescription] = useState(e?.description ?? "");
    const [steps, setSteps] = useState(e?.steps ?? "");
    const [roles, setRoles] = useState<AudienceRole[]>(e?.roles ?? []);
    const [customRoleIds, setCustomRoleIds] = useState<string[]>(e?.custom_role_ids ?? []);
    const [minutes, setMinutes] = useState(e?.estimated_minutes ? String(e.estimated_minutes) : "");
    const [version, setVersion] = useState(e?.version ?? "");
    const [signoff, setSignoff] = useState(e?.requires_signoff ?? false);
    const [active, setActive] = useState(e?.is_active ?? true);
    const [quiz, setQuiz] = useState<DraftQuestion[]>(() => (e?.quiz ?? []).map(q => ({ question: q.question, options: [...q.options], answer: q.answer })));
    const [passPercent, setPassPercent] = useState(String(e?.quiz_pass_percent ?? 80));
    const [retrain, setRetrain] = useState(e?.retrain_months ? String(e.retrain_months) : "");
    const [sensitive, setSensitive] = useState(e?.is_sensitive ?? false);

    const onUrl = (v: string) => {
        setUrl(v);
        if (!sourceTouched) {
            const g = guessSource(v.trim());
            if (g) setSource(g);
        }
    };
    const onType = (t: ContentType) => {
        // A checklist is plain lines; formatted notes are flattened into them.
        if (t === "checklist" && isRichText(steps)) setSteps(htmlToPlainLines(steps));
        setType(t);
        if (!sourceTouched && (t === "checklist" || t === "quick_guide") && !url.trim()) setSource("internal_app");
    };

    const save = useMutation({
        mutationFn: () => {
            const body = {
                title, category_id: categoryId || null, content_type: type, source, url: url.trim() || null,
                description, steps, roles, custom_role_ids: customRoleIds,
                estimated_minutes: minutes ? Number(minutes) : null, version, requires_signoff: signoff, is_active: active,
                quiz: quiz.length > 0 ? quiz : null, quiz_pass_percent: Number(passPercent) || 80,
                retrain_months: retrain ? Number(retrain) : null, is_sensitive: sensitive,
            };
            return editing ? apiPatch(`/training/items/${editing.item_id}`, body) : apiPost("/training/items", body);
        },
        onSuccess: () => {
            toast.success(editing ? "Training item saved" : "Training item added");
            queryClient.invalidateQueries({ queryKey: TRAINING_HUB_KEY });
            onClose();
        },
        onError: (err: Error) => toast.error(err.message),
    });

    const trimmedUrl = url.trim();
    const mins = minutes ? Number(minutes) : null;
    const problem =
        !title.trim() ? "Add a title" :
        trimmedUrl && !isHttpsUrl(trimmedUrl) ? "Link must start with https://" :
        needsUrl(type) && !trimmedUrl ? "Paste the link" :
        type === "checklist" && checklistLines(steps).length === 0 ? "Add checklist lines" :
        type === "quick_guide" && richTextIsEmpty(steps) && !trimmedUrl ? "Write the guide" :
        mins !== null && (!Number.isInteger(mins) || mins < 1 || mins > 600) ? "Time: 1–600 minutes" :
        quizProblem(quiz) ??
        (quiz.length > 0 && !(Number(passPercent) >= 1 && Number(passPercent) <= 100) ? "Pass mark: 1–100%" : null);
    const sensitiveOpenLink = sensitive && (source === "youtube" || (!!trimmedUrl && !/drive\.google\.com|docs\.google\.com/.test(trimmedUrl)));

    const embeds = !!toEmbedUrl(trimmedUrl);
    const stepsLabel = type === "checklist" ? "Checklist — one line per tick box" : type === "quick_guide" ? "The guide" : "Short steps or notes (optional)";

    return (
        <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
            <DialogContent variant="sheet" className="sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{editing ? "Edit training item" : "Add training item"}</DialogTitle>
                    <DialogDescription>Link a video or document, or write a checklist. Files stay where they&apos;re hosted.</DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-6">
                    <div className="space-y-4">
                        <Input label="Title" showAsterisk value={title} maxLength={TITLE_MAX} onChange={e => setTitle(e.target.value)} placeholder="How to print shelf tickets" />
                        <div>
                            <label htmlFor="training-category" className="mb-1.5 block text-sm font-medium text-[hsl(var(--foreground))]">Category</label>
                            <NativeSelect id="training-category" value={categoryId} onChange={e => setCategoryId(e.target.value)}>
                                <option value="">No category</option>
                                {categories.map(c => <option key={c.category_id} value={c.category_id}>{c.name}</option>)}
                            </NativeSelect>
                        </div>
                    </div>

                    <fieldset>
                        <legend className={groupLabel}>Content type</legend>
                        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Content type">
                            {CONTENT_TYPES.map(t => {
                                const Icon = CONTENT_ICON[t];
                                const on = type === t;
                                return (
                                    <button
                                        key={t}
                                        type="button"
                                        role="radio"
                                        aria-checked={on}
                                        onClick={() => onType(t)}
                                        className={cn(
                                            "flex min-h-12 items-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                                            on ? "border-[hsl(var(--brand))] bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))]" : "border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]/60"
                                        )}
                                    >
                                        <Icon size={16} aria-hidden="true" /> {CONTENT_TYPE_LABEL[t]}
                                    </button>
                                );
                            })}
                        </div>
                    </fieldset>

                    <div className="space-y-4">
                        <Input
                            label={needsUrl(type) ? "Link" : "Link (optional)"}
                            showAsterisk={needsUrl(type)}
                            type="url"
                            inputMode="url"
                            value={url}
                            onChange={e => onUrl(e.target.value)}
                            placeholder="https://youtu.be/… or a Google Drive link"
                            error={trimmedUrl && !isHttpsUrl(trimmedUrl) ? "The link must start with https://" : undefined}
                            hint={trimmedUrl && isHttpsUrl(trimmedUrl)
                                ? embeds ? "Staff will watch or read it inside the app." : "Staff will open this in a new tab."
                                : "For Google Drive, set sharing to “Anyone with the link” so staff can open it."}
                        />
                        <div>
                            <label htmlFor="training-source" className="mb-1.5 block text-sm font-medium text-[hsl(var(--foreground))]">Hosted on</label>
                            <NativeSelect id="training-source" value={source} onChange={e => { setSource(e.target.value as Source); setSourceTouched(true); }}>
                                {SOURCES.map(s => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
                            </NativeSelect>
                        </div>
                        <div>
                            <label htmlFor="training-description" className="mb-1.5 block text-sm font-medium text-[hsl(var(--foreground))]">Description</label>
                            <textarea id="training-description" value={description} maxLength={DESCRIPTION_MAX} rows={2} onChange={e => setDescription(e.target.value)}
                                placeholder="What this covers, in a sentence or two" className={textareaClass} />
                        </div>
                        <div>
                            <label id="training-steps-label" htmlFor="training-steps" className="mb-1.5 block text-sm font-medium text-[hsl(var(--foreground))]">{stepsLabel}</label>
                            {type === "checklist" ? (
                                <textarea id="training-steps" value={steps} rows={7} onChange={e => setSteps(e.target.value)}
                                    placeholder={"Count the till\nLock the back door\nTurn off the coffee machine"}
                                    className={textareaClass} />
                            ) : (
                                <>
                                    <RichTextEditor
                                        id="training-steps"
                                        ariaLabelledBy="training-steps-label"
                                        value={steps}
                                        onChange={setSteps}
                                        minHeight={type === "quick_guide" ? "12rem" : "7rem"}
                                        placeholder={type === "quick_guide" ? "Write the guide, or paste it from ChatGPT or a document" : "Steps or notes. Paste from ChatGPT keeps the bullets."}
                                    />
                                    <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                                        No length limit. Paste formatted text, or add images with the picture button, by pasting, or by dropping them in.
                                    </p>
                                </>
                            )}
                            {type === "checklist" && (
                                <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">{checklistLines(steps).length} tick {checklistLines(steps).length === 1 ? "box" : "boxes"}</p>
                            )}
                        </div>
                    </div>

                    <fieldset>
                        <legend className={groupLabel}>For which roles</legend>
                        <p className="mt-1 mb-2 text-xs text-[hsl(var(--muted-foreground))]">
                            People in these roles see it under &ldquo;For your role&rdquo;. {sensitive ? "Sensitive: with none chosen, only people it's assigned to can see it." : "Choose none to make it for everyone."}
                        </p>
                        <RoleChips roles={roles} customRoleIds={customRoleIds} customRoles={customRoles} onRoles={setRoles} onCustomRoles={setCustomRoleIds} />
                    </fieldset>

                    <div className="grid grid-cols-2 gap-3">
                        <Input label="Time to complete (min)" type="number" inputMode="numeric" min={1} max={600} value={minutes} onChange={e => setMinutes(e.target.value)} placeholder="5" />
                        <Input label="Version" value={version} maxLength={20} onChange={e => setVersion(e.target.value)} placeholder="v1" />
                    </div>

                    <fieldset>
                        <legend className={groupLabel}>Quiz (optional)</legend>
                        <p className="mt-1 mb-3 text-xs text-[hsl(var(--muted-foreground))]">
                            For high-risk or compliance training: staff must pass before it counts as done.
                        </p>
                        <QuizBuilder quiz={quiz} onChange={setQuiz} />
                        {quiz.length > 0 && (
                            <div className="mt-3 max-w-48">
                                <Input label="Pass mark (%)" type="number" inputMode="numeric" min={1} max={100} value={passPercent} onChange={e => setPassPercent(e.target.value)} />
                            </div>
                        )}
                    </fieldset>

                    <div>
                        <label htmlFor="training-retrain" className="mb-1.5 block text-sm font-medium text-[hsl(var(--foreground))]">Refresher</label>
                        <NativeSelect id="training-retrain" value={retrain} onChange={e => setRetrain(e.target.value)}>
                            <option value="">Once is enough</option>
                            {RETRAIN_OPTIONS.map(m => <option key={m} value={m}>{RETRAIN_LABEL[m]}</option>)}
                        </NativeSelect>
                        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                            {retrain ? "Two weeks before a completion runs out, it's due again and staff are reminded." : "For yearly safety or food-handling refreshers, pick how often."}
                        </p>
                    </div>

                    <div className="divide-y divide-[hsl(var(--border))] rounded-lg border border-[hsl(var(--border))]">
                        <div className="p-3.5">
                            <label className="flex cursor-pointer items-center justify-between gap-4">
                                <span>
                                    <span className="block text-sm font-medium text-[hsl(var(--foreground))]">Sensitive content</span>
                                    <span className="mt-0.5 block text-xs text-[hsl(var(--muted-foreground))]">
                                        Only the roles above and people it&apos;s assigned to can open it — never everyone. Supervisors can&apos;t see the link, and each opening is recorded.
                                    </span>
                                </span>
                                <Switch checked={sensitive} onCheckedChange={setSensitive} aria-label="Sensitive content" />
                            </label>
                            {sensitive && (
                                <p className={cn("mt-3 flex gap-2 rounded-lg p-3 text-xs leading-relaxed", sensitiveOpenLink ? "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]" : "bg-[hsl(var(--muted))]/60 text-[hsl(var(--muted-foreground))]")}>
                                    <ShieldAlert size={15} className="mt-px shrink-0" aria-hidden="true" />
                                    <span>
                                        The app controls who sees the link, but not who the link works for. Host this in Google Drive shared only with <strong>specific Google accounts</strong> (not &ldquo;Anyone with the link&rdquo;)
                                        {sensitiveOpenLink && <>. <strong>YouTube and open links can be forwarded to anyone</strong></>}.
                                        Never put safe codes, alarm codes or camera logins in training.
                                    </span>
                                </p>
                            )}
                        </div>
                        <label className="flex cursor-pointer items-center justify-between gap-4 p-3.5">
                            <span>
                                <span className="block text-sm font-medium text-[hsl(var(--foreground))]">Needs manager sign-off</span>
                                <span className="mt-0.5 block text-xs text-[hsl(var(--muted-foreground))]">After staff finish it, a manager confirms they can actually do it.</span>
                            </span>
                            <Switch checked={signoff} onCheckedChange={setSignoff} aria-label="Needs manager sign-off" />
                        </label>
                        <label className="flex cursor-pointer items-center justify-between gap-4 p-3.5">
                            <span>
                                <span className="block text-sm font-medium text-[hsl(var(--foreground))]">Active</span>
                                <span className="mt-0.5 block text-xs text-[hsl(var(--muted-foreground))]">Inactive items are hidden from staff. Completion records are kept.</span>
                            </span>
                            <Switch checked={active} onCheckedChange={setActive} aria-label="Active" />
                        </label>
                    </div>
                </DialogBody>

                <DialogFooter>
                    <Button variant="outline" className="h-11 w-full sm:h-10 sm:w-auto" onClick={onClose}>Cancel</Button>
                    <Button className="h-11 w-full sm:h-10 sm:w-auto" disabled={!!problem} loading={save.isPending} onClick={() => save.mutate()}>
                        {problem ?? (editing ? "Save changes" : "Add item")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
