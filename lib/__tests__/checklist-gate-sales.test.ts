import { describe, it, expect } from 'vitest';
import { validateClockOutChecklist } from '../checklist-engine';

/*
 * A Sales Entry task stays 'pending' until the owner approves every clerk
 * (2026-11-08). The general required-task gate must not hold anyone at the
 * kiosk for that: Sales Entry has its own gate (validateClockOutSales).
 */
function db(items: Array<Record<string, unknown>>) {
    const q: any = {
        select: () => q,
        eq: () => q,
        then: (res: any, rej: any) => Promise.resolve({ data: items, error: null }).then(res, rej),
    };
    return { from: () => q } as any;
}

describe('validateClockOutChecklist', () => {
    it('ignores a Sales Entry task waiting for approval', async () => {
        const gate = await validateClockOutChecklist('s1', db([{ task_text: 'Sales Entry', status: 'pending', item_type: 'sales_entry' }]));
        expect(gate.blocked).toBe(false);
    });

    it('still blocks any other required task left pending', async () => {
        const gate = await validateClockOutChecklist('s1', db([
            { task_text: 'Sales Entry', status: 'pending', item_type: 'sales_entry' },
            { task_text: 'Mop floors', status: 'pending', item_type: null },
        ]));
        expect(gate).toMatchObject({ blocked: true, pendingCount: 1, pendingTasks: ['Mop floors'] });
    });
});
