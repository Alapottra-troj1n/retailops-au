"use client";

import { useParams } from "next/navigation";
import { TemplateEditor } from "@/components/compliance/template-editor";

export default function ManagerEditComplianceTemplatePage() {
    const params = useParams();
    return <TemplateEditor role="manager" templateId={params.id as string} />;
}
