import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { SalesDataInsert } from '@/types/database';
import { computeGrossProfit } from '@/lib/sales-engine';

/**
 * GET /api/sales
 * 
 * List sales data
 * Access: Owner
 * 
 * Query params: from, to (YYYY-MM-DD)
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('sales', 'read', 'owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const from = searchParams.get('from');
        const to = searchParams.get('to');

        const supabase = await createClient();
        let query = supabase
            .from('SalesData')
            .select('*')
            .eq('business_id', authUser.business_id)
            .order('sales_date', { ascending: false });

        if (from) query = query.gte('sales_date', from);
        if (to) query = query.lte('sales_date', to);

        const { data, error } = await query;

        if (error) return errorResponse(error.message);
        return successResponse(data);
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}

/**
 * POST /api/sales
 * 
 * Record daily sales data
 * Access: Owner
 * 
 * Body:
 * {
 *   "sales_date": "2026-03-04",
 *   "total_sales": 1500.50,
 *   "cogs": 450.00,
 *   "top_skus": { "item1": 10, "item2": 5 }
 * }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('sales', 'write', 'owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['sales_date', 'total_sales', 'cogs']);
        if (validationError) return errorResponse(validationError, 400);

        const { sales_date, total_sales, cogs, top_skus } = body;

        const supabase = await createClient();

        // A day built from shift dockets is owned by the rollup in
        // lib/sales-rollup.ts. Overwriting it here would silently discard the
        // per-clerk and reconciliation detail behind that total, and the next
        // shift edit would overwrite this figure straight back — so refuse,
        // and say where the number came from.
        const { data: existing } = await supabase
            .from('SalesData')
            .select('Sales_id, source')
            .eq('business_id', authUser.business_id)
            .eq('sales_date', sales_date)
            .maybeSingle();

        if (existing?.source === 'shift_rollup') {
            return errorResponse(
                `${sales_date} is calculated from shift dockets. Edit the shifts for that day instead.`,
                409,
            );
        }

        // Calculate gross profit
        const gross_profit = computeGrossProfit(total_sales, cogs);

        const salesData: SalesDataInsert = {
            business_id: authUser.business_id,
            sales_date,
            total_sales,
            cogs,
            gross_profit,
            top_skus: top_skus || {},
            source: 'manual',
            updated_at: new Date().toISOString(),
        };

        // Upsert, not insert: UNIQUE (business_id, sales_date) means re-saving a
        // day previously returned a raw Postgres duplicate-key string straight
        // into a toast. Correcting a day's figures is normal, not an error.
        const { data, error } = await supabase
            .from('SalesData')
            .upsert(salesData, { onConflict: 'business_id,sales_date' })
            .select()
            .single();

        if (error) return errorResponse(error.message);
        return successResponse(data, 'Sales data recorded successfully', 201);
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
