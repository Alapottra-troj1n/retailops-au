/**
 * Keeps the per-day `SalesData` row in step with the `ShiftSale` rows under it.
 *
 * `SalesData` stays the daily rollup so that /api/analytics/labour-vs-revenue
 * and /api/dashboard/summary keep reading exactly what they read today. This
 * module is the only thing that writes it from shift data.
 *
 * Deliberately NOT a Postgres trigger. This repo has no triggers in 24
 * migrations, migrations are applied by hand, and `SalesData` carries `cogs`
 * and `top_skus` that no shift can supply and that a trigger would have to be
 * careful not to destroy. Derived money belongs where a vitest test can reach
 * it and where a developer reading `app/api/` will find it.
 *
 * Kept out of `lib/sales-engine.ts` on purpose: that module is pure — no DB, no
 * clock — which is what lets the review form re-run it on every keystroke. This
 * one touches the database, so it lives here.
 */

import { SupabaseClient } from '@supabase/supabase-js';
import { computeGrossProfit, roundMoney, toAmount } from './sales-engine';
import { approvedSalesQuery } from './sales-approval';

export interface DailySyncResult {
    trading_date: string;
    total_sales: number;
    shift_count: number;
    /** What happened to the SalesData row. */
    action: 'upserted' | 'deleted' | 'skipped_manual' | 'noop';
}

/**
 * Recomputes the `SalesData` row for one trading date from its shifts.
 *
 * Three cases, and the last two are the ones that bite:
 *
 *  - Shifts exist → upsert `total_sales`, marking the day `shift_rollup`.
 *    `cogs` and `top_skus` are read back and preserved: they have no shift
 *    source, and blanking them would silently destroy the owner's margin data.
 *
 *  - No shifts remain, and the day is `shift_rollup` → DELETE the row. Leaving
 *    it behind would strand a total for shifts that no longer exist, quietly
 *    inflating every weekly and monthly figure that reads `SalesData`. This is
 *    the case that makes "delete a mis-keyed shift" safe.
 *
 *  - No shifts remain, and the day is `manual` → leave it completely alone.
 *    That row belongs to the quick-entry form, which is how pre-launch history
 *    is backfilled. Deleting it here would erase data this module never owned.
 *
 * Always call this AFTER the shift write has landed, never before — it reads
 * the current state of `ShiftSale` to decide.
 */
export async function syncDailySales(
    supabase: SupabaseClient,
    businessId: string,
    tradingDate: string,
): Promise<DailySyncResult> {
    // Approved rows only: a Sales Entry waiting for the owner (054) is not takings yet.
    const { data: shifts, error: shiftsError } = await approvedSalesQuery(() => supabase
        .from('ShiftSale')
        .select('cash_sales, eftpos_sales')
        .eq('business_id', businessId)
        .eq('trading_date', tradingDate));

    if (shiftsError) throw new Error(`Failed to read shifts for ${tradingDate}: ${shiftsError.message}`);

    const rows = shifts ?? [];

    const { data: existing, error: existingError } = await supabase
        .from('SalesData')
        .select('Sales_id, total_sales, cogs, top_skus, source')
        .eq('business_id', businessId)
        .eq('sales_date', tradingDate)
        .maybeSingle();

    if (existingError) {
        throw new Error(`Failed to read daily sales for ${tradingDate}: ${existingError.message}`);
    }

    if (rows.length === 0) {
        if (existing && existing.source === 'shift_rollup') {
            const { error } = await supabase
                .from('SalesData')
                .delete()
                .eq('business_id', businessId)
                .eq('sales_date', tradingDate);

            if (error) throw new Error(`Failed to clear daily sales for ${tradingDate}: ${error.message}`);
            return { trading_date: tradingDate, total_sales: 0, shift_count: 0, action: 'deleted' };
        }

        return {
            trading_date: tradingDate,
            total_sales: toAmount(existing?.total_sales),
            shift_count: 0,
            action: existing ? 'skipped_manual' : 'noop',
        };
    }

    // Accumulate raw, round once — a sum of pre-rounded values compounds error.
    const total_sales = roundMoney(
        rows.reduce((sum, r) => sum + toAmount(r.cash_sales) + toAmount(r.eftpos_sales), 0),
    );

    const cogs = toAmount(existing?.cogs);

    const { error } = await supabase
        .from('SalesData')
        .upsert(
            {
                business_id: businessId,
                sales_date: tradingDate,
                total_sales,
                cogs,
                gross_profit: computeGrossProfit(total_sales, cogs),
                top_skus: existing?.top_skus ?? {},
                source: 'shift_rollup',
                updated_at: new Date().toISOString(),
            },
            { onConflict: 'business_id,sales_date' },
        );

    if (error) throw new Error(`Failed to roll up daily sales for ${tradingDate}: ${error.message}`);

    return { trading_date: tradingDate, total_sales, shift_count: rows.length, action: 'upserted' };
}

/**
 * Syncs several dates, deduped.
 *
 * Exists for the one case that is easy to get wrong: a PUT that moves a shift's
 * `trading_date` has to resync BOTH the old and the new date. Sync only the new
 * one and the old day keeps a total that includes a shift no longer on it.
 */
export async function syncDailySalesForDates(
    supabase: SupabaseClient,
    businessId: string,
    tradingDates: (string | null | undefined)[],
): Promise<DailySyncResult[]> {
    const unique = [...new Set(tradingDates.filter((d): d is string => !!d))];
    const results: DailySyncResult[] = [];

    for (const date of unique) {
        results.push(await syncDailySales(supabase, businessId, date));
    }

    return results;
}
