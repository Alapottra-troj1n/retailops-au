"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { FormBuilder } from "@/components/compliance/form-builder";
import { apiPost } from "@/lib/api-client";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

export default function CreateComplianceTemplatePage() {
    const router = useRouter();
    const [isSaving, setIsSaving] = useState(false);

    const createMutation = useMutation({
        mutationFn: (data: any) => apiPost("/compliance-templates", data),
        onMutate: () => {
            setIsSaving(true);
        },
        onSuccess: () => {
            toast.success("Template created successfully!");
            router.push("/manager/compliance-templates");
        },
        onError: (err: any) => {
            toast.error(err.message || "Failed to create compliance template");
            setIsSaving(false);
        }
    });

    const handleSave = (data: any) => {
        createMutation.mutate(data);
    };

    return (
        <DashboardLayout 
            role="manager"
            pageTitle="Build Compliance Template" 
            pageDescription="Design a zero-code compliance template. Add fields, configure ranges, and set sign-off enforcements."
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

                <FormBuilder onSave={handleSave} isSaving={isSaving} />
            </div>
        </DashboardLayout>
    );
}
