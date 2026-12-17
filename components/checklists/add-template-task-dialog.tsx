"use client";

import * as React from "react";
import { Info } from "lucide-react";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { TaskTypePicker, type PickableTaskType } from "@/components/sales-entry/task-type-picker";
import { SALES_ENTRY_DEFAULT_INSTRUCTIONS, SALES_ENTRY_DEFAULT_TEXT } from "@/lib/sales-entry";
import { cn } from "@/lib/utils";
import { NewFeatureBadge } from "@/components/sales-entry/sales-entry-badges";
import { DueTimesFields } from "./due-times-editor";
import { REMIND_EVERY_DEFAULT_MINUTES, type DueTime } from "@/lib/scheduled-tasks";

/* ============================================
   Add Task to Template — one dialog for the owner and manager Task
   Management pages (they were twin copies that had drifted: the manager's
   had no photo-proof option).

   Order follows the decision: what kind of task, then what it is called,
   then the rules. Sales entry fills in its own wording and is always
   required, so its rule rows are replaced by one plain explanation.
   Theme tokens only (DESIGN.md).
   ============================================ */

export interface NewTemplateTask {
    task_text: string;
    instructions: string | null;
    is_required: boolean;
    proof_image_required: boolean;
    is_active: true;
    item_type: PickableTaskType;
    compliance_template_id: string | null;
    /** Shared check at set times (migration 069); null = no due time. */
    due_times: DueTime[] | null;
    remind_every_minutes: number;
}

const LABEL = "text-[10px] font-black uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]";

export function AddTemplateTaskDialog({
    open,
    onOpenChange,
    initialType = "task",
    templateName,
    complianceTemplates,
    submitting,
    onSubmit,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** The type to start on — "sales_entry" when opened from the Sales entry button. */
    initialType?: PickableTaskType;
    templateName?: string | null;
    complianceTemplates: Array<{ template_id: string; name: string }>;
    submitting?: boolean;
    onSubmit: (task: NewTemplateTask) => void;
}) {
    const [type, setType] = React.useState<PickableTaskType>(initialType);
    const [text, setText] = React.useState("");
    const [instructions, setInstructions] = React.useState("");
    const [required, setRequired] = React.useState(false);
    const [proof, setProof] = React.useState(false);
    const [complianceId, setComplianceId] = React.useState("");
    const [dueTimes, setDueTimes] = React.useState<DueTime[]>([]);
    const [remindEvery, setRemindEvery] = React.useState(REMIND_EVERY_DEFAULT_MINUTES);
    const [error, setError] = React.useState<string | null>(null);

    // Fresh form every time it opens.
    React.useEffect(() => {
        if (!open) return;
        const sales = initialType === "sales_entry";
        setType(initialType);
        setText(sales ? SALES_ENTRY_DEFAULT_TEXT : "");
        setInstructions(sales ? SALES_ENTRY_DEFAULT_INSTRUCTIONS : "");
        setRequired(sales);
        setProof(false);
        setComplianceId(complianceTemplates[0]?.template_id ?? "");
        setDueTimes([]);
        setRemindEvery(REMIND_EVERY_DEFAULT_MINUTES);
        setError(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, initialType]);

    const isSales = type === "sales_entry";
    const isCompliance = type === "compliance_log";

    const changeType = (next: PickableTaskType) => {
        setType(next);
        setError(null);
        if (next === "sales_entry") {
            setRequired(true);
            setProof(false);
            if (!text.trim()) setText(SALES_ENTRY_DEFAULT_TEXT);
            if (!instructions.trim()) setInstructions(SALES_ENTRY_DEFAULT_INSTRUCTIONS);
        } else if (type === "sales_entry") {
            // Leaving Sales entry: drop its wording if it was never edited.
            if (text === SALES_ENTRY_DEFAULT_TEXT) setText("");
            if (instructions === SALES_ENTRY_DEFAULT_INSTRUCTIONS) setInstructions("");
            setRequired(false);
        }
    };

    const submit = () => {
        if (!text.trim()) return setError("Give the task a name.");
        if (isCompliance && !complianceId) return setError("Choose the compliance form this task opens.");
        onSubmit({
            task_text: text.trim(),
            instructions: instructions.trim() || null,
            is_required: isSales || required,
            proof_image_required: !isSales && proof,
            is_active: true,
            item_type: type,
            compliance_template_id: isCompliance ? complianceId : null,
            due_times: !isSales && dueTimes.length ? dueTimes : null,
            remind_every_minutes: remindEvery,
        });
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            {/* No auto-focus on open: it drew a focus ring on the first option,
                which read as a second selection, and opened the phone keyboard. */}
            <DialogContent variant="sheet" className="sm:max-w-lg" onOpenAutoFocus={(e) => e.preventDefault()}>
                <DialogHeader className="space-y-1 border-b border-[hsl(var(--border))] text-left">
                    <DialogTitle className="text-lg font-semibold tracking-tight">Add task</DialogTitle>
                    <DialogDescription className="text-sm text-[hsl(var(--muted-foreground))]">
                        {templateName
                            ? <>Added to <span className="font-semibold text-[hsl(var(--foreground))]">{templateName}</span> and every upcoming shift that uses it.</>
                            : "Added to this template and every upcoming shift that uses it."}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-6 py-5">
                    <section className="space-y-2.5">
                        <h3 className={LABEL}>Type</h3>
                        <TaskTypePicker value={type} onChange={changeType} />
                    </section>

                    <section className="space-y-4">
                        <h3 className={LABEL}>Details</h3>
                        {isCompliance && (
                            <div className="space-y-1.5">
                                <label htmlFor="add-task-compliance" className="text-sm font-medium text-[hsl(var(--foreground))]">
                                    Compliance form
                                </label>
                                <NativeSelect
                                    id="add-task-compliance"
                                    value={complianceId}
                                    onChange={(e) => { setComplianceId(e.target.value); setError(null); }}
                                >
                                    <option value="">Choose a form…</option>
                                    {complianceTemplates.map((ct) => (
                                        <option key={ct.template_id} value={ct.template_id}>{ct.name}</option>
                                    ))}
                                </NativeSelect>
                                {complianceTemplates.length === 0 && (
                                    <p className="text-xs text-[hsl(var(--muted-foreground))]">No compliance forms yet. Create one in Compliance first.</p>
                                )}
                            </div>
                        )}
                        <Input
                            label="Task name"
                            placeholder={isSales ? SALES_ENTRY_DEFAULT_TEXT : "e.g. Turn off oven and grills"}
                            value={text}
                            onChange={(e) => { setText(e.target.value); setError(null); }}
                            error={error && !text.trim() ? error : undefined}
                        />
                        <div className="space-y-1.5">
                            <label htmlFor="add-task-instructions" className="text-sm font-medium text-[hsl(var(--foreground))]">
                                Instructions <span className="font-normal text-[hsl(var(--muted-foreground))]">(optional)</span>
                            </label>
                            <textarea
                                id="add-task-instructions"
                                rows={3}
                                className="w-full resize-none rounded-lg border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-base outline-none transition-all duration-150 placeholder:text-[hsl(var(--muted-foreground))] focus:border-[hsl(var(--brand))] focus:ring-2 focus:ring-[hsl(var(--ring))]/20 md:text-sm"
                                placeholder="What does done look like? e.g. Gas main valve off, surfaces cool."
                                value={instructions}
                                onChange={(e) => setInstructions(e.target.value)}
                            />
                        </div>
                    </section>

                    <section className="space-y-2.5">
                        <h3 className={LABEL}>Rules</h3>
                        {isSales ? (
                            <div className="flex gap-2.5 rounded-xl bg-[hsl(var(--info-light))] p-3.5 text-sm text-[hsl(var(--info-fg))]">
                                <Info size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                                <p className="leading-relaxed">
                                    Always required: the person on the shift cannot clock out until their sales are submitted.
                                    You are notified each time sales are submitted, and when the safe drop is off by your mismatch limit.
                                </p>
                            </div>
                        ) : (
                            <div className="divide-y divide-[hsl(var(--border))] rounded-xl border border-[hsl(var(--border))]">
                                <RuleRow
                                    id="add-task-required"
                                    title="Required"
                                    hint="Must be done before the person can clock out."
                                    checked={required}
                                    onChange={setRequired}
                                />
                                <RuleRow
                                    id="add-task-proof"
                                    title="Photo proof"
                                    hint="A photo must be attached to complete it."
                                    checked={proof}
                                    onChange={setProof}
                                />
                            </div>
                        )}
                    </section>

                    {!isSales && (
                        <section className="space-y-2.5">
                            <h3 className={cn(LABEL, "flex items-center gap-1.5")}>
                                When <span className="font-normal normal-case tracking-normal">(optional)</span> <NewFeatureBadge feature="timed_tasks" />
                            </h3>
                            <DueTimesFields
                                value={dueTimes}
                                onChange={setDueTimes}
                                remindEvery={remindEvery}
                                onRemindEveryChange={setRemindEvery}
                                required={required}
                                idPrefix="add-task-due"
                            />
                        </section>
                    )}

                    {error && text.trim() && (
                        <p role="alert" className="text-xs font-medium text-[hsl(var(--danger-fg))]">{error}</p>
                    )}
                </DialogBody>

                <DialogFooter className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end sm:gap-3">
                    <Button variant="outline" onClick={() => onOpenChange(false)} className="h-11 w-full sm:h-10 sm:w-auto">
                        Cancel
                    </Button>
                    <Button onClick={submit} loading={submitting} className="h-11 w-full sm:h-10 sm:w-auto">
                        {isSales ? "Add sales entry" : "Add task"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function RuleRow({
    id,
    title,
    hint,
    checked,
    onChange,
}: {
    id: string;
    title: string;
    hint: string;
    checked: boolean;
    onChange: (value: boolean) => void;
}) {
    return (
        <div className="flex items-center justify-between gap-4 px-3.5 py-3">
            <label htmlFor={id} className={cn("min-w-0 flex-1 cursor-pointer")}>
                <span className="block text-sm font-semibold text-[hsl(var(--foreground))]">{title}</span>
                <span className="block text-xs text-[hsl(var(--muted-foreground))]">{hint}</span>
            </label>
            <Switch id={id} checked={checked} onCheckedChange={onChange} />
        </div>
    );
}
