import { ClipboardList, FileText, Link2, ListChecks, PlayCircle } from "lucide-react";
import type { ContentType } from "@/lib/training-rules";

/** One glyph per content type, shared by every training screen. */
export const CONTENT_ICON: Record<ContentType, typeof PlayCircle> = {
    video: PlayCircle,
    google_doc: FileText,
    pdf: FileText,
    checklist: ListChecks,
    quick_guide: ClipboardList,
    external_link: Link2,
};
