"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { FormBuilder } from "@/components/compliance/form-builder";
import { apiGet, apiPost, apiPatch } from "@/lib/api-client";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

/**
 * Create/edit shell for a compliance template.
 *
 * Replaces four near-identical page files (owner/manager × create/edit).
 * Pass `templateId` to edit an existing template; omit it to create.
 */
export function TemplateEditor({
    role,
    templateId,
}: {
    role: "owner" | "manager";
    templateId?: string;
}) {
    const router = useRouter();
    const queryClient = useQueryClient();
    const [isSaving, setIsSaving] = useState(false);
    const isEdit = !!templateId;

    const backToList = () => router.push(`/${role}/compliance?tab=logs`);

    const { data: template, isLoading } = useQuery({
        queryKey: ["compliance-template-details", templateId],
        queryFn: () => apiGet<any>(`/compliance-templates/${templateId}`),
        enabled: isEdit,
    });

    const saveMutation = useMutation({
        mutationFn: (data: any) =>
            isEdit
                ? apiPatch(`/compliance-templates/${templateId}`, data)
                : apiPost("/compliance-templates", data),
        onMutate: () => {
            setIsSaving(true);
        },
        onSuccess: () => {
            toast.success(isEdit ? "Template updated successfully!" : "Template created successfully!");
            queryClient.invalidateQueries({ queryKey: ["compliance-templates"] });
            if (isEdit) {
                queryClient.invalidateQueries({ queryKey: ["compliance-template-details", templateId] });
            }
            backToList();
        },
        onError: (err: any) => {
            toast.error(err.message || `Failed to ${isEdit ? "update" : "create"} compliance template`);
            setIsSaving(false);
        },
    });

    return (
        <DashboardLayout
            role={role}
            pageTitle={isEdit ? "Edit Compliance Template" : "Build Compliance Template"}
            pageDescription={
                isEdit
                    ? "Modify validation rules, field variables, or configurations. Changes are tracked for audit history."
                    : "Design a zero-code compliance template. Add fields, configure ranges, and set sign-off enforcements."
            }
        >
            <div className="space-y-4">
                <div>
                    <Button
                        variant="ghost"
                        onClick={backToList}
                        className="text-slate-500 hover:bg-transparent hover:text-slate-500 flex items-center space-x-1 pl-0"
                    >
                        <ArrowLeft className="h-4 w-4" />
                        <span>Back to Templates</span>
                    </Button>
                </div>

                {isEdit && isLoading ? (
                    <div className="py-12 text-center text-slate-400">Loading template details...</div>
                ) : isEdit && !template ? (
                    <div className="py-12 text-center text-red-500">Compliance template not found.</div>
                ) : (
                    <FormBuilder
                        initialData={isEdit ? template : undefined}
                        onSave={(data: any) => saveMutation.mutate(data)}
                        isSaving={isSaving}
                    />
                )}
            </div>
        </DashboardLayout>
    );
}
