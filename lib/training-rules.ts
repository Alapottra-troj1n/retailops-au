/*
 * Training & SOP Hub rules shared by the browser and the server (migration 050,
 * igatraing.pdf). Pure: the types, input validation, link → embed conversion,
 * who an item is for, and an assignment's status. Database work lives in
 * lib/training-engine.ts.
 *
 * The hub stores metadata and links only. Videos and documents stay on YouTube
 * or Google Drive; the app embeds them where the host allows and otherwise
 * opens them in a new tab.
 */

import type { Audience, AudienceRole } from '@/lib/staff-messages-rules';
import { htmlToPlainLines, isRichText, richTextIsEmpty } from '@/lib/training-rich-text';

export type { Audience, AudienceRole };

export const CONTENT_TYPES = ['video', 'google_doc', 'pdf', 'checklist', 'quick_guide', 'external_link'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

export const CONTENT_TYPE_LABEL: Record<ContentType, string> = {
    video: 'Video',
    google_doc: 'Google Doc',
    pdf: 'PDF',
    checklist: 'Checklist',
    quick_guide: 'Quick Guide',
    external_link: 'External Link',
};

export const SOURCES = ['youtube', 'google_drive', 'internal_app', 'supplier_portal', 'other'] as const;
export type Source = (typeof SOURCES)[number];

export const SOURCE_LABEL: Record<Source, string> = {
    youtube: 'YouTube',
    google_drive: 'Google Drive',
    internal_app: 'Inside the app',
    supplier_portal: 'Supplier portal',
    other: 'Other website',
};

/** Seeded for a business the first time it opens the hub (PDF §11). */
export const DEFAULT_CATEGORIES = [
    'POS', 'Ordering', 'Reports', 'Delivery Apps', 'Opening Shift',
    'Closing Shift', 'Stock', 'Safety', 'Customer Service',
] as const;

export const TITLE_MAX = 150;
export const DESCRIPTION_MAX = 1000;
/**
 * Guides and notes are effectively unlimited (2026-11-18, the owner asked for
 * "unlimited text"). Two million characters is a safety stop, not a writing
 * limit: about 300 pages, and images are links, not embedded data.
 */
export const STEPS_MAX = 2_000_000;
export const URL_MAX = 2000;
export const PACK_NAME_MAX = 120;
export const CATEGORY_NAME_MAX = 60;

/** Refresher intervals offered (PDF §13 "retraining due dates"). */
export const RETRAIN_OPTIONS = [1, 3, 6, 12, 24] as const;
export const RETRAIN_LABEL: Record<number, string> = { 1: 'Every month', 3: 'Every 3 months', 6: 'Every 6 months', 12: 'Every year', 24: 'Every 2 years' };
/** A refresher shows up as due this many days before the completion runs out. */
export const REFRESHER_WINDOW_DAYS = 14;

export const QUIZ_MAX_QUESTIONS = 20;
export const QUIZ_MAX_OPTIONS = 6;
export const QUIZ_TEXT_MAX = 300;

/** Content kept inside the app — no link needed. */
export const IN_APP_TYPES: ContentType[] = ['checklist', 'quick_guide'];
export const needsUrl = (type: ContentType) => !IN_APP_TYPES.includes(type);

// ── Shapes ─────────────────────────────────────────────────────────────────

export interface TrainingCategory {
    category_id: string;
    name: string;
    sort_order: number;
}

/** One multiple-choice question. `answer` is the index of the right option and never leaves the server. */
export interface QuizQuestion {
    question: string;
    options: string[];
    answer: number;
}
/** What staff are sent: the question without its answer. */
export type PublicQuizQuestion = Omit<QuizQuestion, 'answer'>;

export interface TrainingItem {
    item_id: string;
    title: string;
    category_id: string | null;
    content_type: ContentType;
    source: Source;
    url: string | null;
    description: string | null;
    steps: string | null;
    roles: AudienceRole[];
    custom_role_ids: string[];
    estimated_minutes: number | null;
    version: string | null;
    requires_signoff: boolean;
    is_active: boolean;
    created_at: string;
    updated_at: string;
    // Migration 055 — absent until it is run, so treat as optional.
    quiz?: QuizQuestion[] | null;
    quiz_pass_percent?: number;
    retrain_months?: number | null;
    is_sensitive?: boolean;
}

export interface TrainingPack {
    pack_id: string;
    name: string;
    description: string | null;
    roles: AudienceRole[];
    custom_role_ids: string[];
    is_active: boolean;
    item_ids: string[];
    // Migration 055.
    auto_assign?: boolean;
    auto_due_days?: number | null;
}

export type StoredStatus = 'not_started' | 'completed';
/**
 * What people see. Worked out, never stored:
 *   overdue        past its due date (or its refresher date) and not done
 *   refresher_due  done before, but that completion runs out within
 *                  REFRESHER_WINDOW_DAYS — it needs doing again
 */
export type AssignmentStatus = 'not_started' | 'overdue' | 'completed' | 'refresher_due';

export const STATUS_LABEL: Record<AssignmentStatus, string> = {
    not_started: 'Not started',
    overdue: 'Overdue',
    completed: 'Completed',
    refresher_due: 'Refresher due',
};

export interface TrainingAssignment {
    assignment_id: string;
    item_id: string;
    employee_id: string;
    pack_id: string | null;
    assigned_date: string;
    due_date: string | null;
    status: StoredStatus;
    completed_at: string | null;
    assigned_by: string | null;
    signed_off_by: string | null;
    signed_off_at: string | null;
    // Migration 055.
    quiz_score?: number | null;
    quiz_attempts?: number;
}

// ── Validation ─────────────────────────────────────────────────────────────

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const AUDIENCE_ROLE_SET = new Set<string>(['manager', 'supervisor', 'employee']);

const asStringArray = (v: unknown): string[] =>
    Array.isArray(v) ? Array.from(new Set(v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(x => x.trim()))) : [];

const optionalText = (v: unknown, max: number): string | null | 'too-long' => {
    if (typeof v !== 'string') return null;
    const t = v.trim();
    if (!t) return null;
    return t.length > max ? 'too-long' : t;
};

export function isHttpsUrl(value: string): boolean {
    try {
        const u = new URL(value);
        return u.protocol === 'https:' && !!u.hostname;
    } catch {
        return false;
    }
}

export interface ItemInput {
    title: string;
    category_id: string | null;
    content_type: ContentType;
    source: Source;
    url: string | null;
    description: string | null;
    steps: string | null;
    roles: AudienceRole[];
    custom_role_ids: string[];
    estimated_minutes: number | null;
    version: string | null;
    requires_signoff: boolean;
    is_active: boolean;
    quiz: QuizQuestion[] | null;
    quiz_pass_percent: number;
    retrain_months: number | null;
    is_sensitive: boolean;
}

/** Checks the quiz part of an item: 1–20 questions, 2–6 options each, one right answer. */
export function validateQuiz(raw: unknown): Result<QuizQuestion[] | null> {
    if (raw === undefined || raw === null) return { ok: true, value: null };
    if (!Array.isArray(raw)) return { ok: false, error: 'The quiz is not in the right shape.' };
    if (raw.length === 0) return { ok: true, value: null };
    if (raw.length > QUIZ_MAX_QUESTIONS) return { ok: false, error: `Keep the quiz to ${QUIZ_MAX_QUESTIONS} questions.` };

    const out: QuizQuestion[] = [];
    for (let i = 0; i < raw.length; i++) {
        const q = (raw[i] ?? {}) as Record<string, unknown>;
        const n = i + 1;
        const question = typeof q.question === 'string' ? q.question.trim() : '';
        if (!question) return { ok: false, error: `Question ${n} needs wording.` };
        if (question.length > QUIZ_TEXT_MAX) return { ok: false, error: `Question ${n} is too long.` };
        const rawOptions = Array.isArray(q.options) ? q.options : [];
        if (rawOptions.some(o => typeof o !== 'string' || !o.trim())) return { ok: false, error: `Fill in or remove the empty answer in question ${n}.` };
        const options = rawOptions.map(o => String(o).trim());
        if (options.length < 2) return { ok: false, error: `Question ${n} needs at least two answers.` };
        if (options.length > QUIZ_MAX_OPTIONS) return { ok: false, error: `Question ${n} can have up to ${QUIZ_MAX_OPTIONS} answers.` };
        if (options.some(o => o.length > QUIZ_TEXT_MAX)) return { ok: false, error: `An answer in question ${n} is too long.` };
        const answer = Number(q.answer);
        if (q.answer === null || q.answer === undefined || !Number.isInteger(answer) || answer < 0 || answer >= options.length) {
            return { ok: false, error: `Mark the right answer for question ${n}.` };
        }
        out.push({ question, options, answer });
    }
    return { ok: true, value: out };
}

/** Checks a create/edit request for a training item. */
export function validateItemInput(raw: unknown): Result<ItemInput> {
    const b = (raw ?? {}) as Record<string, unknown>;

    const title = typeof b.title === 'string' ? b.title.trim() : '';
    if (!title) return { ok: false, error: 'Add a title.' };
    if (title.length > TITLE_MAX) return { ok: false, error: `Keep the title to ${TITLE_MAX} characters.` };

    const content_type = b.content_type as ContentType;
    if (!CONTENT_TYPES.includes(content_type)) return { ok: false, error: 'Choose a content type.' };

    const source = (b.source ?? 'other') as Source;
    if (!SOURCES.includes(source)) return { ok: false, error: 'Choose where the content is hosted.' };

    const rawUrl = typeof b.url === 'string' ? b.url.trim() : '';
    let url: string | null = null;
    if (rawUrl) {
        if (rawUrl.length > URL_MAX) return { ok: false, error: 'That link is too long.' };
        if (!isHttpsUrl(rawUrl)) return { ok: false, error: 'The link must start with https://' };
        url = rawUrl;
    }
    if (needsUrl(content_type) && !url) return { ok: false, error: 'Paste the link to the video or document.' };

    const description = optionalText(b.description, DESCRIPTION_MAX);
    if (description === 'too-long') return { ok: false, error: `Keep the description to ${DESCRIPTION_MAX} characters.` };

    let steps = optionalText(b.steps, STEPS_MAX);
    if (steps === 'too-long') return { ok: false, error: 'That guide is too long to save. Split it into two items.' };
    // A checklist is one plain line per tick box; formatted text from the
    // editor is flattened to lines. Elsewhere an untouched editor ("<p></p>")
    // counts as nothing written.
    if (steps && isRichText(steps)) {
        if (content_type === 'checklist') steps = htmlToPlainLines(steps) || null;
        else if (richTextIsEmpty(steps)) steps = null;
    }
    if (content_type === 'checklist' && checklistLines(steps).length === 0) {
        return { ok: false, error: 'Add at least one checklist line.' };
    }
    if (content_type === 'quick_guide' && !steps && !url) {
        return { ok: false, error: 'Write the guide, or paste a link to it.' };
    }

    let estimated_minutes: number | null = null;
    if (b.estimated_minutes !== undefined && b.estimated_minutes !== null && b.estimated_minutes !== '') {
        const n = Number(b.estimated_minutes);
        if (!Number.isInteger(n) || n < 1 || n > 600) return { ok: false, error: 'Estimated time must be between 1 and 600 minutes.' };
        estimated_minutes = n;
    }

    const version = optionalText(b.version, 20);
    if (version === 'too-long') return { ok: false, error: 'Keep the version to 20 characters.' };

    const category_id = typeof b.category_id === 'string' && b.category_id ? b.category_id : null;

    const quiz = validateQuiz(b.quiz);
    if (!quiz.ok) return quiz;

    let quiz_pass_percent = 80;
    if (b.quiz_pass_percent !== undefined && b.quiz_pass_percent !== null && b.quiz_pass_percent !== '') {
        const p = Number(b.quiz_pass_percent);
        if (!Number.isInteger(p) || p < 1 || p > 100) return { ok: false, error: 'The pass mark must be between 1 and 100%.' };
        quiz_pass_percent = p;
    }

    let retrain_months: number | null = null;
    if (b.retrain_months !== undefined && b.retrain_months !== null && b.retrain_months !== '') {
        const m = Number(b.retrain_months);
        if (!(RETRAIN_OPTIONS as readonly number[]).includes(m)) return { ok: false, error: 'Choose how often the refresher is due.' };
        retrain_months = m;
    }

    return {
        ok: true,
        value: {
            title,
            category_id,
            content_type,
            source,
            url,
            description,
            steps,
            roles: asStringArray(b.roles).filter((r): r is AudienceRole => AUDIENCE_ROLE_SET.has(r)),
            custom_role_ids: asStringArray(b.custom_role_ids),
            estimated_minutes,
            version,
            requires_signoff: b.requires_signoff === true,
            is_active: b.is_active !== false,
            quiz: quiz.value,
            quiz_pass_percent,
            retrain_months,
            is_sensitive: b.is_sensitive === true,
        },
    };
}

export interface PackInput {
    name: string;
    description: string | null;
    roles: AudienceRole[];
    custom_role_ids: string[];
    is_active: boolean;
    item_ids: string[];
    auto_assign: boolean;
    auto_due_days: number | null;
}

/** Checks a create/edit request for a training pack. */
export function validatePackInput(raw: unknown): Result<PackInput> {
    const b = (raw ?? {}) as Record<string, unknown>;
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name) return { ok: false, error: 'Give the pack a name.' };
    if (name.length > PACK_NAME_MAX) return { ok: false, error: `Keep the name to ${PACK_NAME_MAX} characters.` };

    const description = optionalText(b.description, DESCRIPTION_MAX);
    if (description === 'too-long') return { ok: false, error: `Keep the description to ${DESCRIPTION_MAX} characters.` };

    const item_ids = asStringArray(b.item_ids);
    if (item_ids.length === 0) return { ok: false, error: 'Add at least one training item to the pack.' };

    let auto_due_days: number | null = null;
    if (b.auto_due_days !== undefined && b.auto_due_days !== null && b.auto_due_days !== '') {
        const d = Number(b.auto_due_days);
        if (!Number.isInteger(d) || d < 1 || d > 365) return { ok: false, error: 'Days to finish must be between 1 and 365.' };
        auto_due_days = d;
    }

    return {
        ok: true,
        value: {
            name,
            description,
            roles: asStringArray(b.roles).filter((r): r is AudienceRole => AUDIENCE_ROLE_SET.has(r)),
            custom_role_ids: asStringArray(b.custom_role_ids),
            is_active: b.is_active !== false,
            item_ids,
            auto_assign: b.auto_assign === true,
            auto_due_days,
        },
    };
}

export interface AssignInput {
    /** Exactly one of item_ids / pack_id. */
    item_ids: string[];
    pack_id: string | null;
    /** Same shape Announcements use: everyone, by role, or chosen people. */
    audience: Audience;
    due_date: string | null;
}

/** Checks an assign request. `today` (business-local) stops a due date in the past. */
export function validateAssignInput(raw: unknown, today: string): Result<AssignInput> {
    const b = (raw ?? {}) as Record<string, unknown>;

    const item_ids = asStringArray(b.item_ids);
    const pack_id = typeof b.pack_id === 'string' && b.pack_id.trim() ? b.pack_id.trim() : null;
    if (item_ids.length === 0 && !pack_id) return { ok: false, error: 'Choose a training item or a pack to assign.' };
    if (item_ids.length > 0 && pack_id) return { ok: false, error: 'Assign either training items or a pack, not both.' };

    const a = (b.audience ?? {}) as Record<string, unknown>;
    let audience: Audience;
    if (a.type === 'all') {
        audience = { type: 'all' };
    } else if (a.type === 'roles') {
        const roles = asStringArray(a.roles).filter((r): r is AudienceRole => AUDIENCE_ROLE_SET.has(r));
        const custom_role_ids = asStringArray(a.custom_role_ids);
        if (roles.length === 0 && custom_role_ids.length === 0) return { ok: false, error: 'Choose at least one role.' };
        audience = { type: 'roles', roles, custom_role_ids };
    } else if (a.type === 'people') {
        const employee_ids = asStringArray(a.employee_ids);
        if (employee_ids.length === 0) return { ok: false, error: 'Choose at least one person.' };
        audience = { type: 'people', employee_ids };
    } else {
        return { ok: false, error: 'Choose who should do this training.' };
    }

    let due_date: string | null = null;
    if (b.due_date !== undefined && b.due_date !== null && b.due_date !== '') {
        if (!isValidDate(b.due_date)) return { ok: false, error: 'Pick a valid due date.' };
        if (b.due_date < today) return { ok: false, error: 'The due date cannot be in the past.' };
        due_date = b.due_date;
    }

    return { ok: true, value: { item_ids, pack_id, audience, due_date } };
}

// ── Content ────────────────────────────────────────────────────────────────

/** One tick box per non-empty line; a leading "-", "*" or "1." is dropped. */
export function checklistLines(steps: string | null | undefined): string[] {
    return (steps ?? '')
        .split('\n')
        .map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
        .filter(Boolean);
}

/**
 * The URL to put in an iframe, or null when the host will not allow embedding
 * (then the page offers "Open in new tab" instead — PDF §15).
 *
 *   YouTube watch / short / youtu.be links  → youtube-nocookie embed
 *   Google Drive file links                 → /preview
 *   Google Docs / Sheets / Slides           → /preview
 */
export function toEmbedUrl(raw: string | null | undefined): string | null {
    if (!raw) return null;
    let u: URL;
    try {
        u = new URL(raw);
    } catch {
        return null;
    }
    if (u.protocol !== 'https:') return null;
    const host = u.hostname.replace(/^www\.|^m\./, '');

    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
        const id =
            u.pathname === '/watch' ? u.searchParams.get('v')
            : u.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]{6,})/)?.[1] ?? null;
        return id && /^[\w-]{6,}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    }
    if (host === 'youtu.be') {
        const id = u.pathname.slice(1).split('/')[0];
        return /^[\w-]{6,}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    }
    if (host === 'drive.google.com') {
        const id = u.pathname.match(/^\/file\/d\/([\w-]+)/)?.[1] ?? (u.pathname === '/open' ? u.searchParams.get('id') : null);
        return id ? `https://drive.google.com/file/d/${id}/preview` : null;
    }
    if (host === 'docs.google.com') {
        const m = u.pathname.match(/^\/(document|spreadsheets|presentation)\/d\/([\w-]+)/);
        return m ? `https://docs.google.com/${m[1]}/d/${m[2]}/preview` : null;
    }
    return null;
}

/** A best guess at where a pasted link is hosted, to pre-fill Source. */
export function guessSource(raw: string): Source | null {
    try {
        const host = new URL(raw).hostname.replace(/^www\.|^m\./, '');
        if (host === 'youtube.com' || host === 'youtu.be') return 'youtube';
        if (host === 'drive.google.com' || host === 'docs.google.com') return 'google_drive';
        return 'other';
    } catch {
        return null;
    }
}

// ── Who it is for, and where it stands ─────────────────────────────────────

/** The person, as the role rules see them. Same shape as a staff-message Candidate. */
export interface TrainingPerson {
    employee_id: string;
    role: string;              // manager / supervisor / employee / custom
    custom_role_ids: string[];
}

/**
 * Is this item (or pack) meant for this person's role? No roles set = everyone —
 * except a sensitive item, which is never "everyone": with no roles it reaches
 * only the people it is assigned to (PDF §10).
 */
export function isForRole(
    target: { roles: string[]; custom_role_ids: string[]; is_sensitive?: boolean },
    person: TrainingPerson
): boolean {
    if (target.roles.length === 0 && target.custom_role_ids.length === 0) return !target.is_sensitive;
    return target.roles.includes(person.role) || person.custom_role_ids.some(id => target.custom_role_ids.includes(id));
}

/** YYYY-MM-DD plus `months`, clamped to the month's last day (31 Jan + 1 → 28/29 Feb). */
export function addMonths(date: string, months: number): string {
    const [y, m, d] = date.split('-').map(Number);
    const total = (m - 1) + months;
    const year = y + Math.floor(total / 12);
    const month = ((total % 12) + 12) % 12;
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return `${year}-${String(month + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

export function addDays(date: string, days: number): string {
    const t = new Date(`${date}T00:00:00Z`);
    t.setUTCDate(t.getUTCDate() + days);
    return t.toISOString().slice(0, 10);
}

/** The business-local date of a timestamp. Falls back to the UTC date without a zone. */
export function localDate(iso: string, timeZone?: string | null): string {
    if (!timeZone) return iso.slice(0, 10);
    try {
        return new Date(iso).toLocaleDateString('en-CA', { timeZone });
    } catch {
        return iso.slice(0, 10);
    }
}

/** When a completion runs out and the refresher is due, or null if the item has no refresher. */
export function refresherDate(
    a: Pick<TrainingAssignment, 'status' | 'completed_at'>,
    item: Pick<TrainingItem, 'retrain_months'> | undefined,
    timeZone?: string | null
): string | null {
    if (a.status !== 'completed' || !a.completed_at || !item?.retrain_months) return null;
    return addMonths(localDate(a.completed_at, timeZone), item.retrain_months);
}

/**
 * Where an assignment stands (PDF §15). `today` is business-local YYYY-MM-DD.
 *   not done:  overdue once past its due date, otherwise not started
 *   done:      completed — unless the item has a refresher and the completion
 *              runs out within REFRESHER_WINDOW_DAYS (refresher due) or already
 *              has (overdue)
 */
export function assignmentStatus(
    a: Pick<TrainingAssignment, 'status' | 'due_date'> & Partial<Pick<TrainingAssignment, 'completed_at'>>,
    today: string,
    item?: Pick<TrainingItem, 'retrain_months'>,
    timeZone?: string | null
): AssignmentStatus {
    if (a.status === 'completed') {
        const renew = refresherDate({ status: a.status, completed_at: a.completed_at ?? null }, item, timeZone);
        if (!renew) return 'completed';
        if (renew < today) return 'overdue';
        if (addDays(renew, -REFRESHER_WINDOW_DAYS) <= today) return 'refresher_due';
        return 'completed';
    }
    if (a.due_date && a.due_date < today) return 'overdue';
    return 'not_started';
}

/** The date it is due by: the refresher date for a completed refresher item, otherwise its due date. */
export function effectiveDueDate(
    a: Pick<TrainingAssignment, 'status' | 'due_date' | 'completed_at'>,
    item?: Pick<TrainingItem, 'retrain_months'>,
    timeZone?: string | null
): string | null {
    return refresherDate(a, item, timeZone) ?? (a.status === 'completed' ? null : a.due_date);
}

// ── Quiz ───────────────────────────────────────────────────────────────────

export const publicQuiz = (quiz: QuizQuestion[] | null | undefined): PublicQuizQuestion[] =>
    (quiz ?? []).map(({ question, options }) => ({ question, options }));

/** Marks a set of answers. `wrong` lists the questions (0-based) answered wrongly or not at all. */
export function gradeQuiz(
    quiz: QuizQuestion[],
    answers: unknown,
    passPercent: number
): { score: number; passed: boolean; wrong: number[] } {
    const given = Array.isArray(answers) ? answers : [];
    const wrong: number[] = [];
    quiz.forEach((q, i) => {
        const a = given[i];
        if (typeof a !== 'number' || a !== q.answer) wrong.push(i);
    });
    const score = quiz.length === 0 ? 100 : Math.round(((quiz.length - wrong.length) / quiz.length) * 100);
    return { score, passed: score >= passPercent, wrong };
}

/** Completed but still waiting for a manager to sign it off. */
export function awaitingSignoff(
    a: Pick<TrainingAssignment, 'status' | 'signed_off_at'>,
    item: Pick<TrainingItem, 'requires_signoff'> | undefined
): boolean {
    return !!item?.requires_signoff && a.status === 'completed' && !a.signed_off_at;
}

export function isValidDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const d = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
