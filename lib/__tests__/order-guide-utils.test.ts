import { describe, it, expect } from 'vitest';
import { calculateSuggestedQty } from '@/lib/order-guide-utils';

/**
 * Min/max ordering maths, per Category_Based_Product_Order_Guide_Requirements.md §6:
 *   Suggested Order Qty = Maximum Stock Qty - Current Stock Qty
 *   Order recommended when Current Stock Qty <= Minimum Stock Qty
 */

const item = (min: number, max: number, fallback: number | null = null) => ({
    min_stock_qty: min,
    max_stock_qty: max,
    default_order_qty: fallback,
});

describe('calculateSuggestedQty', () => {
    it('returns not_checked when stock has not been counted yet', () => {
        expect(calculateSuggestedQty(item(5, 20), null)).toEqual({
            suggestedQty: null,
            stockStatus: 'not_checked',
            orderRecommended: false,
        });
    });

    it('recommends an order when stock is at or below minimum', () => {
        expect(calculateSuggestedQty(item(5, 20), 5)).toEqual({
            suggestedQty: 15,
            stockStatus: 'low',
            orderRecommended: true,
        });
    });

    it('does not recommend an order when stock is above minimum', () => {
        expect(calculateSuggestedQty(item(5, 20), 6)).toEqual({
            suggestedQty: 14,
            stockStatus: 'enough',
            orderRecommended: false,
        });
    });

    it('reports out_of_stock at zero', () => {
        expect(calculateSuggestedQty(item(5, 20), 0)).toEqual({
            suggestedQty: 20,
            stockStatus: 'out_of_stock',
            orderRecommended: true,
        });
    });

    it('treats negative stock as out_of_stock', () => {
        const result = calculateSuggestedQty(item(5, 20), -3);
        expect(result.stockStatus).toBe('out_of_stock');
        expect(result.orderRecommended).toBe(true);
    });

    it('never suggests a negative quantity when stock exceeds maximum', () => {
        expect(calculateSuggestedQty(item(5, 20), 25)).toEqual({
            suggestedQty: 0,
            stockStatus: 'enough',
            orderRecommended: false,
        });
    });

    it('coerces string quantities coming back from the database', () => {
        const result = calculateSuggestedQty(
            { min_stock_qty: '5' as unknown as number, max_stock_qty: '20' as unknown as number, default_order_qty: null },
            4
        );
        expect(result.suggestedQty).toBe(16);
        expect(result.orderRecommended).toBe(true);
    });

    it('handles min === max', () => {
        expect(calculateSuggestedQty(item(10, 10), 10)).toEqual({
            suggestedQty: 0,
            stockStatus: 'low',
            orderRecommended: true,
        });
    });
});
