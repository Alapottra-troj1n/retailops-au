"use client";

import Link from "next/link";
import { CalendarDays, Clock, ChevronRight, GraduationCap } from "lucide-react";
import { DashboardLayout } from "@/components/layout";
import { useAuth } from "@/hooks/use-auth";

const cards = [
    {
        href: "/supervisor/roster",
        title: "Roster",
        description: "View the shift roster for all employees (read-only).",
        icon: CalendarDays,
    },
    {
        href: "/supervisor/attendance",
        title: "Attendance",
        description: "Manually mark and correct employee clock in / clock out records.",
        icon: Clock,
    },
    {
        href: "/supervisor/training",
        title: "Training",
        description: "See who has finished their training, assign more and sign it off.",
        icon: GraduationCap,
    },
];

export default function SupervisorDashboardPage() {
    const { user } = useAuth();
    const name = user?.first_name ? `, ${user.first_name}` : "";

    return (
        <DashboardLayout
            role="supervisor"
            pageTitle="Supervisor Dashboard"
            pageDescription={`Welcome back${name}. Review rosters, manage attendance and track training.`}
        >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-3xl">
                {cards.map((card) => {
                    const Icon = card.icon;
                    return (
                        <Link
                            key={card.href}
                            href={card.href}
                            className="group flex items-start gap-4 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 shadow-sm transition-all hover:shadow-md hover:border-[hsl(var(--brand))]/30"
                        >
                            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[hsl(var(--brand-light))] text-[hsl(var(--brand))]">
                                <Icon size={22} />
                            </div>
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center justify-between">
                                    <h3 className="text-base font-bold text-[hsl(var(--foreground))]">{card.title}</h3>
                                    <ChevronRight size={18} className="text-[hsl(var(--muted-foreground))] transition-transform group-hover:translate-x-0.5" />
                                </div>
                                <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">{card.description}</p>
                            </div>
                        </Link>
                    );
                })}
            </div>
        </DashboardLayout>
    );
}
