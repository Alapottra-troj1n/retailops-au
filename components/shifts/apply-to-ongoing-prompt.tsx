"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiGet, apiPost } from "@/lib/api-client";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";

type OngoingShift = { shift_id: string; start_time: string; end_time: string; employee_name: string | null };

/** "2:00 pm" from a stored "YYYY-MM-DD HH:mm:ss" business-local time. */
function timeOf(ts: string): string {
    const [h = 0, m = 0] = String(ts).replace("T", " ").split(" ")[1]?.split(":").map(Number) ?? [];
    const suffix = h >= 12 ? "pm" : "am";
    return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${suffix}`;
}

/**
 * Template and order-category edits only reach shifts that have not started.
 * After an edit, this asks whether to apply it to the shifts in progress that
 * use it too. `basePath` is "/checklist-templates" or "/order-categories".
 * Edits come in bursts (typing, toggles), so it asks once things settle.
 *
 * Call `changed(id)` after each successful change and render `prompt` once
 * in the page.
 */
export function useApplyToOngoingPrompt(
    basePath: "/checklist-templates" | "/order-categories" = "/checklist-templates",
    noun = "template"
) {
    const queryClient = useQueryClient();
    const [pending, setPending] = useState<{ id: string; shifts: OngoingShift[] } | null>(null);
    const [applying, setApplying] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

    const changed = useCallback((id: string | null | undefined) => {
        if (!id) return;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(async () => {
            try {
                const res = await apiGet<{ count: number; shifts: OngoingShift[] }>(`${basePath}/${id}/ongoing-shifts`);
                if (res.count > 0) setPending({ id, shifts: res.shifts });
            } catch (err) {
                // Asking is a convenience; the change itself is already saved.
                console.error("[ApplyToOngoing] Could not check shifts in progress:", err);
            }
        }, 1500);
    }, [basePath]);

    const apply = async () => {
        if (!pending) return;
        setApplying(true);
        try {
            const res = await apiPost<{ shifts: number; added: number; removed: number }>(`${basePath}/${pending.id}/ongoing-shifts`);
            const parts = [
                res.added > 0 && `${res.added} task${res.added === 1 ? "" : "s"} added`,
                res.removed > 0 && `${res.removed} removed`,
            ].filter(Boolean);
            toast.success(`Updated ${res.shifts} shift${res.shifts === 1 ? "" : "s"} in progress${parts.length ? ` (${parts.join(", ")})` : ""}`);
            queryClient.invalidateQueries({ queryKey: ["shift-checklist"] });
            queryClient.invalidateQueries({ queryKey: ["shifts"] });
            queryClient.invalidateQueries({ queryKey: ["checklist-review"] });
            setPending(null);
        } catch (err: any) {
            toast.error(err?.message || "Could not update the shifts in progress");
        } finally {
            setApplying(false);
        }
    };

    const count = pending?.shifts.length ?? 0;
    const shown = pending?.shifts.slice(0, 5) ?? [];

    const prompt = (
        <ConfirmationModal
            isOpen={!!pending}
            onClose={() => !applying && setPending(null)}
            onConfirm={apply}
            isLoading={applying}
            variant="info"
            title="Apply changes to shifts in progress?"
            confirmLabel="Apply now"
            cancelLabel="Not now"
            description={
                <span className="block space-y-2 text-left">
                    <span className="block">
                        {count === 1 ? "1 shift that has already started uses" : `${count} shifts that have already started use`} this {noun}.
                        Your changes are saved for upcoming shifts. Do you also want to update {count === 1 ? "this shift" : "these shifts"} now?
                    </span>
                    <span className="block">
                        {shown.map(s => (
                            <span key={s.shift_id} className="block font-medium text-[hsl(var(--foreground))]">
                                • {s.employee_name || "Unassigned"}, {timeOf(s.start_time)} – {timeOf(s.end_time)}
                            </span>
                        ))}
                        {count > shown.length && <span className="block">and {count - shown.length} more</span>}
                    </span>
                    <span className="block text-xs">Tasks already ticked, photographed or filled in are never changed.</span>
                </span>
            }
        />
    );

    return { changed, prompt };
}
