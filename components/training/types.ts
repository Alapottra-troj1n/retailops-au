import type {
    AssignmentStatus,
    ContentType,
    PublicQuizQuestion,
    Source,
    TrainingAssignment,
    TrainingCategory,
    TrainingItem,
    TrainingPack,
} from "@/lib/training-rules";

/** GET /api/training — everything the management screens need. */
export interface TrainingHubData {
    today: string;
    timezone: string;
    can_manage: boolean;
    can_delete: boolean;
    can_assign: boolean;
    can_unassign: boolean;
    my_employee_id: string | null;
    categories: TrainingCategory[];
    items: TrainingItem[];
    packs: TrainingPack[];
    staff: TrainingStaff[];
    custom_roles: { role_id: string; name: string }[];
    assignments: TrainingAssignment[];
}

export interface TrainingStaff {
    employee_id: string;
    name: string;
    role: string;
    role_label: string;
    custom_role_ids: string[];
}

/** One card on My Training. */
export interface MyTrainingCard {
    item_id: string;
    title: string;
    description: string | null;
    category: string | null;
    content_type: ContentType;
    estimated_minutes: number | null;
    has_quiz?: boolean;
    retrain_months?: number | null;
    // Present when assigned.
    assignment_id?: string;
    assigned_date?: string;
    due_date?: string | null;
    completed_at?: string | null;
    status?: AssignmentStatus;
    awaiting_signoff?: boolean;
    signed_off_at?: string | null;
}

/** GET /api/training/me */
export interface MyTrainingData {
    today: string;
    overdue: MyTrainingCard[];
    required: MyTrainingCard[];
    completed: MyTrainingCard[];
    for_your_role: MyTrainingCard[];
}

/** GET /api/training/me/[itemId] */
export interface TrainingDetail {
    item_id: string;
    title: string;
    description: string | null;
    category: string | null;
    content_type: ContentType;
    source: Source;
    url: string | null;
    embed_url: string | null;
    steps: string | null;
    checklist: string[];
    estimated_minutes: number | null;
    version: string | null;
    updated_at: string;
    is_sensitive?: boolean;
    retrain_months?: number | null;
    quiz?: PublicQuizQuestion[];
    quiz_pass_percent?: number | null;
    assignment: {
        assignment_id: string;
        assigned_date: string;
        due_date: string | null;
        completed_at: string | null;
        status: AssignmentStatus;
        awaiting_signoff: boolean;
        signed_off_at: string | null;
        quiz_score?: number | null;
        refresher_date?: string | null;
    } | null;
}

/** POST /api/training/me/[itemId] */
export type CompleteResult =
    | { passed: true; awaiting_signoff: boolean; quiz_score: number | null }
    | { passed: false; score: number; pass_percent: number; wrong: number[] };

export const TRAINING_HUB_KEY = ["training-hub"] as const;
export const MY_TRAINING_KEY = ["training-me"] as const;

/** "Tue 4 Nov" from a YYYY-MM-DD date, without a timezone shift. */
export function formatDay(date: string | null | undefined): string {
    if (!date) return "";
    const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
    return d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

/** "4 Nov 2026" from an ISO timestamp, on the business clock. */
export function formatStamp(iso: string | null | undefined, timeZone?: string): string {
    if (!iso) return "";
    return new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone });
}
