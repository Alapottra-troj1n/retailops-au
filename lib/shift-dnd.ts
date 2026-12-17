import type { DragEvent, MouseEvent } from "react";
import { hasShiftEnded } from "./business-time";

/**
 * Drag-and-drop of roster shifts between grid cells.
 *
 * A custom MIME type keeps shift drags separate from the checklist-template
 * drags on the same page (those use text/plain), so neither drop zone reacts
 * to the other's payload.
 */
export const SHIFT_DRAG_MIME = "application/x-retailops-au-shift";

/** Minimal shape the helpers below need; the roster passes its raw API rows. */
export interface DraggableShift {
    shift_id: string;
    employee_id?: string | null;
    shift_date: string;
    start_time: string; // "YYYY-MM-DDTHH:mm:ss" (business-local, no zone)
    end_time: string;
    shift_status?: string | null;
}

export function setShiftDragData(e: DragEvent, shiftId: string) {
    e.dataTransfer.setData(SHIFT_DRAG_MIME, shiftId);
    e.dataTransfer.effectAllowed = "copyMove";
}

export function getShiftDragId(e: DragEvent): string | null {
    return e.dataTransfer.getData(SHIFT_DRAG_MIME) || null;
}

/** Holding Alt (or Ctrl / ⌘) while dropping copies the shift instead of moving it. */
export function isCopyDrop(e: DragEvent | MouseEvent): boolean {
    return e.altKey || e.ctrlKey || e.metaKey;
}

export function addDaysISO(dateStr: string, days: number): string {
    const d = new Date(dateStr + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

function daysBetweenISO(from: string, to: string): number {
    return Math.round(
        (new Date(to + "T00:00:00Z").getTime() - new Date(from + "T00:00:00Z").getTime()) / 86_400_000
    );
}

/** Time-of-day parts of a shift, plus how many days after its start it ends (0 unless overnight). */
export function shiftTimeParts(shift: DraggableShift) {
    const [startDate, startPart = "09:00:00"] = shift.start_time.split("T");
    const [endDate, endPart = "17:00:00"] = shift.end_time.split("T");
    const spanDays = startDate && endDate ? Math.max(0, daysBetweenISO(startDate, endDate)) : 0;
    return { startPart, endPart, spanDays };
}

/**
 * Body for PUT /api/shift/:id that moves a shift to another day and/or
 * employee while keeping its start/end times (and overnight span).
 * roster_start / roster_end are still sent but no longer used: the API moves
 * the shift into the roster covering the target day, or grows one to that
 * day's week (ROSTER_AUDIT.md 4.7 / 9.3).
 */
export function buildMoveShiftPayload(
    shift: DraggableShift,
    targetDate: string,
    targetEmployeeId: string,
    rosterStart: string,
    rosterEnd: string
) {
    const { startPart, endPart, spanDays } = shiftTimeParts(shift);
    return {
        employee_id: targetEmployeeId,
        shift_date: targetDate,
        start_time: `${targetDate}T${startPart}`,
        end_time: `${addDaysISO(targetDate, spanDays)}T${endPart}`,
        roster_start: rosterStart,
        roster_end: rosterEnd,
    };
}

/**
 * A shift can be dragged unless it is published and has already ended — the
 * API refuses that update, so the grid should not offer it.
 *
 * `nowLocal` is the BUSINESS's "now" as a local timestamp (businessNow(tz)
 * from lib/business-time). Pass it: the end time is business wall-clock, and
 * comparing it with the browser's clock is off by the difference between the
 * viewer's timezone and the venue's. Without it the browser clock is used, as
 * before, so existing callers keep working.
 */
export function isShiftMovable(shift: DraggableShift | null | undefined, nowLocal?: string): boolean {
    if (!shift) return false;
    if (!shift.shift_status || shift.shift_status === "draft") return true;
    if (nowLocal) return !hasShiftEnded(shift, nowLocal);
    return new Date() < new Date(shift.end_time);
}
