"use client";

import * as React from "react";
import { Calendar, User, Hash, PackageCheck, Camera, Search, ChevronDown, ChevronUp } from "lucide-react";
import {
    Dialog, DialogContent, DialogBody, DialogHeader, DialogTitle, DialogDescription,
    sheetHeaderClass,
} from "@/components/ui/dialog";
import { CompliancePhotoThumb } from "@/components/compliance/compliance-photo";
import { cn } from "@/lib/utils";

/* ============================================
   OrderReportDetailDialog — a placed order, as a record

   The counterpart of the compliance log viewer, for the daily order. An
   ordering task on a shift used to offer only "Go to Orders", which lands on
   today's ordering screen — the wrong place to answer "what did they actually
   send on Tuesday?". This shows the confirmed report for THAT task: who placed
   it and when, the reference, the proof photo, and every product with the
   quantity ordered — ordered lines first, so the sent order reads as a list
   and the skipped products sit below it.

   A grocery guide runs to forty products, so the list is built for length:
   two columns from tablet width up, a search box once it is long, and the
   products that were NOT ordered folded away by default — they are the
   larger set and the less interesting one.

   Takes the row shape GET /api/order-reports returns.
   ============================================ */

export interface OrderReportItem {
    id?: string;
    name: string;
    quantity: number;
    /** each, box, carton, crate, kg, tray… — from the guide item. */
    unit?: string | null;
    completed: boolean;
}

export interface OrderReportRow {
    id: string;
    date: string;
    shiftId?: string | null;
    categoryId?: string | null;
    categoryName: string;
    totalQuantity: number;
    orderReference: string | null;
    progress: number;
    /** Placed with "Manual order" — a category that was not a task on the shift. */
    manual?: boolean;
    items: OrderReportItem[];
    confirmedAt: string;
    confirmedByUserName: string;
    confirmedByUserRole?: string;
    proofImageUrl?: string | null;
}

/** Collapse whitespace and case so "Order  Fruit & Veg " matches "fruit & veg". */
const normName = (v: string | null | undefined): string =>
    String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** The `[category_id:<uuid>]` tag order templates write into instructions. */
const CATEGORY_TAG = /\[category_id:([0-9a-f-]{36})\]/i;

export interface OrderTaskLike {
    item_type?: string | null;
    order_category_id?: string | null;
    task_text?: string | null;
    instructions?: string | null;
}

/**
 * Is this shift task an ordering task? Same rules as the order screen's
 * "Go to Orders" link (lib/orders/shift-link.ts isOrderTask): the category
 * link, the template tag, or a task named "Order <category>". A plain task an
 * admin typed as "Order fruit and veg" is an ordering task too: the order
 * screen opens it and the order confirmation ticks it by that name.
 */
export function isOrderTaskItem(item: OrderTaskLike): boolean {
    if (item.item_type === "order") return true;
    if (item.item_type === "sales_entry" || item.item_type === "compliance_log") return false;
    if (item.order_category_id) return true;
    if (CATEGORY_TAG.test(String(item.instructions ?? ""))) return true;
    const text = normName(item.task_text);
    return text.startsWith("order ") || text.endsWith(" order");
}

/**
 * The order an ordering task on a shift produced, from that shift's reports
 * (GET /api/order-reports?shift_id=…).
 *
 * Matched by the category link, then the template tag, then the task's name
 * ("Order fruit and veg" / "Fruit and veg order" ↔ category "fruit and veg").
 *
 * A manual order is never the task's order: it was placed as "not a task on
 * this shift" and does not tick the task. It is listed on its own, under
 * "Manually ordered". Newest first, so a re-placed order wins.
 */
export function findOrderReportForTask(
    reports: OrderReportRow[],
    item: OrderTaskLike,
): OrderReportRow | null {
    if (!isOrderTaskItem(item)) return null;
    const tagged = CATEGORY_TAG.exec(String(item.instructions ?? ""))?.[1] ?? null;
    const categoryId = item.order_category_id || tagged;
    const text = normName(item.task_text);
    const name = text.startsWith("order ") ? text.slice(6).trim()
        : text.endsWith(" order") ? text.slice(0, -6).trim()
        : text;

    const matches = reports.filter(r => {
        if (r.manual) return false;
        if (categoryId) return r.categoryId === categoryId;
        return !!name && normName(r.categoryName) === name;
    });
    if (matches.length === 0) return null;
    return [...matches].sort((a, b) => Date.parse(b.confirmedAt) - Date.parse(a.confirmedAt))[0];
}

const WHEN = { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" } as const;

/** Past this many products the list gets a search box. */
const SEARCH_FROM = 12;
/** Past this many skipped products they start folded. */
const FOLD_SKIPPED_FROM = 6;

export function OrderReportDetailDialog({
    report,
    onClose,
    kindLabel,
}: {
    report: OrderReportRow | null;
    onClose: () => void;
    /** What kind of order this is, shown beside the title: "Task order", "Manual order"… */
    kindLabel?: string | null;
}) {
    const [query, setQuery] = React.useState("");
    const [showSkipped, setShowSkipped] = React.useState(false);

    if (!report) return null;

    const ordered = report.items.filter(i => i.completed && i.quantity > 0);
    const skipped = report.items.filter(i => !(i.completed && i.quantity > 0));

    // Units only add up when every ordered line shares one unit; "10 boxes +
    // 3 kg" is not "13". Summarise per unit instead: "10 box · 3 kg".
    const byUnit = new Map<string, number>();
    for (const i of ordered) byUnit.set(i.unit?.trim() || "", (byUnit.get(i.unit?.trim() || "") ?? 0) + Number(i.quantity || 0));
    const unitsSummary = [...byUnit.entries()]
        .map(([u, q]) => (u ? `${q} ${u}` : String(q)))
        .join(" · ");

    const when = new Date(report.confirmedAt).toLocaleString("en-AU", WHEN);
    const term = query.trim().toLowerCase();
    const matches = (i: OrderReportItem) => !term || i.name.toLowerCase().includes(term);
    const orderedShown = ordered.filter(matches);
    const skippedShown = skipped.filter(matches);
    const searchable = report.items.length > SEARCH_FROM;
    // A search opens the folded set: someone typing "milk" wants to know
    // it was skipped as much as that it was sent.
    const skippedOpen = showSkipped || (!!term && skippedShown.length > 0) || skipped.length <= FOLD_SKIPPED_FROM;

    return (
        <Dialog open onOpenChange={o => !o && onClose()}>
            <DialogContent variant="sheet" className="sm:max-w-170 sm:max-h-[92vh]">
                <DialogHeader className={cn(sheetHeaderClass, "border-b border-[hsl(var(--border))]/40")}>
                    <DialogTitle className="flex flex-wrap items-center gap-2 leading-tight">
                        <span>Order · {report.categoryName}</span>
                        {(kindLabel ?? (report.manual ? "Manual order" : null)) && (
                            <span className="rounded bg-[hsl(var(--brand-light))] px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-[hsl(var(--brand))]">
                                {kindLabel ?? "Manual order"}
                            </span>
                        )}
                    </DialogTitle>
                    <DialogDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="inline-flex items-center gap-1">
                            <Calendar size={12} aria-hidden="true" className="text-slate-400" />
                            {when}
                        </span>
                        <span className="inline-flex items-center gap-1">
                            <User size={12} aria-hidden="true" className="text-slate-400" />
                            {report.confirmedByUserName || "Unknown"}
                        </span>
                        {report.orderReference && (
                            <span className="inline-flex items-center gap-1 font-mono text-xs">
                                <Hash size={12} aria-hidden="true" className="text-slate-400" />
                                {report.orderReference}
                            </span>
                        )}
                    </DialogDescription>
                </DialogHeader>

                <DialogBody className="space-y-4 py-4">
                    {/* The figures that summarise the order, before the list. */}
                    <div className="grid grid-cols-3 gap-2">
                        <Stat label="Products ordered" value={String(ordered.length)} sub={`of ${report.items.length}`} />
                        <Stat label="Quantity" value={unitsSummary || "0"} />
                        <Stat label="Stock counted" value={`${report.progress ?? 0}%`} sub="of the guide" />
                    </div>

                    {report.proofImageUrl && (() => {
                        // Several proof photos are stored as one comma-separated value.
                        const proofs = report.proofImageUrl.split(",").map((u) => u.trim()).filter(Boolean)
                            .map((src, i, all) => ({ src, label: `Order proof · ${report.categoryName}${all.length > 1 ? ` · ${i + 1}` : ""}` }));
                        return (
                            <section className="flex flex-wrap items-center gap-3">
                                {proofs.map((p) => (
                                    <CompliancePhotoThumb key={p.src} src={p.src} label={p.label} gallery={proofs} />
                                ))}
                                <p className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-slate-400">
                                    <Camera size={12} aria-hidden="true" /> {proofs.length > 1 ? `${proofs.length} proof photos` : "Proof photo"}
                                </p>
                            </section>
                        );
                    })()}

                    {searchable && (
                        <div className="relative">
                            <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                            <input
                                id="order-report-search"
                                type="search"
                                value={query}
                                onChange={e => setQuery(e.target.value)}
                                placeholder={`Find a product among ${report.items.length}…`}
                                aria-label="Find a product in this order"
                                className="h-11 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-base text-slate-800 placeholder:text-slate-400 focus:border-[hsl(var(--brand))] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--brand))]/20 sm:h-9 sm:text-sm"
                            />
                        </div>
                    )}

                    <section className="space-y-2">
                        <p className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-slate-400">
                            <PackageCheck size={12} aria-hidden="true" /> What was sent
                            <span className="font-bold normal-case tracking-normal text-slate-400">· {ordered.length}</span>
                        </p>
                        {ordered.length === 0 ? (
                            <p className="rounded-xl border border-slate-200 px-4 py-3 text-xs text-slate-400">
                                Nothing was ordered — the report was confirmed with no products selected.
                            </p>
                        ) : orderedShown.length === 0 ? (
                            <p className="rounded-xl border border-slate-200 px-4 py-3 text-xs text-slate-400">
                                No ordered product matches &ldquo;{query}&rdquo;.
                            </p>
                        ) : (
                            // Two columns from tablet up: forty rows in one column is
                            // a long scroll for a list that is only "name · quantity".
                            <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                                {orderedShown.map((item, i) => (
                                    <li
                                        key={item.id ?? i}
                                        className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3 py-1.5"
                                    >
                                        <span className="min-w-0 flex-1 break-words text-sm font-semibold leading-snug text-slate-800">{item.name}</span>
                                        <span className="shrink-0 rounded-md bg-[hsl(var(--brand-light))] px-2 py-0.5 text-sm font-black tabular-nums text-[hsl(var(--brand))]">
                                            {item.quantity}
                                            {/* The unit is the difference between 10 tomatoes and 10
                                                boxes of them; never a bare figure when it is known. */}
                                            {item.unit && <span className="ml-1 text-xs font-bold">{item.unit}</span>}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>

                    {skipped.length > 0 && (
                        <section className="space-y-2">
                            {/* Folded by default once it is long: the skipped set is
                                usually the bigger one and the less interesting one.
                                The count stays visible so nothing is hidden silently. */}
                            <button
                                type="button"
                                onClick={() => setShowSkipped(v => !v)}
                                aria-expanded={skippedOpen}
                                className="flex h-9 w-full items-center justify-between rounded-lg px-1 text-left text-[10px] font-black uppercase tracking-widest text-slate-400 transition-colors hover:text-slate-600"
                            >
                                <span>Not ordered · {term ? `${skippedShown.length} of ${skipped.length}` : skipped.length}</span>
                                {skipped.length > FOLD_SKIPPED_FROM && (
                                    <span className="inline-flex items-center gap-1 text-[10px] font-bold normal-case tracking-normal text-[hsl(var(--brand))]">
                                        {skippedOpen ? <>Hide <ChevronUp size={12} aria-hidden="true" /></> : <>Show all <ChevronDown size={12} aria-hidden="true" /></>}
                                    </span>
                                )}
                            </button>
                            {skippedOpen && (
                                skippedShown.length === 0 ? (
                                    <p className="px-1 text-xs text-slate-400">No skipped product matches &ldquo;{query}&rdquo;.</p>
                                ) : (
                                    <ul className="flex flex-wrap gap-1.5">
                                        {skippedShown.map((item, i) => (
                                            <li key={item.id ?? i} className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-500">
                                                {item.name}
                                            </li>
                                        ))}
                                    </ul>
                                )
                            )}
                        </section>
                    )}
                </DialogBody>
            </DialogContent>
        </Dialog>
    );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
    return (
        <div className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2">
            <p className="text-[10px] font-black uppercase leading-tight tracking-widest text-slate-500">{label}</p>
            <p className="mt-0.5 break-words text-base font-black tabular-nums leading-tight text-slate-800 sm:text-lg">
                {value}
                {sub && <span className="ml-1 text-xs font-medium text-slate-400">{sub}</span>}
            </p>
        </div>
    );
}
