import { AlertTriangle, BellRing, ClipboardList, type LucideIcon } from "lucide-react";
import type { MessageKind } from "@/lib/staff-messages-rules";

/**
 * How each message type looks, everywhere it appears. Status colours follow
 * DESIGN.md: a tinted chip with a darker text tone, never used as decoration.
 */
export const KIND_META: Record<MessageKind, { label: string; hint: string; icon: LucideIcon; chip: string; iconWrap: string }> = {
    warning: {
        label: "Warning",
        hint: "Something must stop or change. Use sparingly.",
        icon: AlertTriangle,
        chip: "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))] border-[hsl(var(--danger))]/30",
        iconWrap: "bg-[hsl(var(--danger-light))] text-[hsl(var(--danger-fg))]",
    },
    instruction: {
        label: "Instruction",
        hint: "How something should be done.",
        icon: ClipboardList,
        chip: "bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))] border-[hsl(var(--brand))]/25",
        iconWrap: "bg-[hsl(var(--brand))]/10 text-[hsl(var(--brand))]",
    },
    reminder: {
        label: "Reminder",
        hint: "A nudge about something coming up.",
        icon: BellRing,
        chip: "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))] border-[hsl(var(--warning))]/30",
        iconWrap: "bg-[hsl(var(--warning-light))] text-[hsl(var(--warning-fg))]",
    },
};

/** The kind stored on a STAFF_MESSAGE notification (`entity_type = staff_message:<kind>`). */
export function kindFromEntityType(entityType: string | null | undefined): MessageKind | null {
    const k = String(entityType ?? "").split(":")[1];
    return k === "warning" || k === "instruction" || k === "reminder" ? k : null;
}
