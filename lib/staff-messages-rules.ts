/*
 * Staff message rules shared by the browser and the server: the types, input
 * validation and who a message goes to. Kept free of server imports so the
 * compose screen can show "will go to N people" with the same rule the API
 * applies. Database work lives in lib/staff-messages.ts.
 */

export const MESSAGE_KINDS = ['reminder', 'instruction', 'warning'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export const KIND_LABEL: Record<MessageKind, string> = {
    reminder: 'Reminder',
    instruction: 'Instruction',
    warning: 'Warning',
};

/** Built-in roles a message can be addressed to. Owners are senders, not an audience. */
export const AUDIENCE_ROLES = ['manager', 'supervisor', 'employee'] as const;
export type AudienceRole = (typeof AUDIENCE_ROLES)[number];

export type Audience =
    | { type: 'all' }
    | { type: 'roles'; roles: AudienceRole[]; custom_role_ids: string[] }
    | { type: 'people'; employee_ids: string[] };

export interface MessageInput {
    kind: MessageKind;
    title: string;
    body: string;
    audience: Audience;
    requires_ack: boolean;
    /** Business-local date/time to send, or null to send now. */
    schedule: { date: string; time: string } | null;
}

export const TITLE_MAX = 120;
export const BODY_MAX = 4000;
/** How far ahead a message may be scheduled. */
export const MAX_SCHEDULE_DAYS = 90;

/** Photos on one announcement (migration 066), and what each may be. */
export const PHOTO_MAX = 4;
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

/**
 * Checks the photo list sent with an announcement. `undefined` means "not
 * sent", which leaves an announcement's photos as they are. Every path must be
 * one this business uploaded (announcement-photos/<business_id>/…), so a
 * request cannot point an announcement at another business's file.
 */
export function validatePhotoPaths(
    raw: unknown,
    businessId: string
): { ok: true; value: string[] | undefined } | { ok: false; error: string } {
    if (raw === undefined || raw === null) return { ok: true, value: undefined };
    if (!Array.isArray(raw)) return { ok: false, error: 'Photos were not sent correctly. Try again.' };
    const paths = Array.from(new Set(raw.filter((p): p is string => typeof p === 'string').map(p => p.trim()).filter(Boolean)));
    if (paths.length !== raw.length) return { ok: false, error: 'Photos were not sent correctly. Try again.' };
    if (paths.length > PHOTO_MAX) return { ok: false, error: `Add up to ${PHOTO_MAX} photos.` };
    const prefix = `${businessId}/`;
    if (paths.some(p => !p.startsWith(prefix) || p.includes('..') || p.includes('//'))) {
        return { ok: false, error: 'One of the photos was not found. Remove it and add it again.' };
    }
    return { ok: true, value: paths };
}

/** Same photos in the same order. */
export const samePhotos = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((p, i) => p === b[i]);

const asStringArray = (v: unknown): string[] =>
    Array.isArray(v) ? Array.from(new Set(v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(x => x.trim()))) : [];

/** Checks a create request. Returns the cleaned input, or a message for the user. */
export function validateMessageInput(raw: unknown): { ok: true; value: MessageInput } | { ok: false; error: string } {
    const b = (raw ?? {}) as Record<string, unknown>;

    const kind = b.kind as MessageKind;
    if (!MESSAGE_KINDS.includes(kind)) return { ok: false, error: 'Choose a message type: Reminder, Instruction or Warning.' };

    const title = typeof b.title === 'string' ? b.title.trim() : '';
    if (!title) return { ok: false, error: 'Add a title.' };
    if (title.length > TITLE_MAX) return { ok: false, error: `Keep the title to ${TITLE_MAX} characters.` };

    const body = typeof b.body === 'string' ? b.body.trim() : '';
    if (!body) return { ok: false, error: 'Write the message.' };
    if (body.length > BODY_MAX) return { ok: false, error: `Keep the message to ${BODY_MAX} characters.` };

    const a = (b.audience ?? {}) as Record<string, unknown>;
    let audience: Audience;
    if (a.type === 'all') {
        audience = { type: 'all' };
    } else if (a.type === 'roles') {
        const roles = asStringArray(a.roles).filter((r): r is AudienceRole => (AUDIENCE_ROLES as readonly string[]).includes(r));
        const custom_role_ids = asStringArray(a.custom_role_ids);
        if (roles.length === 0 && custom_role_ids.length === 0) return { ok: false, error: 'Choose at least one role.' };
        audience = { type: 'roles', roles, custom_role_ids };
    } else if (a.type === 'people') {
        const employee_ids = asStringArray(a.employee_ids);
        if (employee_ids.length === 0) return { ok: false, error: 'Choose at least one person.' };
        audience = { type: 'people', employee_ids };
    } else {
        return { ok: false, error: 'Choose who should receive this message.' };
    }

    let schedule: MessageInput['schedule'] = null;
    const s = b.schedule as Record<string, unknown> | null | undefined;
    if (s && (s.date || s.time)) {
        const date = String(s.date ?? '');
        const time = String(s.time ?? '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
            return { ok: false, error: 'Pick a valid date and time to send.' };
        }
        schedule = { date, time };
    }

    return { ok: true, value: { kind, title, body, audience, requires_ack: b.requires_ack === true, schedule } };
}

/**
 * Checks a scheduled send time (UTC ISO, already converted from the business
 * clock) against now. Returns a message for the user, or null when fine.
 */
export function scheduleProblem(sendAtIso: string, now: Date = new Date()): string | null {
    const t = new Date(sendAtIso).getTime();
    if (Number.isNaN(t)) return 'Pick a valid date and time to send.';
    if (t <= now.getTime() + 60_000) return 'Pick a time in the future, or choose Send now.';
    if (t > now.getTime() + MAX_SCHEDULE_DAYS * 86_400_000) return `Schedule no more than ${MAX_SCHEDULE_DAYS} days ahead.`;
    return null;
}

/** A person who could receive a message: an active employee with a login. */
export interface Candidate {
    employee_id: string;
    user_id: string;
    role: string;              // resolved built-in role: manager / supervisor / employee / custom
    custom_role_ids: string[];
}

/** Who a message goes to. The sender never messages themselves. */
export function selectRecipients(candidates: Candidate[], audience: Audience, senderUserId: string | null): Candidate[] {
    const pool = candidates.filter(c => c.user_id && c.user_id !== senderUserId);
    if (audience.type === 'all') return pool;
    if (audience.type === 'people') {
        const wanted = new Set(audience.employee_ids);
        return pool.filter(c => wanted.has(c.employee_id));
    }
    const roles = new Set<string>(audience.roles);
    const customs = new Set(audience.custom_role_ids);
    return pool.filter(c => roles.has(c.role) || c.custom_role_ids.some(id => customs.has(id)));
}

/** A short line describing the audience, for the sent list. */
export function describeAudience(
    audience: Audience,
    names: { customRoles?: Record<string, string>; people?: Record<string, string> } = {}
): string {
    if (audience.type === 'all') return 'All staff';
    if (audience.type === 'people') {
        const list = audience.employee_ids.map(id => names.people?.[id] ?? 'someone');
        return list.length <= 3 ? list.join(', ') : `${list.slice(0, 2).join(', ')} and ${list.length - 2} others`;
    }
    const roleLabel: Record<AudienceRole, string> = { manager: 'Managers', supervisor: 'Supervisors', employee: 'Employees' };
    const parts = [
        ...audience.roles.map(r => roleLabel[r]),
        ...audience.custom_role_ids.map(id => names.customRoles?.[id] ?? 'a custom role'),
    ];
    return parts.join(', ');
}

// ── Edit and remind ─────────────────────────────────────────────────────────

/** What can still change once an announcement has been sent: its wording and type. */
export interface SentEditInput {
    kind: MessageKind;
    title: string;
    body: string;
}

/** Checks an edit to an already-sent announcement (who received it cannot change). */
export function validateSentEdit(raw: unknown): { ok: true; value: SentEditInput } | { ok: false; error: string } {
    const b = (raw ?? {}) as Record<string, unknown>;
    const full = validateMessageInput({ ...b, audience: { type: 'all' } });
    if (!full.ok) return full;
    return { ok: true, value: { kind: full.value.kind, title: full.value.title, body: full.value.body } };
}

/** Minutes between two "Remind" nudges for the same announcement. */
export const REMIND_COOLDOWN_MINUTES = 15;

/**
 * Who a "Remind" nudges: people who have not read it, or — when it needs
 * acknowledging — people who have not acknowledged it.
 */
export function remindTargets<T extends { read_at: string | null; acknowledged_at: string | null }>(
    receipts: T[],
    requiresAck: boolean
): T[] {
    return receipts.filter(r => (requiresAck ? !r.acknowledged_at : !r.read_at));
}

/** Minutes left before another "Remind" is allowed, or 0 when it is allowed now. */
export function remindWaitMinutes(lastRemindedAt: string | null, now: Date = new Date()): number {
    if (!lastRemindedAt) return 0;
    const elapsed = (now.getTime() - new Date(lastRemindedAt).getTime()) / 60_000;
    return elapsed >= REMIND_COOLDOWN_MINUTES ? 0 : Math.ceil(REMIND_COOLDOWN_MINUTES - elapsed);
}
