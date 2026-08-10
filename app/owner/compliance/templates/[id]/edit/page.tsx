"use client";

import { useParams } from "next/navigation";
import { TemplateEditor } from "@/components/compliance/template-editor";

export default function OwnerEditComplianceTemplatePage() {
    const params = useParams();
    return <TemplateEditor role="owner" templateId={params.id as string} />;
}
