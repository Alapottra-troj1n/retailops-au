"use client";

import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiPatch } from "@/lib/api-client";
import { LateReasonCancelled, withLateReason } from "./late-reason-prompt";

/* ============================================
   Marking a shift task Done / Not Done / N/A — instantly.

   The buttons used to wait for the PATCH and then for two refetches (the
   shift's checklist and every My Shifts list) before anything moved, so a tap
   looked ignored for a second or more on a phone. Now the change is written
   into the cache the moment the button is tapped (optimistic update):

     onMutate  — stop in-flight refetches, remember what was there, apply the
                 new status to the shift's checklist AND to the task counts in
                 every My Shifts list ("3/5 Tasks Done").
     onError   — put everything back and say why.
     onSettled — quietly refetch, once the last tap has landed, so the server's
                 view (completed_by, timestamps) replaces the guess.

   The server checks still apply: a refused change (proof photo missing, an
   order not finished, a closed task window) rolls the button back with the
   server's message.
   Used by My Shifts for employees and managers.
   ============================================ */

export interface TaskStatusChange {
    shiftId: string;
    id: string;
    status: string;
    reason?: string | null;
    proof_image_url?: string | null;
}

const MUTATION_KEY = ["task-status"] as const;

// Loose like the pages that render tasks: the API rows carry many fields.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

function patchOf(change: TaskStatusChange): Row {
    const patch: Row = { status: change.status };
    if (change.reason !== undefined) patch.reason = change.reason;
    if (change.proof_image_url !== undefined) patch.proof_image_url = change.proof_image_url;
    // The tick's time shows at once ("Done · 2:15 pm"); the refetch swaps in the
    // server's own time and the name. Pending clears it, as the server does.
    if (change.status === "done") patch.completed_at = new Date().toISOString();
    else if (change.status === "pending") { patch.completed_at = null; patch.completed_by_name = null; }
    return patch;
}

function patchTasks(tasks: unknown, itemId: string, patch: Row): unknown {
    if (!Array.isArray(tasks)) return tasks;
    return tasks.map((t: Row) => (t?.checklist_item_id === itemId ? { ...t, ...patch } : t));
}

/** One shift in a My Shifts list, with its task list updated. */
function patchShift(shift: Row, change: TaskStatusChange, patch: Row): Row {
    if (!shift || String(shift.shift_id) !== String(change.shiftId) || !Array.isArray(shift.ShiftChecklistItem)) return shift;
    return { ...shift, ShiftChecklistItem: patchTasks(shift.ShiftChecklistItem, change.id, patch) };
}

/** My Shifts lists are plain arrays (ongoing, grid, window) or pages ({ shifts, hasMore }). */
function patchShiftList(data: unknown, change: TaskStatusChange, patch: Row): unknown {
    if (Array.isArray(data)) return data.map((s: Row) => patchShift(s, change, patch));
    if (data && typeof data === "object" && Array.isArray((data as Row).shifts)) {
        return { ...(data as Row), shifts: (data as Row).shifts.map((s: Row) => patchShift(s, change, patch)) };
    }
    return data;
}

export function useTaskStatusMutation(options: { onSuccess?: (change: TaskStatusChange) => void } = {}) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationKey: MUTATION_KEY,
        // A shared check ticked more than an hour late asks for a reason first.
        mutationFn: ({ shiftId, id, status, reason, proof_image_url }: TaskStatusChange) =>
            withLateReason((late_reason) => apiPatch(`/shift/${shiftId}/checklist/${id}`, { status, reason, proof_image_url, late_reason })),

        onMutate: async (change) => {
            const checklistKey: QueryKey = ["shift-checklist", change.shiftId];
            await Promise.all([
                queryClient.cancelQueries({ queryKey: checklistKey }),
                queryClient.cancelQueries({ queryKey: ["my-shifts"] }),
            ]);

            const previousChecklist = queryClient.getQueryData(checklistKey);
            const previousLists = queryClient.getQueriesData({ queryKey: ["my-shifts"] });

            const patch = patchOf(change);
            queryClient.setQueryData(checklistKey, (old: unknown) => patchTasks(old, change.id, patch));
            queryClient.setQueriesData({ queryKey: ["my-shifts"] }, (old: unknown) => patchShiftList(old, change, patch));

            return { checklistKey, previousChecklist, previousLists };
        },

        onError: (err: Error, _change, context) => {
            if (context) {
                queryClient.setQueryData(context.checklistKey, context.previousChecklist);
                for (const [key, data] of context.previousLists) queryClient.setQueryData(key, data);
            }
            // Cancelling the late-reason prompt is a choice, not an error.
            if (err instanceof LateReasonCancelled) toast.message(err.message);
            else toast.error(err?.message || "The task could not be updated.");
        },

        onSuccess: (_data, change) => options.onSuccess?.(change),

        onSettled: (_data, _err, change) => {
            // Only after the LAST of several quick taps: refetching between taps
            // would flash an older state over the newer guess.
            if (queryClient.isMutating({ mutationKey: MUTATION_KEY }) > 1) return;
            queryClient.invalidateQueries({ queryKey: ["shift-checklist", change.shiftId] });
            queryClient.invalidateQueries({ queryKey: ["my-shifts"] });
        },
    });
}
