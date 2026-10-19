"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { apiGet } from "@/lib/api-client";
import { useAuth } from "@/hooks/use-auth";
import { getDateInTimezone, formatInTimezone } from "@/lib/timezone-utils";
import { ManualOrderDialog } from "@/components/order-guide/manual-order-dialog";
import { Plus, ShoppingCart, PenLine, Pencil } from "lucide-react";

const PAGE_SIZE = 50;

interface OwnOrder {
    id: string;
    categoryId: string;
    categoryName: string;
    date: string;
    shiftId: string | null;
    confirmedAt: string;
    orderReference: string | null;
    manual: boolean;
    orderedItems: { name: string; quantity: number; unit: string | null }[];
}

/**
 * The orders a staff member confirmed themselves, and where they start a
 * manual order (a category that is not a task on their shift).
 *
 * Only their own: /api/daily-orders/history filters to confirmed_by = them.
 * The business-wide report archive stays in Order Management.
 *
 * Today's orders can be corrected: Edit reopens the order, whose "Edit Order"
 * re-confirms it in place. Earlier days are read-only, the same as the
 * ordering screen itself treats them.
 */
export default function EmployeeOrderHistoryPage() {
    const { user } = useAuth();
    const timezone = user?.business?.timezone || "Australia/Sydney";
    const today = getDateInTimezone(new Date().toISOString(), timezone);

    const [limit, setLimit] = useState(PAGE_SIZE);
    const [manualOpen, setManualOpen] = useState(false);

    const { data, isLoading } = useQuery({
        queryKey: ["daily-orders-history", limit],
        queryFn: () => apiGet<{ orders: OwnOrder[]; has_more: boolean }>(`/daily-orders/history?limit=${limit}`),
    });
    const orders = data?.orders ?? [];

    const editHref = (o: OwnOrder) => {
        const params = new URLSearchParams({ date: o.date });
        if (o.shiftId) params.set("shift_id", o.shiftId);
        if (o.manual) params.set("manual", "1");
        return `/employee/orders/${o.categoryId}?${params.toString()}`;
    };

    return (
        <DashboardLayout
            role="employee"
            pageTitle="My Orders"
            pageDescription="Orders you have placed, and manual orders"
            actions={
                <Button onClick={() => setManualOpen(true)}>
                    <Plus size={16} /> Manual order
                </Button>
            }
        >
            <div className="mb-3 sm:mb-4 flex items-center justify-between gap-3">
                <h2 className="text-base sm:text-lg font-semibold">Order History</h2>
                <Link href="/employee/orders" className="text-xs font-semibold text-[hsl(var(--brand))] hover:underline">
                    Today&apos;s shift orders
                </Link>
            </div>

            {isLoading ? (
                <div className="space-y-2.5 sm:space-y-3">
                    {[1, 2, 3].map((i) => <div key={i} className="skeleton h-20 rounded-xl" />)}
                </div>
            ) : orders.length === 0 ? (
                <Card>
                    <CardContent className="p-6 sm:p-8 text-center">
                        <ShoppingCart size={36} className="mx-auto mb-2 sm:mb-3 text-[hsl(var(--muted-foreground))]" />
                        <p className="text-xs sm:text-sm text-[hsl(var(--muted-foreground))]">
                            No orders yet. Orders you confirm from your shift, or place manually, appear here.
                        </p>
                    </CardContent>
                </Card>
            ) : (
                <div className="space-y-2.5 sm:space-y-3">
                    {orders.map((o) => {
                        const isToday = o.date === today;
                        const summary = o.orderedItems
                            .slice(0, 3)
                            .map((i) => `${i.name} × ${i.quantity}${i.unit ? ` ${i.unit}` : ""}`)
                            .join(", ");
                        const more = o.orderedItems.length > 3 ? ` +${o.orderedItems.length - 3} more` : "";
                        return (
                            <Card key={o.id} className="animate-slide-up">
                                <CardContent className="p-3 sm:p-4">
                                    <div className="flex items-center justify-between gap-3">
                                        <div className="flex min-w-0 items-center gap-3">
                                            <div className="flex h-8 w-8 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-full bg-[hsl(var(--info-light))]">
                                                <ShoppingCart size={16} className="text-[hsl(var(--info))]" />
                                            </div>
                                            <div className="min-w-0">
                                                <p className="truncate font-medium text-sm sm:text-base">{o.categoryName}</p>
                                                <p className="flex flex-wrap items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]">
                                                    <span>{formatInTimezone(o.confirmedAt, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }, timezone)}</span>
                                                    {o.manual && (
                                                        <span className="inline-flex items-center gap-0.5 font-bold text-violet-700">
                                                            <PenLine size={11} aria-hidden="true" /> Manual
                                                        </span>
                                                    )}
                                                    {o.orderReference && <span>PO {o.orderReference}</span>}
                                                </p>
                                                {summary && (
                                                    <p className="mt-0.5 truncate text-xs text-slate-600">{summary}{more}</p>
                                                )}
                                            </div>
                                        </div>
                                        {isToday && (
                                            <Button asChild size="sm" variant="outline" className="h-8 shrink-0 gap-1 px-2.5 text-xs">
                                                <Link href={editHref(o)} aria-label={`Edit ${o.categoryName} order`}>
                                                    <Pencil size={13} /> Edit
                                                </Link>
                                            </Button>
                                        )}
                                    </div>
                                </CardContent>
                            </Card>
                        );
                    })}
                    {data?.has_more && (
                        <div className="flex justify-center pt-1">
                            <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + PAGE_SIZE)}>
                                Show more
                            </Button>
                        </div>
                    )}
                </div>
            )}

            {manualOpen && <ManualOrderDialog onClose={() => setManualOpen(false)} />}
        </DashboardLayout>
    );
}
