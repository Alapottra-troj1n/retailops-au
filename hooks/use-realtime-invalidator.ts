"use client";

import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { createClient } from '@/lib/supabase/client';

interface RealtimeInvalidatorOptions {
    table: string;
    queryKeys: string[][];
    filter?: string;
    event?: 'INSERT' | 'UPDATE' | 'DELETE' | '*';
}

/**
 * Custom hook to invalidate React Query caches when Supabase table changes
 */
export function useRealtimeInvalidator(options: RealtimeInvalidatorOptions | RealtimeInvalidatorOptions[]) {
    const queryClient = useQueryClient();
    const configs = Array.isArray(options) ? options : [options];

    // Serialize table and keys to prevent constant unsubscribe/subscribe cycles on every component render
    const configKey = JSON.stringify(configs.map(c => ({ table: c.table, keys: c.queryKeys, filter: c.filter, event: c.event })));

    useEffect(() => {
        const supabase = createClient();
        const channelId = `realtime-invalidator-${Math.random().toString(36).substr(2, 9)}`;
        const channel = supabase.channel(channelId);

        configs.forEach((config) => {
            channel.on(
                'postgres_changes',
                {
                    event: config.event || '*',
                    schema: 'public',
                    table: config.table,
                    filter: config.filter
                },
                (payload) => {
                    console.log(`[useRealtimeInvalidator] Received database change on ${config.table}:`, payload);
                    config.queryKeys.forEach(key => {
                        queryClient.invalidateQueries({ queryKey: key });
                    });
                }
            );
        });

        channel.subscribe();

        return () => {
            supabase.removeChannel(channel);
        };
    }, [configKey, queryClient]);
}
