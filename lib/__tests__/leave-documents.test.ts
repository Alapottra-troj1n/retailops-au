import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

/**
 * Leave request documents.
 *
 * Three defects are pinned here:
 *   1. The reviewer surfaces never showed the certificate. The fix is a
 *      signed link minted by GET /api/leave/[id]/document behind an
 *      authorisation check, which needs the storage path recovered from
 *      whatever the row holds — the public URL every existing row stores.
 *   2. "This leave type requires a document" was enforced only in the two
 *      request forms; POST /api/leave accepted a bare request, and an
 *      arbitrary URL in `document_url`, which a reviewer was then shown as
 *      "the document".
 *   3. Deleting an APPROVED request left its hours reserved in pending on
 *      the balance (only PUT reversed them), and a paid request could be
 *      deleted out from under its payroll run.
 */

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co';

import { storagePathFromReference } from '@/lib/storage';

describe('storagePathFromReference', () => {
    it("recovers the object path from the bucket's public URL", () => {
        expect(storagePathFromReference(
            'documents',
            'https://proj.supabase.co/storage/v1/object/public/documents/ICE0006/1788171858270-abc.jpeg'
        )).toBe('ICE0006/1788171858270-abc.jpeg');
    });

    it('recovers it from a signed URL too', () => {
        expect(storagePathFromReference(
            'documents',
            'https://proj.supabase.co/storage/v1/object/sign/documents/ICE0006/x.pdf?token=abc'
        )).toBe('ICE0006/x.pdf');
    });

    it('accepts a bare path', () => {
        expect(storagePathFromReference('documents', 'ICE0006/x.pdf')).toBe('ICE0006/x.pdf');
    });

    it('refuses a URL on another host, another bucket, or a traversal', () => {
        expect(storagePathFromReference('documents', 'https://evil.example/storage/v1/object/public/documents/a.pdf')).toBeNull();
        expect(storagePathFromReference('documents', 'https://proj.supabase.co/storage/v1/object/public/avatars/a.png')).toBeNull();
        expect(storagePathFromReference('documents', '../avatars/a.png')).toBeNull();
        expect(storagePathFromReference('documents', '/etc/passwd')).toBeNull();
        expect(storagePathFromReference('documents', '')).toBeNull();
    });
});

// ───────────────────────── POST /api/leave ─────────────────────────

type Result = { data?: unknown; error?: { message: string } | null };
type Op = { table: string; op: string; payload?: any; filters: Array<[string, unknown]> };

let ops: Op[] = [];
let tables: Record<string, Result> = {};
let tablesByOp: Record<string, Partial<Record<string, Result>>> = {};
let authUser: any;
let deletedFiles: string[] = [];

function makeQuery(table: string, result: Result) {
    const filters: Array<[string, unknown]> = [];
    let op = 'select';
    let payload: any;
    const record = () => { ops.push({ table, op, payload, filters }); };
    const resultFor = () => tablesByOp[table]?.[op] ?? result;
    const q: Record<string, unknown> = {
        select: () => q,
        insert: (p: any) => { op = 'insert'; payload = p; return q; },
        update: (p: any) => { op = 'update'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        in: () => q,
        gte: () => q,
        lte: () => q,
        order: () => q,
        single: () => { record(); return Promise.resolve(resultFor()); },
        maybeSingle: () => { record(); return Promise.resolve(resultFor()); },
        then: (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => {
            record();
            return Promise.resolve(resultFor()).then(res, rej);
        },
    };
    return q;
}

const fromTable = (t: string) => makeQuery(t, tables[t] ?? { data: null, error: null });

vi.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({ from: fromTable }),
}));
vi.mock('@/lib/auth', () => ({
    getAuthUser: async () => authUser,
    requireRole: async () => authUser,
}));
vi.mock('@/lib/permissions', () => ({
    requirePermission: async () => authUser,
    hasAccess: () => false,
}));
vi.mock('@/lib/audit', () => ({ logAudit: async () => {} }));
// Keep the pure helpers real; only the roster read is stubbed. The roster
// rules themselves are covered in leave-logic.test.ts and leave-notify.test.ts.
vi.mock('@/lib/leave-logic', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/leave-logic')>()),
    checkLeaveConflicts: async () => [],
}));
vi.mock('@/lib/notifications', () => ({ createNotification: async () => ({ success: true }) }));
vi.mock('@/lib/supabase/admin', () => ({
    createAdminClient: () => ({
        storage: {
            from: () => ({
                remove: async (paths: string[]) => { deletedFiles.push(...paths); return { error: null }; },
                createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://signed/${path}` }, error: null }),
            }),
        },
    }),
}));

import { POST as CREATE_LEAVE } from '@/app/api/leave/route';
import { DELETE as DELETE_LEAVE } from '@/app/api/leave/[id]/route';
import { GET as GET_DOCUMENT } from '@/app/api/leave/[id]/document/route';

const EMPLOYEE = { user_id: 'u-emp', role: 'employee', business_id: 'biz-1', employee_id: 'BVL0002' };
const OWNER = { user_id: 'u-owner', role: 'owner', business_id: 'biz-1' };
const MANAGER = { user_id: 'u-mgr', role: 'manager', business_id: 'biz-1', employee_id: 'BVL0001' };
const OUTSIDER = { user_id: 'u-other', role: 'employee', business_id: 'biz-1', employee_id: 'BVL0009' };

const UPLOADED = 'https://proj.supabase.co/storage/v1/object/public/documents/BVL0002/1-abc.pdf';

async function call(handler: (r: NextRequest, ctx?: any) => Promise<Response>, body: unknown, id?: string) {
    const req = { json: async () => body, url: 'http://localhost/api', headers: new Headers() } as unknown as NextRequest;
    const res = await handler(req, id ? { params: Promise.resolve({ id }) } : undefined);
    return { status: res.status, body: (await res.json()) as any };
}

const opFor = (table: string, op: string) => ops.find(o => o.table === table && o.op === op);

beforeEach(() => {
    ops = [];
    tables = {};
    tablesByOp = {};
    deletedFiles = [];
    authUser = EMPLOYEE;
    tables.LeaveType = { data: { leave_type_id: 'lt-sick', requires_doc: true }, error: null };
    tablesByOp.LeaveRequest = { insert: { data: { request_id: 'lr-1' }, error: null } };
});

const request = (over: Record<string, unknown> = {}) => ({
    leave_type_id: 'lt-sick',
    start_date: '2026-09-07',
    end_date: '2026-09-08',
    total_hours: 15.2,
    ...over,
});

describe('POST /api/leave — the document rule is enforced by the API, not only the form', () => {
    it('refuses a request on a type that requires a document when none is attached', async () => {
        const res = await call(CREATE_LEAVE, request());

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/supporting document is required/);
        expect(opFor('LeaveRequest', 'insert')).toBeUndefined();
    });

    it('accepts one with an uploaded document', async () => {
        const res = await call(CREATE_LEAVE, request({ document_url: UPLOADED }));

        expect(res.status).toBe(201);
        expect(opFor('LeaveRequest', 'insert')!.payload).toMatchObject({ document_url: UPLOADED, employee_id: 'BVL0002' });
    });

    it('refuses a document_url that is not a file uploaded through the app', async () => {
        const res = await call(CREATE_LEAVE, request({ document_url: 'https://evil.example/click-me.pdf' }));

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/uploaded through this app/);
    });

    it('does not demand a document on a type that does not require one', async () => {
        tables.LeaveType = { data: { leave_type_id: 'lt-annual', requires_doc: false }, error: null };

        const res = await call(CREATE_LEAVE, request({ leave_type_id: 'lt-annual' }));

        expect(res.status).toBe(201);
    });

    it("refuses a leave type that is not this business's", async () => {
        tables.LeaveType = { data: null, error: null };

        const res = await call(CREATE_LEAVE, request());

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/Leave type not found/);
    });

    it('refuses an end date before the start date, and non-positive hours', async () => {
        const bad = await call(CREATE_LEAVE, request({ end_date: '2026-09-01', document_url: UPLOADED }));
        expect(bad.status).toBe(400);
        expect(bad.body.error).toMatch(/End date/);

        const zero = await call(CREATE_LEAVE, request({ total_hours: 0, document_url: UPLOADED }));
        expect(zero.status).toBe(400);
        expect(zero.body.error).toMatch(/hours/);
    });

    it('caps hours at every hour of every day in the range', async () => {
        // Two days (7–8 Sep): 48h is the ceiling, 49h is not a day's leave.
        const over = await call(CREATE_LEAVE, request({ total_hours: 49, document_url: UPLOADED }));
        expect(over.status).toBe(400);
        expect(over.body.error).toMatch(/cannot exceed 48 for 2 days/);

        const single = await call(CREATE_LEAVE, request({ end_date: '2026-09-07', total_hours: 25, document_url: UPLOADED }));
        expect(single.status).toBe(400);
        expect(single.body.error).toMatch(/cannot exceed 24 for a single day/);

        const atCap = await call(CREATE_LEAVE, request({ total_hours: 48, document_url: UPLOADED }));
        expect(atCap.status).toBe(201);
    });

    it('tells an owner with no employee row to name the employee', async () => {
        authUser = OWNER;

        const res = await call(CREATE_LEAVE, request({ document_url: UPLOADED }));

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/employee_id is required/);
    });
});

// ───────────────────── GET /api/leave/[id]/document ─────────────────────

describe('GET /api/leave/[id]/document — who may open the certificate', () => {
    beforeEach(() => {
        tables.LeaveRequest = {
            data: { request_id: 'lr-1', employee_id: 'BVL0002', business_id: 'biz-1', document_url: UPLOADED },
            error: null,
        };
    });

    it('mints a signed link for the manager reviewing it', async () => {
        authUser = MANAGER;

        const res = await call(GET_DOCUMENT, null, 'lr-1');

        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ url: 'https://signed/BVL0002/1-abc.pdf', kind: 'pdf', file_name: '1-abc.pdf' });
    });

    it('lets the employee open their own', async () => {
        authUser = EMPLOYEE;

        expect((await call(GET_DOCUMENT, null, 'lr-1')).status).toBe(200);
    });

    it("refuses another employee", async () => {
        authUser = OUTSIDER;

        expect((await call(GET_DOCUMENT, null, 'lr-1')).status).toBe(403);
    });

    it('reports a request with no document as such', async () => {
        authUser = OWNER;
        tables.LeaveRequest = { data: { request_id: 'lr-1', employee_id: 'BVL0002', business_id: 'biz-1', document_url: null }, error: null };

        const res = await call(GET_DOCUMENT, null, 'lr-1');

        expect(res.status).toBe(404);
        expect(res.body.error).toMatch(/no document/);
    });
});

// ───────────────────────── DELETE /api/leave/[id] ─────────────────────────

describe('DELETE /api/leave/[id] — the balance and the file follow the row', () => {
    const approved = {
        request_id: 'lr-1', business_id: 'biz-1', employee_id: 'BVL0002', leave_type_id: 'lt-sick',
        start_date: '2026-09-07', total_hours: 15.2, status: 'approved', paid_in_payroll_id: null,
        document_url: UPLOADED,
    };

    beforeEach(() => {
        authUser = MANAGER;
        tables.LeaveRequest = { data: approved, error: null };
        tables.LeaveBalance = { data: { balance_id: 'bal-1', pending_hours: 20 }, error: null };
    });

    it('releases the pending hours of an APPROVED request and removes its file', async () => {
        const res = await call(DELETE_LEAVE, null, 'lr-1');

        expect(res.status).toBe(200);
        expect(opFor('LeaveRequest', 'delete')).toBeDefined();
        expect(opFor('LeaveBalance', 'update')!.payload.pending_hours).toBeCloseTo(4.8);
        expect(deletedFiles).toEqual(['BVL0002/1-abc.pdf']);
    });

    it('refuses to delete leave a payroll run has already paid', async () => {
        tables.LeaveRequest = { data: { ...approved, paid_in_payroll_id: 'pay-1' }, error: null };

        const res = await call(DELETE_LEAVE, null, 'lr-1');

        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/paid in a payroll run/);
        expect(opFor('LeaveRequest', 'delete')).toBeUndefined();
    });

    it('leaves the balance alone for a PENDING request', async () => {
        tables.LeaveRequest = { data: { ...approved, status: 'pending' }, error: null };

        await call(DELETE_LEAVE, null, 'lr-1');

        expect(opFor('LeaveBalance', 'update')).toBeUndefined();
    });
});
