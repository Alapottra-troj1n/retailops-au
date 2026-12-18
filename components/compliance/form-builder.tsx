import React, { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Plus, Trash2, Settings2, ShieldAlert, GripVertical, ChevronUp, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { FormRunner } from "@/components/compliance/form-runner";
import { useConfirm } from "@/components/ui/use-confirm";
import { SignedNumberInput } from "@/components/compliance/signed-number-input";
import { allowsNegative, unitFor } from "@/lib/compliance-units";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api-client";
import { cn } from "@/lib/utils";

interface FormBuilderProps {
    initialData?: any;
    onSave: (templateData: any) => void;
    isSaving?: boolean;
}

/** A real ComplianceField.field_id, as opposed to the Math.random() id a
 *  not-yet-saved field carries in local state. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Field types whose answer must come from a list the author configures. */
const CHOICE_TYPES = ["dropdown", "checklist"];

export function FormBuilder({ initialData, onSave, isSaving = false }: FormBuilderProps) {
    const [name, setName] = useState(initialData?.name || "");
    const [description, setDescription] = useState(initialData?.description || "");
    const [managerApprovalRequired, setManagerApprovalRequired] = useState(initialData?.manager_approval_required || false);
    const [employeeSignatureRequired, setEmployeeSignatureRequired] = useState(initialData?.employee_signature_required || false);
    const [managerSignatureRequired, setManagerSignatureRequired] = useState(initialData?.manager_signature_required || false);
    const [photoRequired, setPhotoRequired] = useState(initialData?.photo_required || false);
    const [correctiveActionRequired, setCorrectiveActionRequired] = useState(initialData?.corrective_action_required || false);
    const [notificationRecipients, setNotificationRecipients] = useState<string[]>(
        Array.isArray(initialData?.notification_recipients) ? initialData.notification_recipients : []
    );

    // Who a failure or a sign-off request can be routed to. Owners and managers
    // only — they are the roles that can act on one.
    const { data: possibleRecipients = [] } = useQuery({
        queryKey: ["compliance-recipients"],
        queryFn: () => apiGet<{ user_id: string; name: string; role: string }[]>("/compliance-templates/recipients"),
        staleTime: 5 * 60 * 1000,
    });

    const [fields, setFields] = useState<any[]>(
        initialData?.fields
            ? [...initialData.fields]
                .sort((a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
                .map((f: any) => ({
                    id: f.field_id || Math.random().toString(),
                    label: f.label || "",
                    field_type: f.field_type || "text",
                    instructions: f.instructions || "",
                    is_required: f.is_required !== false,
                    grid_columns_json: f.grid_columns_json || [],
                    options_json: Array.isArray(f.options_json) ? f.options_json : [],
                    validation: (() => {
                        const valObj = Array.isArray(f.validation) ? f.validation[0] : f.validation;
                        return valObj ? {
                            min_value: valObj.min_value ?? "",
                            max_value: valObj.max_value ?? "",
                            accepted_range_start: valObj.accepted_range_start ?? "",
                            accepted_range_end: valObj.accepted_range_end ?? "",
                            regex_pattern: valObj.regex_pattern || "",
                            duplicate_hours_window: valObj.duplicate_hours_window ?? "",
                            conditional_field_id: valObj.conditional_field_id || "",
                            conditional_value: valObj.conditional_value || ""
                        } : {
                            min_value: "",
                            max_value: "",
                            accepted_range_start: "",
                            accepted_range_end: "",
                            regex_pattern: "",
                            duplicate_hours_window: "",
                            conditional_field_id: "",
                            conditional_value: ""
                        };
                    })()
                }))
            : []
    );

    const [activeSettingsFieldId, setActiveSettingsFieldId] = useState<string | null>(null);
    const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);
    const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
    const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
    const [confirm, confirmDialog] = useConfirm();

    const handleDrop = (targetIndex: number) => {
        if (draggedIndex === null || draggedIndex === targetIndex) {
            setDraggedIndex(null);
            setDragOverIndex(null);
            return;
        }

        const updated = [...fields];
        const [movedField] = updated.splice(draggedIndex, 1);
        updated.splice(targetIndex, 0, movedField);

        setFields(updated);
        setDraggedIndex(null);
        setDragOverIndex(null);
    };

    const moveField = (fromIndex: number, toIndex: number) => {
        if (toIndex < 0 || toIndex >= fields.length) return;
        const updated = [...fields];
        const [movedField] = updated.splice(fromIndex, 1);
        updated.splice(toIndex, 0, movedField);
        setFields(updated);
    };

    const addField = () => {
        const newField = {
            id: Math.random().toString(),
            label: "",
            field_type: "text",
            instructions: "",
            is_required: true,
            grid_columns_json: [],
            options_json: [],
            validation: {
                min_value: "",
                max_value: "",
                accepted_range_start: "",
                accepted_range_end: "",
                regex_pattern: "",
                duplicate_hours_window: "",
                conditional_field_id: "",
                conditional_value: ""
            }
        };
        setFields([...fields, newField]);
    };

    const removeField = async (id: string) => {
        const label = fields.find(f => f.id === id)?.label?.trim();
        if (!(await confirm({
            title: label ? `Remove "${label}"?` : "Remove this field?",
            description: "The field and its settings will be taken off this form. Nothing is saved until you save the template.",
            confirmLabel: "Remove field",
            variant: "danger",
        }))) return;
        setFields(prev => prev.filter(f => f.id !== id));
        if (activeSettingsFieldId === id) setActiveSettingsFieldId(null);
    };

    const updateField = (id: string, key: string, value: any) => {
        setFields(fields.map(f => {
            if (f.id === id) {
                // A text pattern ("Numbers Only" is ^d+$) must not follow a
                // field into a numeric type: the settings panel hides it there,
                // so it could never be removed, and it rejected every reading
                // below zero.
                if (key === "field_type" && ["number", "decimal", "temperature", "weight", "currency"].includes(value)) {
                    return { ...f, [key]: value, validation: { ...f.validation, regex_pattern: "" } };
                }
                return { ...f, [key]: value };
            }
            return f;
        }));
    };

    const updateValidation = (fieldId: string, key: string, value: any) => {
        setFields(fields.map(f => {
            if (f.id === fieldId) {
                return {
                    ...f,
                    validation: { ...f.validation, [key]: value }
                };
            }
            return f;
        }));
    };

    /*
     * Choice-list editing. Options are plain strings — the answer a form stores
     * IS the label, so there is no separate value to keep in step, and renaming
     * an option is a deliberate change to what past logs mean rather than a
     * silent one.
     */
    const handleAddFieldOption = (fieldId: string) => {
        setFields(fields.map(f =>
            f.id === fieldId ? { ...f, options_json: [...(f.options_json || []), ""] } : f
        ));
    };

    const handleUpdateFieldOption = (fieldId: string, index: number, value: string) => {
        setFields(fields.map(f => {
            if (f.id !== fieldId) return f;
            const next = [...(f.options_json || [])];
            next[index] = value;
            return { ...f, options_json: next };
        }));
    };

    const handleRemoveFieldOption = async (fieldId: string, index: number) => {
        const option = fields.find(f => f.id === fieldId)?.options_json?.[index]?.trim();
        if (!(await confirm({
            title: option ? `Remove the option "${option}"?` : "Remove this option?",
            description: "Staff will no longer be able to pick it. Nothing is saved until you save the template.",
            confirmLabel: "Remove option",
            variant: "danger",
        }))) return;
        setFields(prev => prev.map(f =>
            f.id === fieldId
                ? { ...f, options_json: (f.options_json || []).filter((_: string, i: number) => i !== index) }
                : f
        ));
    };

    const handleAddFieldGridColumn = (fieldId: string) => {
        setFields(fields.map(f => {
            if (f.id === fieldId) {
                const cols = [...(f.grid_columns_json || [])];
                cols.push({
                    id: Math.random().toString(),
                    name: "",
                    type: "text",
                    is_required: true
                });
                return { ...f, grid_columns_json: cols };
            }
            return f;
        }));
    };

    const handleRemoveFieldGridColumn = async (fieldId: string, colId: string) => {
        const column = fields.find(f => f.id === fieldId)?.grid_columns_json?.find((c: any) => c.id === colId)?.name?.trim();
        if (!(await confirm({
            title: column ? `Remove the "${column}" column?` : "Remove this column?",
            description: "The column will be taken off this table. Nothing is saved until you save the template.",
            confirmLabel: "Remove column",
            variant: "danger",
        }))) return;
        setFields(prev => prev.map(f => {
            if (f.id === fieldId) {
                const cols = (f.grid_columns_json || []).filter((c: any) => c.id !== colId);
                return { ...f, grid_columns_json: cols };
            }
            return f;
        }));
    };

    const handleUpdateFieldGridColumn = (fieldId: string, colId: string, key: string, value: any) => {
        setFields(fields.map(f => {
            if (f.id === fieldId) {
                const cols = (f.grid_columns_json || []).map((c: any) => {
                    if (c.id === colId) {
                        return { ...c, [key]: value };
                    }
                    return c;
                });
                return { ...f, grid_columns_json: cols };
            }
            return f;
        }));
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!name.trim()) {
            toast.error("Please enter a template name");
            return;
        }

        if (fields.length === 0) {
            toast.error("Please add at least one field to the template");
            return;
        }

        const emptyLabels = fields.filter(f => !f.label.trim());
        if (emptyLabels.length > 0) {
            toast.error("All fields must have a label");
            return;
        }

        // "Photo Proof Required" is now enforced by the server as "at least one
        // photo field must be filled in". Turning it on for a template with no
        // photo field would therefore build a form nobody can ever submit.
        if (photoRequired && !fields.some(f => f.field_type === "photo")) {
            toast.error('Photo Proof Required needs at least one "Photo Upload" field on the form.');
            return;
        }

        // A dropdown or checklist with nothing in it renders as an empty control
        // the employee cannot answer, which then fails the required check on a
        // form they have no way to complete. Caught here rather than there.
        const emptyChoices = fields.filter(
            f => CHOICE_TYPES.includes(f.field_type) &&
                (f.options_json || []).filter((o: string) => o.trim()).length === 0
        );
        if (emptyChoices.length > 0) {
            toast.error(
                `Add at least one option to: ${emptyChoices.map((f: any) => f.label || "Unnamed field").join(", ")}`
            );
            return;
        }

        // Clean validation numbers
        const cleanedFields = fields.map((f, index) => {
            const hasValidation = f.validation.min_value !== "" ||
                f.validation.max_value !== "" ||
                f.validation.accepted_range_start !== "" ||
                f.validation.accepted_range_end !== "" ||
                f.validation.regex_pattern !== "" ||
                f.validation.duplicate_hours_window !== "" ||
                f.validation.conditional_field_id !== "";

            const cleanedVal = hasValidation ? {
                min_value: f.validation.min_value === "" ? null : Number(f.validation.min_value),
                max_value: f.validation.max_value === "" ? null : Number(f.validation.max_value),
                accepted_range_start: f.validation.accepted_range_start === "" ? null : Number(f.validation.accepted_range_start),
                accepted_range_end: f.validation.accepted_range_end === "" ? null : Number(f.validation.accepted_range_end),
                regex_pattern: f.validation.regex_pattern || null,
                duplicate_hours_window: f.validation.duplicate_hours_window === "" ? null : Number(f.validation.duplicate_hours_window),
                conditional_field_id: f.validation.conditional_field_id || null,
                conditional_value: f.validation.conditional_value || null
            } : null;

            return {
                /*
                 * Identify a field that already exists so the server can UPDATE
                 * it instead of dropping and recreating it. ComplianceField is
                 * the parent of every recorded reading
                 * (ComplianceSubmissionValue.field_id, ON DELETE CASCADE), so a
                 * rebuild-from-scratch save silently erased the contents of
                 * every past submission of this template. New rows carry a
                 * client-side random id and must not be sent as a field_id.
                 */
                field_id: UUID_RE.test(f.id) ? f.id : null,
                /* Conditional rules point at this, not at field_id, because a
                   brand-new field has no field_id yet. The server maps it. */
                client_id: f.id,
                label: f.label,
                field_type: f.field_type,
                instructions: f.instructions || null,
                is_required: f.is_required,
                sort_order: index,
                grid_columns_json: f.field_type === "grid" ? f.grid_columns_json : null,
                // Blank rows are dropped here rather than saved and filtered on
                // read, so what the author sees listed is what staff are offered.
                options_json: CHOICE_TYPES.includes(f.field_type)
                    ? (f.options_json || []).map((o: string) => o.trim()).filter(Boolean)
                    : null,
                validation: cleanedVal
            };
        });

        onSave({
            name,
            description,
            manager_approval_required: managerApprovalRequired,
            employee_signature_required: employeeSignatureRequired,
            manager_signature_required: managerSignatureRequired,
            photo_required: photoRequired,
            corrective_action_required: correctiveActionRequired,
            // Empty means "everyone who can act on it" — the engine falls back
            // to all owners and managers rather than alerting nobody.
            notification_recipients: notificationRecipients.length > 0 ? notificationRecipients : null,
            fields: cleanedFields
        });
    };

    return (
        <form onSubmit={handleSubmit} className="space-y-6">
            {/* Sticky header for the template details. The negative top offset,
                negative top margin and matching padding all equal main's own top
                padding at each breakpoint (pt-3 / sm:pt-4 / lg:pt-6): a sticky
                child parks at the scroll container's CONTENT edge, so without
                them a strip the height of that padding showed the page scrolling
                past above the header. */}
            <div className="sticky -top-3 sm:-top-4 lg:-top-6 z-30 bg-[hsl(var(--background))] -mt-3 sm:-mt-4 lg:-mt-6 pt-3 sm:pt-4 lg:pt-6 -mx-4 lg:-mx-6 px-4 lg:px-6 pb-3 transition-all">
                <Card className="border border-[hsl(var(--border))] bg-white text-slate-800 shadow-md">
                    <CardContent className="p-4 space-y-3">
                        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                            <div className="grid flex-1 grid-cols-1 md:grid-cols-2 gap-3">
                                <div className="space-y-1">
                                    <Label htmlFor="template-name" className="text-slate-700 font-semibold text-xs">
                                        Template Name{' '}
                                        <span className={name.trim() ? "text-slate-400 font-normal transition-colors" : "text-rose-500 font-bold transition-colors animate-pulse"}>
                                            *
                                        </span>
                                    </Label>
                                    <Input
                                        id="template-name"
                                        value={name}
                                        onChange={(e) => setName(e.target.value)}
                                        placeholder="e.g. Deli Cool Room Temperature Check"
                                        className="bg-white border-slate-200 text-slate-800 text-sm h-9 placeholder-slate-400 focus:ring-1 focus:ring-[hsl(var(--brand))]/50 focus:border-[hsl(var(--brand))]/50"
                                    />
                                </div>
                                <div className="space-y-1">
                                    <Label htmlFor="template-desc" className="text-slate-700 font-semibold text-xs">Instructions / Description</Label>
                                    <Input
                                        id="template-desc"
                                        value={description}
                                        onChange={(e) => setDescription(e.target.value)}
                                        placeholder="Describe what the staff must do..."
                                        className="bg-white border-slate-200 text-slate-800 text-sm h-9 placeholder-slate-400 focus:ring-1 focus:ring-[hsl(var(--brand))]/50 focus:border-[hsl(var(--brand))]/50"
                                    />
                                </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0 justify-end pt-1 lg:pt-0">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => setShowAdvancedSettings(!showAdvancedSettings)}
                                    className="h-9 px-3 text-xs font-semibold border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center gap-1.5"
                                >
                                    <Settings2 className="h-3.5 w-3.5" />
                                    <span>{showAdvancedSettings ? "Hide Settings" : "Rules & Alerts"}</span>
                                </Button>

                                <Button
                                    type="submit"
                                    disabled={isSaving}
                                    className="h-9 bg-[hsl(var(--brand))] px-4 text-xs font-bold text-white shadow-sm hover:bg-[hsl(var(--brand))]/90 transition-all"
                                >
                                    {isSaving ? "Saving..." : "Save Template"}
                                </Button>
                            </div>
                        </div>

                        {/* Expandable Rules & Recipients Section */}
                        {showAdvancedSettings && (
                            <div className="pt-3 border-t border-slate-100 space-y-3">
                                <div>
                                    <Label className="text-slate-400 text-[10px] uppercase tracking-wider font-bold">Rules & Enforcements</Label>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3 mt-2">
                                        <label className="flex items-start space-x-3 p-3 bg-slate-50 hover:bg-slate-100/70 border border-slate-100 rounded-xl cursor-pointer select-none transition-all duration-200">
                                            <input
                                                type="checkbox"
                                                checked={managerApprovalRequired}
                                                onChange={(e) => setManagerApprovalRequired(e.target.checked)}
                                                className="rounded border-slate-300 bg-white text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]/30 h-4 w-4 mt-0.5"
                                            />
                                            <div className="space-y-0.5">
                                                <span className="text-xs font-bold text-slate-800 block">Manager Review</span>
                                                <p className="text-[10px] text-slate-500 leading-snug">Logs held pending review.</p>
                                            </div>
                                        </label>
                                        <label className="flex items-start space-x-3 p-3 bg-slate-50 hover:bg-slate-100/70 border border-slate-100 rounded-xl cursor-pointer select-none transition-all duration-200">
                                            <input
                                                type="checkbox"
                                                checked={employeeSignatureRequired}
                                                onChange={(e) => setEmployeeSignatureRequired(e.target.checked)}
                                                className="rounded border-slate-300 bg-white text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]/30 h-4 w-4 mt-0.5"
                                            />
                                            <div className="space-y-0.5">
                                                <span className="text-xs font-bold text-slate-800 block">Employee Signature</span>
                                                <p className="text-[10px] text-slate-500 leading-snug">Digital signature required.</p>
                                            </div>
                                        </label>
                                        <label className="flex items-start space-x-3 p-3 bg-slate-50 hover:bg-slate-100/70 border border-slate-100 rounded-xl cursor-pointer select-none transition-all duration-200">
                                            <input
                                                type="checkbox"
                                                checked={managerSignatureRequired}
                                                onChange={(e) => setManagerSignatureRequired(e.target.checked)}
                                                className="rounded border-slate-300 bg-white text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]/30 h-4 w-4 mt-0.5"
                                            />
                                            <div className="space-y-0.5">
                                                <span className="text-xs font-bold text-slate-800 block">Manager Signature</span>
                                                <p className="text-[10px] text-slate-500 leading-snug">Manager sign-off signature.</p>
                                            </div>
                                        </label>
                                        <label className="flex items-start space-x-3 p-3 bg-slate-50 hover:bg-slate-100/70 border border-slate-100 rounded-xl cursor-pointer select-none transition-all duration-200">
                                            <input
                                                type="checkbox"
                                                checked={photoRequired}
                                                onChange={(e) => setPhotoRequired(e.target.checked)}
                                                className="rounded border-slate-300 bg-white text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]/30 h-4 w-4 mt-0.5"
                                            />
                                            <div className="space-y-0.5">
                                                <span className="text-xs font-bold text-slate-800 block">Photo Proof</span>
                                                <p className="text-[10px] text-slate-500 leading-snug">Photo upload required.</p>
                                            </div>
                                        </label>
                                        <label className="flex items-start space-x-3 p-3 bg-slate-50 hover:bg-slate-100/70 border border-slate-100 rounded-xl cursor-pointer select-none transition-all duration-200">
                                            <input
                                                type="checkbox"
                                                checked={correctiveActionRequired}
                                                onChange={(e) => setCorrectiveActionRequired(e.target.checked)}
                                                className="rounded border-slate-300 bg-white text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]/30 h-4 w-4 mt-0.5"
                                            />
                                            <div className="space-y-0.5">
                                                <span className="text-xs font-bold text-slate-800 block">Corrective Action</span>
                                                <p className="text-[10px] text-slate-500 leading-snug">Document out-of-range action.</p>
                                            </div>
                                        </label>
                                    </div>
                                </div>

                                <div className="pt-3 border-t border-slate-100">
                                    <Label className="text-slate-400 text-[10px] uppercase tracking-wider font-bold">Alert Recipients</Label>
                                    <p className="mt-0.5 text-xs text-slate-500">
                                        Who gets told when a reading fails validation or a log needs sign-off.
                                    </p>
                                    {possibleRecipients.length === 0 ? (
                                        <p className="mt-2 text-xs italic text-slate-400">No owners or managers found.</p>
                                    ) : (
                                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                            {possibleRecipients.map((r) => {
                                                const checked = notificationRecipients.includes(r.user_id);
                                                return (
                                                    <label
                                                        key={r.user_id}
                                                        className={cn(
                                                            "flex min-h-10 cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-1.5 transition-all select-none",
                                                            checked
                                                                ? "border-[hsl(var(--brand))]/40 bg-[hsl(var(--brand-light))]/15"
                                                                : "border-slate-100 bg-slate-50 hover:bg-slate-100/70"
                                                        )}
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            checked={checked}
                                                            onChange={(e) =>
                                                                setNotificationRecipients((prev) =>
                                                                    e.target.checked
                                                                        ? [...prev, r.user_id]
                                                                        : prev.filter((id) => id !== r.user_id)
                                                                )
                                                            }
                                                            className="h-4 w-4 rounded border-slate-300 text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]"
                                                        />
                                                        <span className="min-w-0">
                                                            <span className="block truncate text-xs font-bold text-slate-700">{r.name}</span>
                                                            <span className="block text-[9px] font-semibold uppercase tracking-wider text-slate-400">{r.role}</span>
                                                        </span>
                                                    </label>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </CardContent>
                </Card>
            </div>

            <div className="space-y-4 pt-1">
                <div>
                    <h3 className="text-lg font-bold text-slate-800">Form Fields</h3>
                </div>

                {/*
                  * Editor left, preview right, on a wide screen.
                  *
                  * They collapse to one column below `lg`, where the preview
                  * follows the fields rather than pushing them off the screen.
                  * The preview sticks to the top of its column so it stays in
                  * view while a long form is scrolled — the point of it is
                  * watching a field change as it is configured.
                  */}
                <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
                    <div className="min-w-0 space-y-4">
                        {fields.length === 0 ? (
                            <div className="py-12 border-2 border-dashed border-slate-200 rounded-xl text-center text-sm text-slate-500 bg-white shadow-xs flex flex-col items-center justify-center gap-3">
                                <p className="font-medium text-slate-500">No fields defined yet. Add your first field to start building.</p>
                                <Button
                                    type="button"
                                    onClick={addField}
                                    className="flex items-center gap-2 bg-[hsl(var(--brand))] font-semibold text-white shadow-sm hover:bg-[hsl(var(--brand))]/90"
                                >
                                    <Plus className="h-4 w-4" />
                                    <span>Add Field</span>
                                </Button>
                            </div>
                        ) : (
                            <div className="space-y-4">
                                {fields.map((field, idx) => (
                                    <Card
                                        key={field.id}
                                        onDragOver={(e) => {
                                            e.preventDefault();
                                            if (dragOverIndex !== idx) setDragOverIndex(idx);
                                        }}
                                        onDragLeave={() => {
                                            if (dragOverIndex === idx) setDragOverIndex(null);
                                        }}
                                        onDrop={(e) => {
                                            e.preventDefault();
                                            handleDrop(idx);
                                        }}
                                        className={cn(
                                            "border bg-white text-slate-800 relative shadow-sm transition-all duration-150",
                                            draggedIndex === idx ? "opacity-40 border-dashed border-[hsl(var(--brand))]" : "hover:border-[hsl(var(--brand))]/30",
                                            dragOverIndex === idx && draggedIndex !== idx ? "border-[hsl(var(--brand))] border-2 ring-2 ring-[hsl(var(--brand))]/20 scale-[1.005]" : "border-[hsl(var(--border))]"
                                        )}
                                    >
                                        <CardContent className="pt-6 space-y-4">
                                            <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                                                <div className="flex items-center justify-between gap-2 md:order-2 md:justify-end md:pl-4">
                                                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 md:hidden">
                                                        Field {idx + 1}
                                                    </span>
                                                    <div className="flex items-center gap-1">
                                                        {/* Drag Handle */}
                                                        <div
                                                            draggable
                                                            onDragStart={(e) => {
                                                                e.dataTransfer.setData("text/plain", idx.toString());
                                                                setDraggedIndex(idx);
                                                            }}
                                                            className="flex items-center justify-center h-8 w-8 rounded-lg cursor-grab active:cursor-grabbing text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors"
                                                            title="Drag to reorder field"
                                                        >
                                                            <GripVertical className="h-4 w-4" />
                                                        </div>

                                                        {/* Move Up/Down Controls */}
                                                        <div className="flex items-center gap-0.5 border-r border-slate-200 pr-1.5 mr-1">
                                                            <Button
                                                                type="button"
                                                                variant="ghost"
                                                                size="icon"
                                                                disabled={idx === 0}
                                                                onClick={() => moveField(idx, idx - 1)}
                                                                aria-label="Move field up"
                                                                className="h-8 w-8 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-25"
                                                                title="Move field up"
                                                            >
                                                                <ChevronUp className="h-4 w-4" />
                                                            </Button>
                                                            <Button
                                                                type="button"
                                                                variant="ghost"
                                                                size="icon"
                                                                disabled={idx === fields.length - 1}
                                                                onClick={() => moveField(idx, idx + 1)}
                                                                aria-label="Move field down"
                                                                className="h-8 w-8 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-25"
                                                                title="Move field down"
                                                            >
                                                                <ChevronDown className="h-4 w-4" />
                                                            </Button>
                                                        </div>

                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="icon"
                                                            aria-label="Field settings"
                                                            onClick={() => setActiveSettingsFieldId(activeSettingsFieldId === field.id ? null : field.id)}
                                                            className="rounded-lg text-slate-400 hover:bg-slate-50 hover:text-slate-700"
                                                        >
                                                            <Settings2 className="h-4 w-4" />
                                                        </Button>
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="icon"
                                                            aria-label="Remove field"
                                                            onClick={() => removeField(field.id)}
                                                            className="rounded-lg text-red-500 hover:bg-red-50 hover:text-red-600"
                                                        >
                                                            <Trash2 className="h-4 w-4" />
                                                        </Button>
                                                    </div>
                                                </div>

                                                <div className="grid flex-1 grid-cols-1 gap-4 md:order-1 md:grid-cols-3">
                                                    <div className="space-y-1">
                                                        <Label className="text-slate-600 font-medium">
                                                            Field Label{' '}
                                                            <span className={field.label.trim() ? "text-slate-400 font-normal transition-colors" : "text-rose-500 font-bold transition-colors animate-pulse"}>
                                                                *
                                                            </span>
                                                        </Label>
                                                        <Input
                                                            value={field.label}
                                                            onChange={(e) => updateField(field.id, "label", e.target.value)}
                                                            placeholder="e.g. Cabinet 1 Temperature"
                                                            className="bg-white border-slate-200 text-slate-800 focus:ring-1 focus:ring-[hsl(var(--brand))]/30 focus:border-[hsl(var(--brand))]/30"
                                                        />
                                                    </div>
                                                    <div className="space-y-1">
                                                        <Label className="text-slate-600 font-medium">Field Type</Label>
                                                        <NativeSelect
                                                            value={field.field_type}
                                                            onChange={(e) => updateField(field.id, "field_type", e.target.value)}
                                                            className="rounded-md border-slate-200 text-slate-800 sm:h-10"
                                                        >
                                                            <option value="text">Single Line Text</option>
                                                            <option value="textarea">Multi Line Text</option>
                                                            <option value="number">Number</option>
                                                            <option value="decimal">Decimal</option>
                                                            <option value="currency">Currency</option>
                                                            <option value="date">Date</option>
                                                            <option value="time">Time</option>
                                                            <option value="temperature">Temperature (°C)</option>
                                                            <option value="weight">Weight (kg)</option>
                                                            <option value="dropdown">Dropdown Select</option>
                                                            <option value="checklist">Checklist (Tick Several)</option>
                                                            <option value="checkbox">Checkbox (Toggle)</option>
                                                            <option value="yesno">Yes/No Radio</option>
                                                            <option value="signature">Handwritten Signature</option>
                                                            <option value="photo">Photo Upload</option>
                                                            <option value="grid">Grid / Table Builder</option>
                                                            <option value="header">Section Header</option>
                                                        </NativeSelect>
                                                    </div>
                                                    <div className="space-y-1">
                                                        <Label className="text-slate-600 font-medium">Instructions / Placeholder</Label>
                                                        <Input
                                                            value={field.instructions}
                                                            onChange={(e) => updateField(field.id, "instructions", e.target.value)}
                                                            placeholder="Describe parameters..."
                                                            className="bg-white border-slate-200 text-slate-800 focus:ring-1 focus:ring-[hsl(var(--brand))]/30 focus:border-[hsl(var(--brand))]/30"
                                                        />
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Choice list for dropdown / checklist */}
                                            {CHOICE_TYPES.includes(field.field_type) && (
                                                <div className="p-4 bg-slate-50 rounded-md border border-slate-200 space-y-3">
                                                    <div className="flex items-center justify-between">
                                                        <Label className="text-[hsl(var(--brand))] text-xs font-bold uppercase">
                                                            {field.field_type === "dropdown" ? "Dropdown Options" : "Checklist Items"}
                                                        </Label>
                                                        <Button
                                                            type="button"
                                                            size="sm"
                                                            onClick={() => handleAddFieldOption(field.id)}
                                                            className="bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-semibold px-3"
                                                        >
                                                            Add Option
                                                        </Button>
                                                    </div>

                                                    {(field.options_json || []).length === 0 ? (
                                                        <div className="text-center text-xs text-slate-400 py-4 italic">
                                                            No options yet. Staff would see an empty {field.field_type === "dropdown" ? "dropdown" : "checklist"} — click Add Option.
                                                        </div>
                                                    ) : (
                                                        <div className="space-y-2">
                                                            {(field.options_json || []).map((opt: string, index: number) => (
                                                                <div key={index} className="flex items-center gap-2">
                                                                    <span className="w-5 shrink-0 text-center text-[10px] font-bold text-slate-400 tabular-nums">
                                                                        {index + 1}
                                                                    </span>
                                                                    <Input
                                                                        value={opt}
                                                                        onChange={(e) => handleUpdateFieldOption(field.id, index, e.target.value)}
                                                                        placeholder={field.field_type === "dropdown" ? "e.g. Pass" : "e.g. Benches wiped down"}
                                                                        className="flex-1 border-slate-200 bg-white text-slate-800 sm:text-xs"
                                                                    />
                                                                    <Button
                                                                        type="button"
                                                                        variant="ghost"
                                                                        size="icon"
                                                                        aria-label="Remove option"
                                                                        onClick={() => handleRemoveFieldOption(field.id, index)}
                                                                        className="shrink-0 rounded-lg text-red-500 hover:bg-red-50 hover:text-red-600"
                                                                    >
                                                                        <Trash2 className="h-4 w-4" />
                                                                    </Button>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            )}

                                            {/* Grid columns section */}
                                            {field.field_type === "grid" && (
                                                <div className="p-4 bg-slate-50 rounded-md border border-slate-200 space-y-3">
                                                    <div className="flex items-center justify-between">
                                                        <Label className="text-[hsl(var(--brand))] text-xs font-bold uppercase">Configure Grid Columns</Label>
                                                        <Button
                                                            type="button"
                                                            size="sm"
                                                            onClick={() => handleAddFieldGridColumn(field.id)}
                                                            className="bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-semibold px-3"
                                                        >
                                                            Add Column
                                                        </Button>
                                                    </div>

                                                    {(field.grid_columns_json || []).length === 0 ? (
                                                        <div className="text-center text-xs text-slate-400 py-4 italic">No columns. Click Add Column.</div>
                                                    ) : (
                                                        <div className="space-y-2">
                                                            {/* Name above type on a phone: side by side, the
                                                        header-name input was narrower than the word
                                                        it holds. */}
                                                            {(field.grid_columns_json || []).map((col: any) => (
                                                                <div
                                                                    key={col.id}
                                                                    className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white p-2 sm:flex-row sm:items-center sm:border-0 sm:bg-transparent sm:p-0"
                                                                >
                                                                    <Input
                                                                        value={col.name}
                                                                        onChange={(e) => handleUpdateFieldGridColumn(field.id, col.id, "name", e.target.value)}
                                                                        placeholder="Column Header Name"
                                                                        className="flex-1 border-slate-200 bg-white text-slate-800 sm:text-xs"
                                                                    />
                                                                    <div className="flex items-center gap-2">
                                                                        <NativeSelect
                                                                            value={col.type}
                                                                            onChange={(e) => handleUpdateFieldGridColumn(field.id, col.id, "type", e.target.value)}
                                                                            className="rounded-md border-slate-200 text-slate-800 sm:w-32 sm:text-xs"
                                                                        >
                                                                            <option value="text">Text</option>
                                                                            <option value="number">Number</option>
                                                                            <option value="decimal">Decimal</option>
                                                                            <option value="temperature">Temperature (°C)</option>
                                                                            <option value="weight">Weight (kg)</option>
                                                                            <option value="checkbox">Checkbox</option>
                                                                            <option value="yesno">Yes/No</option>
                                                                        </NativeSelect>
                                                                        <Button
                                                                            type="button"
                                                                            variant="ghost"
                                                                            size="icon"
                                                                            aria-label="Remove column"
                                                                            onClick={() => handleRemoveFieldGridColumn(field.id, col.id)}
                                                                            className="shrink-0 rounded-lg text-red-500 hover:bg-red-50 hover:text-red-600"
                                                                        >
                                                                            <Trash2 className="h-4 w-4" />
                                                                        </Button>
                                                                    </div>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            )}

                                            {/* Advanced Validations Section */}
                                            {activeSettingsFieldId === field.id && (
                                                <div className="p-4 bg-slate-50 rounded-md border border-slate-200 grid grid-cols-1 md:grid-cols-2 gap-4">
                                                    <div className="space-y-4">
                                                        <Label className="text-[hsl(var(--brand))] text-xs font-bold uppercase flex items-center gap-1">
                                                            <ShieldAlert className="h-3.5 w-3.5" />
                                                            Validation Rules
                                                        </Label>

                                                        {["number", "decimal", "temperature", "weight", "currency"].includes(field.field_type) ? (
                                                            <div className="space-y-3">
                                                                <div className="grid grid-cols-2 gap-2">
                                                                    <div>
                                                                        <Label className="text-xs text-slate-500">Absolute Min</Label>
                                                                        <SignedNumberInput
                                                                            size="sm"
                                                                            value={String(field.validation.min_value ?? "")}
                                                                            onChange={(v) => updateValidation(field.id, "min_value", v)}
                                                                            unit={unitFor(field.field_type)}
                                                                            allowNegative={allowsNegative(field.field_type)}
                                                                            integer={field.field_type === "number"}
                                                                            aria-label={`${field.label || "Field"} absolute min`}
                                                                        />
                                                                    </div>
                                                                    <div>
                                                                        <Label className="text-xs text-slate-500">Absolute Max</Label>
                                                                        <SignedNumberInput
                                                                            size="sm"
                                                                            value={String(field.validation.max_value ?? "")}
                                                                            onChange={(v) => updateValidation(field.id, "max_value", v)}
                                                                            unit={unitFor(field.field_type)}
                                                                            allowNegative={allowsNegative(field.field_type)}
                                                                            integer={field.field_type === "number"}
                                                                            aria-label={`${field.label || "Field"} absolute max`}
                                                                        />
                                                                    </div>
                                                                </div>
                                                                <div className="grid grid-cols-2 gap-2">
                                                                    <div>
                                                                        <Label className="text-xs text-slate-500">Range Target Start</Label>
                                                                        <SignedNumberInput
                                                                            size="sm"
                                                                            value={String(field.validation.accepted_range_start ?? "")}
                                                                            onChange={(v) => updateValidation(field.id, "accepted_range_start", v)}
                                                                            unit={unitFor(field.field_type)}
                                                                            allowNegative={allowsNegative(field.field_type)}
                                                                            integer={field.field_type === "number"}
                                                                            aria-label={`${field.label || "Field"} range target start`}
                                                                        />
                                                                    </div>
                                                                    <div>
                                                                        <Label className="text-xs text-slate-500">Range Target End</Label>
                                                                        <SignedNumberInput
                                                                            size="sm"
                                                                            value={String(field.validation.accepted_range_end ?? "")}
                                                                            onChange={(v) => updateValidation(field.id, "accepted_range_end", v)}
                                                                            unit={unitFor(field.field_type)}
                                                                            allowNegative={allowsNegative(field.field_type)}
                                                                            integer={field.field_type === "number"}
                                                                            aria-label={`${field.label || "Field"} range target end`}
                                                                        />
                                                                    </div>
                                                                    {field.validation.accepted_range_start !== "" && field.validation.accepted_range_end !== "" && (
                                                                        <p className="col-span-2 text-[11px] text-slate-500 font-medium">
                                                                            Safe range: {Math.min(Number(field.validation.accepted_range_start), Number(field.validation.accepted_range_end))} {unitFor(field.field_type)} to {Math.max(Number(field.validation.accepted_range_start), Number(field.validation.accepted_range_end))} {unitFor(field.field_type)}
                                                                        </p>
                                                                    )}
                                                                </div>
                                                                <div>
                                                                    <Label className="text-xs text-slate-500">Prevent Duplicate Submissions (Hours Window)</Label>
                                                                    <Input
                                                                        type="number"
                                                                        value={field.validation.duplicate_hours_window}
                                                                        onChange={(e) => updateValidation(field.id, "duplicate_hours_window", e.target.value)}
                                                                        placeholder="e.g. 12"
                                                                        className="bg-white border-slate-200 text-xs text-slate-800"
                                                                    />
                                                                    <p className="mt-1 text-[10px] text-slate-400">
                                                                        {['temperature', 'weight', 'currency'].includes(field.field_type)
                                                                            ? "⚠️ Not applied to physical measurements (temperature/weight) so valid repeat readings across shifts are not blocked."
                                                                            : "Blocks identical values from being submitted within this time window."}
                                                                    </p>
                                                                </div>
                                                            </div>
                                                        ) : (
                                                            <div className="space-y-3">
                                                                <div>
                                                                    <Label className="text-xs text-slate-500">Input Validation Format</Label>
                                                                    <NativeSelect
                                                                        value={(() => {
                                                                            const matched = [
                                                                                { name: "Numbers Only", regex: "^\\d+$" },
                                                                                { name: "Email Address", regex: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$" },
                                                                                { name: "Australian Phone Number", regex: "^(?:\\+?61|0)[2-478](?:[ -]?[0-9]){8}$" },
                                                                                { name: "Postcode (4 digits)", regex: "^\\d{4}$" },
                                                                                { name: "ABN (11 digits)", regex: "^\\d{11}$" },
                                                                                { name: "Time (24hr e.g. 14:30)", regex: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" }
                                                                            ].find(p => p.regex === field.validation.regex_pattern);
                                                                            if (field.validation.regex_pattern === "") return "";
                                                                            return matched ? matched.regex : "custom";
                                                                        })()}
                                                                        onChange={(e) => {
                                                                            const val = e.target.value;
                                                                            if (val === "custom") {
                                                                                updateValidation(field.id, "regex_pattern", "^.*$");
                                                                            } else {
                                                                                updateValidation(field.id, "regex_pattern", val);
                                                                            }
                                                                        }}
                                                                        className="rounded-md border-slate-200 text-slate-800 sm:h-8 sm:text-xs"
                                                                    >
                                                                        <option value="">No restriction (Any text)</option>
                                                                        <option value="^\d+$">Numbers Only</option>
                                                                        <option value="^[^\s@]+@[^\s@]+\.[^\s@]+$">Email Address</option>
                                                                        <option value="^(?:\+?61|0)[2-478](?:[ -]?[0-9]){8}$">Australian Phone Number</option>
                                                                        <option value="^\d{4}$">Postcode (4 digits)</option>
                                                                        <option value="^\d{11}$">ABN (11 digits)</option>
                                                                        <option value="^(?:[01]\d|2[0-3]):[0-5]\d$">Time (24hr e.g. 14:30)</option>
                                                                        <option value="custom">Custom Format Pattern (Regex)</option>
                                                                    </NativeSelect>
                                                                </div>
                                                                {(![
                                                                    "",
                                                                    "^\\d+$",
                                                                    "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$",
                                                                    "^(?:\\+?61|0)[2-478](?:[ -]?[0-9]){8}$",
                                                                    "^\\d{4}$",
                                                                    "^\\d{11}$",
                                                                    "^(?:[01]\\d|2[0-3]):[0-5]\\d$"
                                                                ].includes(field.validation.regex_pattern)) && (
                                                                        <div className="pt-1">
                                                                            <Label className="text-[10px] text-slate-500 font-bold">Custom Regex Pattern</Label>
                                                                            <Input
                                                                                value={field.validation.regex_pattern}
                                                                                onChange={(e) => updateValidation(field.id, "regex_pattern", e.target.value)}
                                                                                placeholder="e.g. ^[0-9A-Z]{5}$"
                                                                                className="bg-white border-slate-200 text-xs text-slate-800 mt-0.5"
                                                                            />
                                                                        </div>
                                                                    )}
                                                            </div>
                                                        )}
                                                    </div>

                                                    <div className="space-y-3">
                                                        <Label className="text-[hsl(var(--brand))] text-xs font-bold uppercase">Conditional Rules</Label>
                                                        <div>
                                                            <Label className="text-xs text-slate-500">Require this field only if another field...</Label>
                                                            <NativeSelect
                                                                value={field.validation.conditional_field_id}
                                                                onChange={(e) => updateValidation(field.id, "conditional_field_id", e.target.value)}
                                                                className="rounded-md border-slate-200 text-slate-800 sm:h-8 sm:text-xs"
                                                            >
                                                                <option value="">(Select dependent field)</option>
                                                                {fields.filter(f => f.id !== field.id).map(f => (
                                                                    <option key={f.id} value={f.id}>{f.label || "Unnamed field"}</option>
                                                                ))}
                                                            </NativeSelect>
                                                        </div>
                                                        <div>
                                                            <Label className="text-xs text-slate-500">Matches this value:</Label>
                                                            <Input
                                                                value={field.validation.conditional_value}
                                                                onChange={(e) => updateValidation(field.id, "conditional_value", e.target.value)}
                                                                placeholder="e.g. Yes"
                                                                className="bg-white border-slate-200 text-xs text-slate-800"
                                                            />
                                                        </div>

                                                        <div className="pt-2">
                                                            <label className="flex items-center space-x-2 text-xs text-slate-600 cursor-pointer">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={field.is_required}
                                                                    onChange={(e) => updateField(field.id, "is_required", e.target.checked)}
                                                                    className="rounded border-slate-300 bg-white text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]/30"
                                                                />
                                                                <span>Always Required</span>
                                                            </label>
                                                        </div>
                                                    </div>
                                                </div>
                                            )}
                                        </CardContent>
                                    </Card>
                                ))}
                                <Button
                                    type="button"
                                    onClick={addField}
                                    className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[hsl(var(--brand))]/30 bg-[hsl(var(--brand-light))]/10 py-3 text-sm font-bold text-[hsl(var(--brand))] shadow-xs hover:border-[hsl(var(--brand))] hover:bg-[hsl(var(--brand-light))]/20 active:scale-[0.99] transition-all"
                                >
                                    <Plus className="h-4 w-4" />
                                    <span>Add Field</span>
                                </Button>
                            </div>
                        )}
                    </div>

                    <div className="min-w-0 lg:sticky lg:top-24">
                        {/*
                      * Live preview.
                      *
                      * Rendered by FormRunner itself in preview mode, not by a
                      * second set of inputs written for the builder — an author
                      * sees precisely the form staff will be given, including the
                      * warning strip a choice field shows while it has no options.
                      */}
                        <div className="space-y-2">
                            <Label className="text-[hsl(var(--brand))] text-xs font-bold uppercase tracking-wider">
                                Staff Preview
                            </Label>
                            <FormRunner
                                preview
                                open={false}
                                onClose={() => { }}
                                template={{
                                    template_id: "preview",
                                    name,
                                    description,
                                    corrective_action_required: correctiveActionRequired,
                                    employee_signature_required: employeeSignatureRequired,
                                    fields: fields.map((f, index) => {
                                        const hasValidation = f.validation && (
                                            f.validation.min_value !== "" ||
                                            f.validation.max_value !== "" ||
                                            f.validation.accepted_range_start !== "" ||
                                            f.validation.accepted_range_end !== "" ||
                                            f.validation.regex_pattern !== "" ||
                                            f.validation.duplicate_hours_window !== "" ||
                                            f.validation.conditional_field_id !== ""
                                        );

                                        const previewValidation = hasValidation ? [{
                                            validation_id: "preview-val-" + f.id,
                                            field_id: f.id,
                                            min_value: f.validation.min_value === "" ? null : Number(f.validation.min_value),
                                            max_value: f.validation.max_value === "" ? null : Number(f.validation.max_value),
                                            accepted_range_start: f.validation.accepted_range_start === "" ? null : Number(f.validation.accepted_range_start),
                                            accepted_range_end: f.validation.accepted_range_end === "" ? null : Number(f.validation.accepted_range_end),
                                            regex_pattern: f.validation.regex_pattern || null,
                                            duplicate_hours_window: f.validation.duplicate_hours_window === "" ? null : Number(f.validation.duplicate_hours_window),
                                            conditional_field_id: f.validation.conditional_field_id || null,
                                            conditional_value: f.validation.conditional_value || null,
                                            created_at: new Date().toISOString()
                                        }] : [];

                                        return {
                                            field_id: f.id,
                                            label: f.label || "Untitled field",
                                            field_type: f.field_type,
                                            instructions: f.instructions || null,
                                            is_required: f.is_required,
                                            sort_order: index,
                                            grid_columns_json: f.field_type === "grid" ? f.grid_columns_json : null,
                                            options_json: CHOICE_TYPES.includes(f.field_type)
                                                ? (f.options_json || []).map((o: string) => o.trim()).filter(Boolean)
                                                : null,
                                            validation: previewValidation,
                                        };
                                    }),
                                }}
                            />
                        </div>
                    </div>
                </div>
            </div>
            {confirmDialog}
        </form>
    );
}
