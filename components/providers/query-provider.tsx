"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { BusinessTimezoneProvider } from "@/lib/timezone-context";
import { LateReasonPromptHost } from "@/components/shifts/late-reason-prompt";

export function QueryProvider({ children }: { children: React.ReactNode }) {
    const [queryClient] = useState(
        () =>
            new QueryClient({
                defaultOptions: {
                    queries: {
                        staleTime: 2 * 60 * 1000,       // 2 min — serve cache for 2 min before background refetch
                        gcTime: 10 * 60 * 1000,          // 10 min — keep unused data in memory longer
                        refetchOnWindowFocus: false,      // Don't refetch on tab focus
                        refetchOnReconnect: true,         // But do refetch on reconnect
                        retry: 1,
                    },
                    mutations: {
                        retry: 0,
                    },
                },
            })
    );

    return (
        <QueryClientProvider client={queryClient}>
            <BusinessTimezoneProvider>
                {children}
                {/* "Add a reason" for a check ticked more than an hour late (migration 069). */}
                <LateReasonPromptHost />
            </BusinessTimezoneProvider>
        </QueryClientProvider>
    );
}
