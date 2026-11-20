import type { Audience, AudienceRole, MessageKind } from "@/lib/staff-messages-rules";

export type AnnouncementStatus = "scheduled" | "sending" | "sent" | "cancelled" | "failed";

/** An announcement as the owner/manager list shows it. */
export interface Announcement {
    message_id: string;
    kind: MessageKind;
    title: string;
    body: string;
    audience: Audience;
    requires_ack: boolean;
    send_at: string | null;
    status: AnnouncementStatus;
    sent_at: string | null;
    recipient_count: number;
    created_at: string;
    edited_at: string | null;
    last_reminded_at: string | null;
    read_count: number;
    acknowledged_count: number;
    sender_name: string | null;
}

export interface AnnouncementRecipient {
    employee_id: string | null;
    name: string;
    role_title: string | null;
    read_at: string | null;
    acknowledged_at: string | null;
}

/** A photo on an announcement (066): its storage path and a short-lived URL to show it. */
export interface AnnouncementPhoto {
    path: string;
    url: string | null;
}

export interface AnnouncementDetail extends Omit<Announcement, "read_count" | "acknowledged_count" | "sender_name"> {
    recipients: AnnouncementRecipient[];
    photos?: AnnouncementPhoto[];
}

/** What the "who receives this" picker offers. */
export interface AudienceOptions {
    total: number;
    roles: { role: AudienceRole; count: number }[];
    custom_roles: { role_id: string; name: string; count: number }[];
    people: { employee_id: string; name: string; role: string; role_label: string; custom_role_ids: string[] }[];
}

export const ROLE_LABEL: Record<AudienceRole, string> = { manager: "Managers", supervisor: "Supervisors", employee: "Employees" };

/** "Mon 28 Sep, 4:50 pm" on the business's clock (not the viewer's). */
export const formatWhen = (iso: string | null | undefined, timeZone?: string) =>
    iso ? new Date(iso).toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone }) : "";

/** How many still need nudging, by the same rule the Remind API uses. */
export function pendingCount(a: Pick<Announcement, "recipient_count" | "read_count" | "acknowledged_count" | "requires_ack">): number {
    return a.recipient_count - (a.requires_ack ? a.acknowledged_count : a.read_count);
}
