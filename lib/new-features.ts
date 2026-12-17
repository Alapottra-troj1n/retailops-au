/* ============================================
   "NEW" badges: one list of release dates, one 30-day rule (2026-12-17).

   The owner asked for NEW badges on new features, shown for 30 days after
   release and then gone, so they stay meaningful. Before this the Sales
   entry badge was hard-coded and showed indefinitely.

   Add a feature here with the date it reached the owners (the deploy date),
   and use <NewFeatureBadge feature="…" /> or isNewFeature("…"). A feature
   with no date yet (not released) shows no badge.
   ============================================ */

export const NEW_FEATURE_DAYS = 30;

export const FEATURE_RELEASES = {
    /** Sales Entry shift task (Sales_Entry_Task_Implementation.md). */
    sales_entry: '2026-10-31',
    /** Timed tasks: due times on a template task (Task_Scheduling_Plan.md phase 2). Change to the deploy date if it ships later. */
    timed_tasks: '2026-12-17',
    /** Monthly deadline window on a Monthly template (Task_Scheduling_Plan.md phase 4). Change to the deploy date if it ships later. */
    monthly_window: '2026-12-17',
} as const satisfies Record<string, string | null>;

export type NewFeature = keyof typeof FEATURE_RELEASES;

/** True from the release date until 30 days after it. */
export function isNewFeature(feature: NewFeature, now: Date = new Date()): boolean {
    const released: string | null = FEATURE_RELEASES[feature];
    if (!released) return false;
    const start = Date.parse(`${released}T00:00:00Z`);
    const days = (now.getTime() - start) / 86_400_000;
    return days >= 0 && days < NEW_FEATURE_DAYS;
}
