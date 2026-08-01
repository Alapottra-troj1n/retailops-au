"use client";

import React, { useState } from "react";
import { useRouter, useParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { FormBuilder } from "@/components/compliance/form-builder";
import { apiGet, apiPatch } from "@/lib/api-client";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

export default function EditComplianceTemplatePage() {
    const router = useRouter();
    const params = useParams();
    const id = params.id as string;
    const queryClient = useQueryClient();
    const [isSaving, setIsSaving] = useState(false);

    const { data: template, isLoading } = useQuery({
        queryKey: ["compliance-template-details", id],
        queryFn: () => apiGet<any>(`/compliance-templates/${id}`)
    });

    const editMutation = useMutation({
        mutationFn: (data: any) => apiPatch(`/compliance-templates/${id}`, data),
        onMutate: () => {
            setIsSaving(true);
        },
        onSuccess: () => {
            toast.success("Template updated successfully!");
            queryClient.invalidateQueries({ queryKey: ["compliance-templates"] });
            queryClient.invalidateQueries({ queryKey: ["compliance-template-details", id] });
            router.push("/manager/compliance-templates");
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to update compliance template");
            setIsSaving(false);
        }
    });

    const handleSave = (data: any) => {
        editMutation.mutate(data);
    };

    return (
        <DashboardLayout 
            role="manager"
            pageTitle="Edit Compliance Template" 
            pageDescription="Modify validation rules, field variables, or configurations. Changes are tracked for audit history."
        >
            <div className="space-y-4">
                <div>
                    <Button 
                        variant="ghost" 
                        onClick={() => router.push("/manager/compliance-templates")}
                        className="text-slate-500 hover:bg-transparent hover:text-slate-500 flex items-center space-x-1 pl-0"
                    >
                        <ArrowLeft className="h-4 w-4" />
                        <span>Back to Templates</span>
                    </Button>
                </div>

                {isLoading ? (
                    <div className="py-12 text-center text-slate-400">Loading template details...</div>
                ) : !template ? (
                    <div className="py-12 text-center text-red-500">Compliance template not found.</div>
                ) : (
                    <FormBuilder initialData={template} onSave={handleSave} isSaving={isSaving} />
                )}
            </div>
        </DashboardLayout>
    );
}
