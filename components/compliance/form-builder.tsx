import React, { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Plus, Trash2, Settings2, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { FormRunner } from "@/components/compliance/form-runner";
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
        initialData?.fields?.map((f: any) => ({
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
        })) || []
    );

    const [activeSettingsFieldId, setActiveSettingsFieldId] = useState<string | null>(null);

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

    const removeField = (id: string) => {
        setFields(fields.filter(f => f.id !== id));
        if (activeSettingsFieldId === id) setActiveSettingsFieldId(null);
    };

    const updateField = (id: string, key: string, value: any) => {
        setFields(fields.map(f => {
            if (f.id === id) {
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

    const handleRemoveFieldOption = (fieldId: string, index: number) => {
        setFields(fields.map(f =>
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

    const handleRemoveFieldGridColumn = (fieldId: string, colId: string) => {
        setFields(fields.map(f => {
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
            <Card className="border border-[hsl(var(--border))] bg-white text-slate-800 shadow-sm">
                <CardContent className="pt-6 space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-2">
                            <Label htmlFor="template-name" className="text-slate-700 font-medium">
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
                                className="bg-white border-slate-200 text-slate-800 placeholder-slate-400 focus:ring-1 focus:ring-[hsl(var(--brand))]/50 focus:border-[hsl(var(--brand))]/50"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="template-desc" className="text-slate-700 font-medium">Instructions / Description</Label>
                            <Input
                                id="template-desc"
                                value={description}
                                onChange={(e) => setDescription(e.target.value)}
                                placeholder="Describe what the staff must do..."
                                className="bg-white border-slate-200 text-slate-800 placeholder-slate-400 focus:ring-1 focus:ring-[hsl(var(--brand))]/50 focus:border-[hsl(var(--brand))]/50"
                            />
                        </div>
                    </div>

                    <div className="pt-4 border-t border-slate-100">
                        <Label className="text-slate-400 text-[10px] uppercase tracking-wider font-bold">Rules & Enforcements</Label>
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3 mt-3">
                            <label className="flex items-start space-x-3 p-3.5 bg-slate-50 hover:bg-slate-100/70 border border-slate-100 rounded-2xl cursor-pointer select-none transition-all duration-200">
                                <input
                                    type="checkbox"
                                    checked={managerApprovalRequired}
                                    onChange={(e) => setManagerApprovalRequired(e.target.checked)}
                                    className="rounded border-slate-300 bg-white text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]/30 h-4 w-4 mt-0.5"
                                />
                                <div className="space-y-0.5">
                                    <span className="text-xs font-bold text-slate-800 block">Manager Review Required</span>
                                    <p className="text-[10px] text-slate-500 leading-snug">Submitted logs are held in 'Pending Approval' until reviewed by a manager.</p>
                                </div>
                            </label>
                            <label className="flex items-start space-x-3 p-3.5 bg-slate-50 hover:bg-slate-100/70 border border-slate-100 rounded-2xl cursor-pointer select-none transition-all duration-200">
                                <input
                                    type="checkbox"
                                    checked={employeeSignatureRequired}
                                    onChange={(e) => setEmployeeSignatureRequired(e.target.checked)}
                                    className="rounded border-slate-300 bg-white text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]/30 h-4 w-4 mt-0.5"
                                />
                                <div className="space-y-0.5">
                                    <span className="text-xs font-bold text-slate-800 block">Employee Signature Required</span>
                                    <p className="text-[10px] text-slate-500 leading-snug">Forces the employee to digitally sign using a signature pad before submitting.</p>
                                </div>
                            </label>
                            <label className="flex items-start space-x-3 p-3.5 bg-slate-50 hover:bg-slate-100/70 border border-slate-100 rounded-2xl cursor-pointer select-none transition-all duration-200">
                                <input
                                    type="checkbox"
                                    checked={managerSignatureRequired}
                                    onChange={(e) => setManagerSignatureRequired(e.target.checked)}
                                    className="rounded border-slate-300 bg-white text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]/30 h-4 w-4 mt-0.5"
                                />
                                <div className="space-y-0.5">
                                    <span className="text-xs font-bold text-slate-800 block">Manager Signature Required</span>
                                    <p className="text-[10px] text-slate-500 leading-snug">Forces the manager/owner to sign their own signature to sign off on the log.</p>
                                </div>
                            </label>
                            <label className="flex items-start space-x-3 p-3.5 bg-slate-50 hover:bg-slate-100/70 border border-slate-100 rounded-2xl cursor-pointer select-none transition-all duration-200">
                                <input
                                    type="checkbox"
                                    checked={photoRequired}
                                    onChange={(e) => setPhotoRequired(e.target.checked)}
                                    className="rounded border-slate-300 bg-white text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]/30 h-4 w-4 mt-0.5"
                                />
                                <div className="space-y-0.5">
                                    <span className="text-xs font-bold text-slate-800 block">Photo Proof Required</span>
                                    <p className="text-[10px] text-slate-500 leading-snug">Allows adding photo upload requirements for form validation and verification.</p>
                                </div>
                            </label>
                            <label className="flex items-start space-x-3 p-3.5 bg-slate-50 hover:bg-slate-100/70 border border-slate-100 rounded-2xl cursor-pointer select-none transition-all duration-200">
                                <input
                                    type="checkbox"
                                    checked={correctiveActionRequired}
                                    onChange={(e) => setCorrectiveActionRequired(e.target.checked)}
                                    className="rounded border-slate-300 bg-white text-[hsl(var(--brand))] focus:ring-[hsl(var(--brand))]/30 h-4 w-4 mt-0.5"
                                />
                                <div className="space-y-0.5">
                                    <span className="text-xs font-bold text-slate-800 block">Corrective Action Required</span>
                                    <p className="text-[10px] text-slate-500 leading-snug">Forces employees to document actions taken if any entered value is out of range.</p>
                                </div>
                            </label>
                        </div>
                    </div>

                    <div className="pt-4 border-t border-slate-100">
                        <Label className="text-slate-400 text-[10px] uppercase tracking-wider font-bold">Alert Recipients</Label>
                        <p className="mt-1 text-xs text-slate-500">
                            Who gets told when a reading fails validation or a log needs sign-off.
                            Leave all unticked to alert every owner and manager.
                        </p>
                        {possibleRecipients.length === 0 ? (
                            <p className="mt-3 text-xs italic text-slate-400">No owners or managers found.</p>
                        ) : (
                            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                {possibleRecipients.map((r) => {
                                    const checked = notificationRecipients.includes(r.user_id);
                                    return (
                                        <label
                                            key={r.user_id}
                                            className={cn(
                                                "flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 transition-all select-none",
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
                                                <span className="block truncate text-sm font-bold text-slate-700">{r.name}</span>
                                                <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">{r.role}</span>
                                            </span>
                                        </label>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </CardContent>
            </Card>

            <div className="space-y-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <h3 className="text-lg font-bold text-slate-800">Form Fields</h3>
                    <Button
                        type="button"
                        onClick={addField}
                        className="flex h-11 w-full items-center justify-center gap-2 bg-[hsl(var(--brand))] font-semibold text-white shadow-sm hover:bg-[hsl(var(--brand))]/90 sm:h-10 sm:w-auto"
                    >
                        <Plus className="h-4 w-4" />
                        <span>Add Field</span>
                    </Button>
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
                    <div className="py-12 border-2 border-dashed border-slate-200 rounded-lg text-center text-sm text-slate-400 bg-white shadow-sm">
                        No fields defined. Click "Add Field" to start building.
                    </div>
                ) : (
                    <div className="space-y-4">
                        {fields.map((field, idx) => (
                            <Card key={field.id} className="border border-[hsl(var(--border))] bg-white text-slate-800 relative shadow-sm hover:border-[hsl(var(--brand))]/30 transition-all">
                                <CardContent className="pt-6 space-y-4">
                                    {/*
                                      The settings and delete controls sit in
                                      their own row above the inputs on a phone,
                                      and beside them from md up. Kept inline,
                                      the two icon buttons and their pl-4 gutter
                                      took a fixed ~88px out of a 320px content
                                      width, squeezing every field input in the
                                      card for the whole of its height.
                                    */}
                                    <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                                        <div className="flex items-center justify-between gap-2 md:order-2 md:justify-end md:pl-4">
                                            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 md:hidden">
                                                Field {idx + 1}
                                            </span>
                                            <div className="flex items-center gap-1">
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
                                                                <Input
                                                                    type="number"
                                                                    value={field.validation.min_value}
                                                                    onChange={(e) => updateValidation(field.id, "min_value", e.target.value)}
                                                                    className="bg-white border-slate-200 text-xs text-slate-800"
                                                                />
                                                            </div>
                                                            <div>
                                                                <Label className="text-xs text-slate-500">Absolute Max</Label>
                                                                <Input
                                                                    type="number"
                                                                    value={field.validation.max_value}
                                                                    onChange={(e) => updateValidation(field.id, "max_value", e.target.value)}
                                                                    className="bg-white border-slate-200 text-xs text-slate-800"
                                                                />
                                                            </div>
                                                        </div>
                                                        <div className="grid grid-cols-2 gap-2">
                                                            <div>
                                                                <Label className="text-xs text-slate-500">Range Target Start</Label>
                                                                <Input
                                                                    type="number"
                                                                    value={field.validation.accepted_range_start}
                                                                    onChange={(e) => updateValidation(field.id, "accepted_range_start", e.target.value)}
                                                                    className="bg-white border-slate-200 text-xs text-slate-800"
                                                                />
                                                            </div>
                                                            <div>
                                                                <Label className="text-xs text-slate-500">Range Target End</Label>
                                                                <Input
                                                                    type="number"
                                                                    value={field.validation.accepted_range_end}
                                                                    onChange={(e) => updateValidation(field.id, "accepted_range_end", e.target.value)}
                                                                    className="bg-white border-slate-200 text-xs text-slate-800"
                                                                />
                                                            </div>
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
                    </div>
                )}
                    </div>

                    <div className="min-w-0 lg:sticky lg:top-4">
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
                            onClose={() => {}}
                            template={{
                                template_id: "preview",
                                name,
                                description,
                                corrective_action_required: correctiveActionRequired,
                                employee_signature_required: employeeSignatureRequired,
                                fields: fields.map((f, index) => ({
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
                                    validation: [],
                                })),
                            }}
                        />
                    </div>
                    </div>
                </div>
            </div>

            <div className="flex justify-end pt-4">
                <Button
                    type="submit"
                    disabled={isSaving}
                    className="h-12 w-full bg-[hsl(var(--brand))] px-6 font-bold text-white shadow-md hover:bg-[hsl(var(--brand))]/90 sm:h-10 sm:w-auto"
                >
                    {isSaving ? "Saving..." : "Save Template"}
                </Button>
            </div>
        </form>
    );
}
