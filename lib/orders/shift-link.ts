/**
 * The "Go to Orders" link on a shift's checklist task.
 *
 * This lived twice — app/employee/shifts/page.tsx and app/manager/shifts/page.tsx
 * held ~45 identical lines each, inside a JSX onClick nested twelve levels deep.
 * The two had already drifted: the manager copy branched on
 * `user?.role === "owner"`, which cannot be true on a page only managers open.
 *
 * Pulled out here so there is one rule, and so the rule is testable without
 * rendering a shift dialog to reach it.
 */

export type OrdersRole = "owner" | "manager" | "employee" | "supervisor" | "custom" | string | undefined;

/** A checklist row, limited to the fields this decision reads. */
export interface OrderableTask {
    task_text?: string | null;
    instructions?: string | null;
    /** Migration 002. The durable task -> category link; null on older rows. */
    order_category_id?: string | null;
}

/** A row from the daily-orders payload, used to resolve a category by name. */
export interface DailyOrderTaskLike {
    category_id?: string | null;
    category?: { category_name?: string | null } | null;
}

/** Collapse whitespace and case so "Order  Fruit & Veg " matches "fruit & veg". */
const norm = (value: string | null | undefined): string =>
    String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** The `[category_id:<uuid>]` tag the order templates write into instructions. */
const CATEGORY_TAG = /\[category_id:([0-9a-f-]{36})\]/i;

/**
 * Is this checklist row an ordering task?
 *
 * The old test was `task_text.toLowerCase().includes('order')`, which is true of
 * "Reorder the chairs", "Check the order of service" and "Reorder stock room
 * shelves" — each of which grew a "Go to Orders" link that resolved to no
 * category and dumped the user on the orders dashboard.
 *
 * The rules here match what lib/checklist-engine.ts already uses server-side for
 * the clock-out gate, so a task the gate treats as ordering is exactly the set
 * that gets a link:
 *   - an `order_category_id` proves it, no text needed;
 *   - so does the `[category_id:…]` tag the templates stamp into instructions;
 *   - otherwise the naming convention the engine writes, "Order <category>",
 *     anchored at the start rather than matched anywhere in the string.
 */
export function isOrderTask(task: OrderableTask | null | undefined): boolean {
    if (!task) return false;
    if (task.order_category_id) return true;
    if (CATEGORY_TAG.test(String(task.instructions ?? ""))) return true;

    const text = norm(task.task_text);
    return text.startsWith("order ") || text.includes("order guide");
}

/**
 * Which order category this task is for, or null if it cannot be resolved.
 *
 * Tried in order of how much each source can be trusted: the foreign key, then
 * the tag, then the name convention matched against the categories actually on
 * the daily-orders payload.
 */
export function orderCategoryIdFor(
    task: OrderableTask | null | undefined,
    dailyOrderTasks: DailyOrderTaskLike[] | null | undefined
): string | null {
    if (!task) return null;
    if (task.order_category_id) return task.order_category_id;

    const tagged = CATEGORY_TAG.exec(String(task.instructions ?? ""));
    if (tagged) return tagged[1];

    const text = norm(task.task_text);
    if (!text) return null;

    // "Order Fruit & Veg" -> "fruit & veg". A task that is not named that way
    // falls through and is matched whole, which costs nothing and occasionally
    // hits a category simply named after itself.
    const categoryName = text.startsWith("order ") ? text.slice(6).trim() : text;
    if (!categoryName) return null;

    const match = (dailyOrderTasks ?? []).find(
        (t) => norm(t.category?.category_name) === categoryName
    );

    return match?.category_id ?? null;
}

/** Where the Orders module lives for this role. */
export function ordersBasePath(role: OrdersRole): string {
    if (role === "owner") return "/owner/orders";
    if (role === "manager" || role === "supervisor") return "/manager/orders";
    return "/employee/orders";
}

/**
 * The href "Go to Orders" should navigate to.
 *
 * Always carries the shift, and the date when the shift has one. The shift is
 * not decoration: the ordering screen passes it to the confirmation, which binds
 * the OrderReport to that shift, which is what clears the employee's checklist
 * task at clock-out. A link that drops it produces an order nobody's checklist
 * can be closed by.
 */
export function orderLinkForTask({
    role,
    task,
    shiftId,
    shiftDate,
    dailyOrderTasks,
}: {
    role: OrdersRole;
    task: OrderableTask | null | undefined;
    shiftId?: string | null;
    /** May arrive as a bare date or a timestamp; only the date part is used. */
    shiftDate?: string | null;
    dailyOrderTasks?: DailyOrderTaskLike[] | null;
}): string {
    const base = ordersBasePath(role);
    const categoryId = orderCategoryIdFor(task, dailyOrderTasks);
    const path = categoryId ? `${base}/${categoryId}` : base;

    const params = new URLSearchParams();
    const date = shiftDate ? String(shiftDate).split("T")[0] : "";
    if (date) params.set("date", date);
    if (shiftId) params.set("shift_id", shiftId);

    const query = params.toString();
    return query ? `${path}?${query}` : path;
}
