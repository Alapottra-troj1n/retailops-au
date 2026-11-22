import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/*
 * 2026-11-20, owner's rule: someone given Sales "Full access" can do what the
 * owner does with staff sales — approve, reject, and fix or delete a sent-back
 * entry. "Add & edit" and "View only" can see them but not decide.
 */

let caller: Record<string, unknown> | null = null;
vi.mock('@/lib/auth', () => ({ getAuthUser: async () => caller }));

const decided: unknown[] = [];
vi.mock('@/lib/sales-approval-server', () => ({
    decideSalesEntry: async (args: unknown) => { decided.push(args); return { ok: true, status: 'approved' }; },
    ownerFixAndApprove: async (args: unknown) => { decided.push(args); return { ok: true, rows: 1 }; },
    ownerDiscardSentBack: async (args: unknown) => { decided.push(args); return { ok: true, rows: 1 }; },
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));

import { canDecideSales } from '@/lib/sales-entry-server';
import { POST as decide, PUT as editAndApprove } from '@/app/api/shift/[id]/checklist/[itemId]/sales/decision/route';
import { PUT as fix, DELETE as discard } from '@/app/api/shift/[id]/checklist/[itemId]/sales/sent-back/route';

const owner = { user_id: 'o', business_id: 'b', role: 'owner' };
const custom = (sales: string) => ({ user_id: 'c', business_id: 'b', role: 'custom', permissions: { sales } });
const addOnEmployee = (sales: string) => ({ user_id: 'e', business_id: 'b', role: 'employee', base_role: 'employee', permissions: { sales } });

const params = { params: Promise.resolve({ id: 'shift-1', itemId: 'item-1' }) };
const req = (body: unknown) => ({ json: async () => body }) as unknown as NextRequest;

beforeEach(() => { decided.length = 0; caller = null; });

describe('canDecideSales', () => {
    it('the owner decides', () => expect(canDecideSales(owner as any)).toBe(true));
    it('Sales Full access decides, as a custom role or an add-on', () => {
        expect(canDecideSales(custom('write') as any)).toBe(true);
        expect(canDecideSales(addOnEmployee('write') as any)).toBe(true);
    });
    it('Add & edit, View only and no grant do not', () => {
        expect(canDecideSales(custom('edit') as any)).toBe(false);
        expect(canDecideSales(custom('read') as any)).toBe(false);
        expect(canDecideSales({ user_id: 'm', business_id: 'b', role: 'manager' } as any)).toBe(false);
    });
});

describe('approve / reject and sent-back routes', () => {
    it('Full access can approve', async () => {
        caller = custom('write');
        const res = await decide(req({ decision: 'approve' }), params);
        expect(res.status).toBe(200);
        expect(decided).toHaveLength(1);
    });

    it('Add & edit is refused, and nothing is decided', async () => {
        caller = custom('edit');
        const res = await decide(req({ decision: 'approve' }), params);
        expect(res.status).toBe(403);
        expect(decided).toHaveLength(0);
    });

    it('Full access can fix & approve and delete a sent-back entry; View only cannot', async () => {
        caller = custom('write');
        expect((await fix(req({ clerks: [] }), params)).status).toBe(200);
        expect((await discard(req(null), params)).status).toBe(200);
        caller = custom('read');
        expect((await fix(req({ clerks: [] }), params)).status).toBe(403);
        expect((await discard(req(null), params)).status).toBe(403);
        expect(decided).toHaveLength(2);
    });

    it('Edit & approve on a waiting entry (2026-11-22): Full access may, Add & edit may not, and it edits WAITING clerks', async () => {
        caller = custom('write');
        const res = await editAndApprove(req({ clerks: [{ shift_sale_id: 'r2', cash_sales: 10, eftpos_sales: 5 }] }), params);
        expect(res.status).toBe(200);
        expect(decided[0]).toMatchObject({ from: 'pending', clerks: [{ shift_sale_id: 'r2' }] });
        caller = custom('edit');
        expect((await editAndApprove(req({ clerks: [] }), params)).status).toBe(403);
        expect(decided).toHaveLength(1);
    });

    it('signed out is 401', async () => {
        expect((await decide(req({ decision: 'approve' }), params)).status).toBe(401);
    });
});
