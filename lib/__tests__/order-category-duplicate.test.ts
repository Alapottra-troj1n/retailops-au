import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Tests for POST /api/order-categories/[id]/duplicate.
 *
 * What is worth pinning here is not "does it copy fields" but the three ways a
 * duplicate can quietly damage existing data:
 *
 *   1. A colliding name. ShiftChecklistItem rows are matched back to their
 *      category by `task_text = 'Order ' || category_name` (see the DELETE
 *      handler and migrations/000_preflight_checks.sql), so two categories
 *      sharing a name make one category's deletion strip the other's tasks.
 *   2. A half-copied category, if the products fail to insert after the
 *      category row already exists.
 *   3. Ordering templates whose `selected_categories` is empty already mean
 *      "every category" — writing an explicit list into one would silently
 *      un-link every other category from it.
 */

type Result = { data?: unknown; error?: { message: string } | null };
type Op = { table: string; op: string; payload?: unknown; filters: Array<[string, unknown]> };
type AuthUser = {
    user_id: string;
    role: string;
    business_id: string;
    can_order_liquor?: boolean;
};

let ops: Op[] = [];
/**
 * Keyed `table:insert|update|delete` for writes, and `table:single|maybeSingle|list`
 * for reads — the route reads OrderCategory twice (the source row, then every
 * sibling name), so one result per table would conflate them.
 */
let results: Record<string, Result> = {};
let authUser: AuthUser | null;

function makeQuery(table: string) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: unknown;

    const finish = (terminator: string) => {
        ops.push({ table, op, payload, filters });
        const key = op === 'select' ? `${table}:${terminator}` : `${table}:${op}`;
        return Promise.resolve(results[key] ?? { data: [], error: null });
    };

    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: unknown) => { op = 'insert'; payload = p; return q; },
        update: (p: unknown) => { op = 'update'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        order: () => q,
        single: () => finish('single'),
        maybeSingle: () => finish('maybeSingle'),
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) =>
            finish('list').then(res, rej),
    };
    return q;
}

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({ from: (t: string) => makeQuery(t) }),
}));

vi.mock('@/lib/auth', () => ({
    requireRole: async (...roles: string[]) =>
        authUser && roles.includes(authUser.role) ? authUser : null,
    getAuthUser: async () => authUser,
}));

import { POST } from '@/app/api/order-categories/[id]/duplicate/route';

const OWNER: AuthUser = { user_id: 'u-owner', role: 'owner', business_id: 'biz-1' };
const MANAGER: AuthUser = { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1' };

const source = (over: Record<string, unknown> = {}) => ({
    category_id: 'cat-1',
    business_id: 'biz-1',
    category_name: 'Dairy',
    default_supplier_id: 'sup-1',
    default_ordering_method: 'portal',
    order_days: ['Mon', 'Thu'],
    cutoff_time: '14:00:00',
    responsible_role: 'manager',
    is_active: true,
    is_archived: false,
    sort_order: 3,
    ...over,
});

const item = (over: Record<string, unknown> = {}) => ({
    item_id: 'itm-1',
    business_id: 'biz-1',
    category_id: 'cat-1',
    supplier_id: 'sup-9',
    product_name: 'Full Cream Milk 2L',
    product_code: 'MLK2',
    is_priority: true,
    min_stock_qty: 4,
    max_stock_qty: 12,
    default_order_qty: 6,
    unit: 'crate',
    ordering_method: 'phone',
    ordering_instruction: 'Ask for Tuesday delivery',
    comment: 'Short shelf life',
    is_active: true,
    sort_order: 2,
    ...over,
});

/** Names already in use by this business, as the sibling-name read returns them. */
function withExistingNames(...names: string[]) {
    results['OrderCategory:list'] = { data: names.map(n => ({ category_name: n })), error: null };
}

async function duplicate(body?: unknown, id = 'cat-1') {
    const req = {
        json: async () => {
            if (body === undefined) throw new SyntaxError('Unexpected end of JSON input');
            return body;
        },
    } as unknown as NextRequest;
    const res = await POST(req, { params: Promise.resolve({ id }) });
    return { status: res.status, body: await res.json() };
}

const find = (table: string, op: string) => ops.find(o => o.table === table && o.op === op);
const all = (table: string, op: string) => ops.filter(o => o.table === table && o.op === op);
const created = () => find('OrderCategory', 'insert')!.payload as Record<string, unknown>;

beforeEach(() => {
    ops = [];
    authUser = OWNER;
    results = {
        'OrderCategory:maybeSingle': { data: source(), error: null },
        'OrderCategory:list': { data: [{ category_name: 'Dairy' }], error: null },
        'OrderCategory:insert': {
            data: { ...source({ category_id: 'cat-new', category_name: 'Dairy (Copy)' }) },
            error: null,
        },
        'OrderGuideItem:list': { data: [item()], error: null },
        'OrderGuideItem:insert': { data: null, error: null },
        'ChecklistTemplate:list': { data: [], error: null },
    };
});

describe('copying the category', () => {
    it('carries over the ordering settings and returns 201', async () => {
        const res = await duplicate({});

        expect(res.status).toBe(201);
        expect(created()).toMatchObject({
            business_id: 'biz-1',
            category_name: 'Dairy (Copy)',
            default_supplier_id: 'sup-1',
            default_ordering_method: 'portal',
            order_days: ['Mon', 'Thu'],
            cutoff_time: '14:00:00',
            responsible_role: 'manager',
            is_active: true,
            sort_order: 3,
        });
    });

    it('creates the copy un-archived even when the source is archived', async () => {
        results['OrderCategory:maybeSingle'] = { data: source({ is_archived: true }), error: null };

        await duplicate({});

        expect(created().is_archived).toBe(false);
    });

    it('scopes the source lookup to the caller\'s business', async () => {
        await duplicate({});

        const read = find('OrderCategory', 'select')!;
        expect(read.filters).toContainEqual(['category_id', 'cat-1']);
        expect(read.filters).toContainEqual(['business_id', 'biz-1']);
    });

    it('404s when the id belongs to another business', async () => {
        results['OrderCategory:maybeSingle'] = { data: null, error: null };

        const res = await duplicate({});

        expect(res.status).toBe(404);
        expect(find('OrderCategory', 'insert')).toBeUndefined();
    });

    it('accepts a request with no body at all', async () => {
        const res = await duplicate(undefined);

        expect(res.status).toBe(201);
        expect(created().category_name).toBe('Dairy (Copy)');
    });

    it('rejects an unauthenticated caller', async () => {
        authUser = null;

        const res = await duplicate({});

        expect(res.status).toBe(401);
        expect(ops).toHaveLength(0);
    });
});

describe('naming — a duplicate must never collide with an existing category', () => {
    it('appends (Copy) to the source name', async () => {
        await duplicate({});

        expect(created().category_name).toBe('Dairy (Copy)');
    });

    it('counts up when (Copy) is taken', async () => {
        withExistingNames('Dairy', 'Dairy (Copy)', 'Dairy (Copy 2)');

        await duplicate({});

        expect(created().category_name).toBe('Dairy (Copy 3)');
    });

    it('ignores case when checking what is taken', async () => {
        withExistingNames('Dairy', 'dairy (copy)');

        await duplicate({});

        expect(created().category_name).toBe('Dairy (Copy 2)');
    });

    it('duplicating a copy does not stack suffixes', async () => {
        results['OrderCategory:maybeSingle'] = { data: source({ category_name: 'Dairy (Copy)' }), error: null };
        withExistingNames('Dairy', 'Dairy (Copy)');

        await duplicate({});

        expect(created().category_name).toBe('Dairy (Copy 2)');
    });

    it('uses an explicit name when one is given', async () => {
        const res = await duplicate({ category_name: '  Dairy — Weekend  ' });

        expect(res.status).toBe(201);
        expect(created().category_name).toBe('Dairy — Weekend');
    });

    it('409s on an explicit name that is already taken, rather than silently renaming', async () => {
        withExistingNames('Dairy', 'Bread');

        const res = await duplicate({ category_name: 'bread' });

        expect(res.status).toBe(409);
        expect(find('OrderCategory', 'insert')).toBeUndefined();
    });

    it('falls back to the automatic name when the given one is blank', async () => {
        await duplicate({ category_name: '   ' });

        expect(created().category_name).toBe('Dairy (Copy)');
    });
});

describe('copying the products', () => {
    it('copies each product into the new category', async () => {
        const res = await duplicate({});

        const insert = find('OrderGuideItem', 'insert')!.payload as Record<string, unknown>[];
        expect(insert).toHaveLength(1);
        expect(insert[0]).toMatchObject({
            business_id: 'biz-1',
            category_id: 'cat-new',
            supplier_id: 'sup-9',
            product_name: 'Full Cream Milk 2L',
            product_code: 'MLK2',
            is_priority: true,
            min_stock_qty: 4,
            max_stock_qty: 12,
            default_order_qty: 6,
            unit: 'crate',
            ordering_method: 'phone',
            ordering_instruction: 'Ask for Tuesday delivery',
            comment: 'Short shelf life',
            is_active: true,
            sort_order: 2,
        });
        expect(res.body.data.items_copied).toBe(1);
    });

    it('does not carry the source item_id — the copy is a new row', async () => {
        await duplicate({});

        const insert = find('OrderGuideItem', 'insert')!.payload as Record<string, unknown>[];
        expect(insert[0]).not.toHaveProperty('item_id');
    });

    it('skips the product copy when copy_items is false', async () => {
        const res = await duplicate({ copy_items: false });

        expect(res.status).toBe(201);
        expect(find('OrderGuideItem', 'insert')).toBeUndefined();
        expect(res.body.data.items_copied).toBe(0);
    });

    it('reads the source products scoped to the business', async () => {
        await duplicate({});

        const read = find('OrderGuideItem', 'select')!;
        expect(read.filters).toContainEqual(['category_id', 'cat-1']);
        expect(read.filters).toContainEqual(['business_id', 'biz-1']);
    });

    it('rolls the new category back when the products fail to insert', async () => {
        results['OrderGuideItem:insert'] = { data: null, error: { message: 'unit violates not-null' } };

        const res = await duplicate({});

        expect(res.status).toBe(400);
        // The database text stays in the server log; the person sees plain words.
        expect(res.body.error).not.toContain('violates');
        expect(res.body.error).toMatch(/required information is missing/i);

        const deletes = all('OrderCategory', 'delete');
        expect(deletes).toHaveLength(1);
        expect(deletes[0].filters).toContainEqual(['category_id', 'cat-new']);
        expect(all('OrderGuideItem', 'delete')).toHaveLength(1);
    });
});

describe('checklist template links', () => {
    it('adds the copy alongside the source in explicitly-scoped templates', async () => {
        results['ChecklistTemplate:list'] = {
            data: [{ template_id: 'tpl-1', selected_categories: ['cat-1', 'cat-7'] }],
            error: null,
        };

        const res = await duplicate({});

        const update = find('ChecklistTemplate', 'update')!;
        expect(update.payload).toEqual({ selected_categories: ['cat-1', 'cat-7', 'cat-new'] });
        expect(update.filters).toContainEqual(['business_id', 'biz-1']);
        expect(res.body.data.templates_linked).toBe(1);
    });

    it('leaves "all categories" templates alone — an empty list already includes the copy', async () => {
        results['ChecklistTemplate:list'] = {
            data: [
                { template_id: 'tpl-all', selected_categories: [] },
                { template_id: 'tpl-null', selected_categories: null },
            ],
            error: null,
        };

        await duplicate({});

        expect(find('ChecklistTemplate', 'update')).toBeUndefined();
    });

    it('does not touch templates the source was never linked to', async () => {
        results['ChecklistTemplate:list'] = {
            data: [{ template_id: 'tpl-2', selected_categories: ['cat-9'] }],
            error: null,
        };

        await duplicate({});

        expect(find('ChecklistTemplate', 'update')).toBeUndefined();
    });

    it('skips the linking entirely when copy_checklist_links is false', async () => {
        results['ChecklistTemplate:list'] = {
            data: [{ template_id: 'tpl-1', selected_categories: ['cat-1'] }],
            error: null,
        };

        const res = await duplicate({ copy_checklist_links: false });

        expect(ops.some(o => o.table === 'ChecklistTemplate')).toBe(false);
        expect(res.body.data.templates_linked).toBe(0);
    });

    it('still returns the created category when a link write fails', async () => {
        results['ChecklistTemplate:list'] = {
            data: [{ template_id: 'tpl-1', selected_categories: ['cat-1'] }],
            error: null,
        };
        results['ChecklistTemplate:update'] = { data: null, error: { message: 'row locked' } };

        const res = await duplicate({});

        expect(res.status).toBe(201);
        expect(res.body.data.templates_linked).toBe(0);
        expect(all('OrderCategory', 'delete')).toHaveLength(0);
    });
});

describe('access guards', () => {
    it('blocks a manager from duplicating an owner-restricted category', async () => {
        authUser = MANAGER;
        results['OrderCategory:maybeSingle'] = { data: source({ responsible_role: 'owner' }), error: null };

        const res = await duplicate({});

        expect(res.status).toBe(403);
        expect(find('OrderCategory', 'insert')).toBeUndefined();
    });

    it('blocks a manager without can_order_liquor from reading a Liquor category', async () => {
        authUser = MANAGER;
        results['OrderCategory:maybeSingle'] = { data: source({ category_name: 'Liquor Key Items' }), error: null };

        const res = await duplicate({});

        expect(res.status).toBe(403);
        expect(res.body.error).toContain('Liquor');
    });

    it('blocks even a liquor-permitted manager from creating the Liquor copy', async () => {
        // Reading it is allowed; owning a second one is not — the same rule
        // POST /api/order-categories applies to a hand-created Liquor category.
        authUser = { ...MANAGER, can_order_liquor: true };
        results['OrderCategory:maybeSingle'] = { data: source({ category_name: 'Liquor Key Items' }), error: null };

        const res = await duplicate({});

        expect(res.status).toBe(403);
        expect(find('OrderCategory', 'insert')).toBeUndefined();
    });

    it('blocks a manager renaming a copy into the Liquor namespace', async () => {
        authUser = MANAGER;

        const res = await duplicate({ category_name: 'Back Bar Liquor' });

        expect(res.status).toBe(403);
        expect(find('OrderCategory', 'insert')).toBeUndefined();
    });

    it('lets the owner duplicate the Liquor category', async () => {
        results['OrderCategory:maybeSingle'] = { data: source({ category_name: 'Liquor Key Items' }), error: null };
        withExistingNames('Liquor Key Items');

        const res = await duplicate({});

        expect(res.status).toBe(201);
        expect(created().category_name).toBe('Liquor Key Items (Copy)');
    });

    it('lets a manager duplicate an ordinary category', async () => {
        authUser = MANAGER;

        const res = await duplicate({});

        expect(res.status).toBe(201);
    });
});
