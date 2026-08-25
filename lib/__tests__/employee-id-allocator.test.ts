import { describe, it, expect, beforeEach, vi } from 'vitest';
import { insertEmployeeWithGeneratedId, resetAllocatorProbe } from '../utils/employee-id';

/**
 * Employee IDs were allocated by reading the highest serial and inserting the
 * next one — check-then-act against a PRIMARY KEY. Two people added in the same
 * moment built the same ID and the second insert died on employee_pkey.
 *
 * Migration 018 moves the counter into Postgres, where the increment and the
 * read are one statement, so the race is removed rather than recovered from.
 * The old path stays as a fallback for deployments where the migration has not
 * run yet, which is what the retry loop exists to survive.
 */

type Insert = { data: any; error: { code?: string; message: string } | null };

let inserted: string[] = [];
let insertResults: Insert[] = [];
let rpcCalls: Array<Record<string, unknown>> = [];
let rpcResult: { data: unknown; error: { message: string } | null } = { data: 1, error: null };
let existingIds: string[] = [];

/** Minimal stand-in for the Supabase client — `from` plus, optionally, `rpc`. */
function makeClient(withRpc: boolean) {
    const client: any = {
        from: () => {
            const q: any = {
                select: () => q,
                eq: () => q,
                single: () => Promise.resolve(insertResults.shift() ?? { data: null, error: null }),
                insert: (row: any) => {
                    inserted.push(row.employee_id);
                    return q;
                },
                then: (res: any) => Promise.resolve({ data: existingIds.map(employee_id => ({ employee_id })), error: null }).then(res),
            };
            return q;
        },
    };

    if (withRpc) {
        client.rpc = async (_name: string, params: Record<string, unknown>) => {
            rpcCalls.push(params);
            return rpcResult;
        };
    }

    return client;
}

const ok = (): Insert => ({ data: { employee_id: 'x' }, error: null });
const idCollision = (): Insert => ({
    data: null,
    error: { code: '23505', message: 'duplicate key value violates unique constraint "employee_pkey"' },
});

beforeEach(() => {
    inserted = [];
    insertResults = [];
    rpcCalls = [];
    rpcResult = { data: 1, error: null };
    existingIds = [];
    resetAllocatorProbe();
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('with the database allocator available', () => {
    it('uses the serial Postgres hands back, without reading the table', async () => {
        rpcResult = { data: 42, error: null };
        insertResults = [ok()];

        const result = await insertEmployeeWithGeneratedId(makeClient(true), 'biz-1', 'The Corner Pub', {});

        expect(result.employeeId).toBe('TCP0042');
        expect(rpcCalls).toEqual([{ p_business_id: 'biz-1' }]);
    });

    it('takes a fresh number on retry rather than nudging the old one', async () => {
        // The allocator never repeats, so the fallback's "+ attempt" step is not
        // applied on top — that would burn IDs for no reason.
        let serial = 7;
        const client = makeClient(true);
        client.rpc = async () => ({ data: serial++, error: null });
        insertResults = [idCollision(), ok()];

        const result = await insertEmployeeWithGeneratedId(client, 'biz-1', 'The Corner Pub', {});

        expect(inserted).toEqual(['TCP0007', 'TCP0008']);
        expect(result.error).toBeNull();
    });
});

describe('falling back when the allocator is missing', () => {
    it('reads the highest serial when the function does not exist', async () => {
        // Migration 018 not applied: supabase-js reports the missing function.
        const client = makeClient(true);
        client.rpc = async () => ({ data: null, error: { message: 'function next_employee_serial does not exist' } });
        existingIds = ['TCP0004', 'TCP0011', 'TCP0009'];
        insertResults = [ok()];

        const result = await insertEmployeeWithGeneratedId(client, 'biz-1', 'The Corner Pub', {});

        expect(result.employeeId).toBe('TCP0012');
    });

    it('works against a client with no rpc method at all', async () => {
        existingIds = ['TCP0003'];
        insertResults = [ok()];

        const result = await insertEmployeeWithGeneratedId(makeClient(false), 'biz-1', 'The Corner Pub', {});

        expect(result.employeeId).toBe('TCP0004');
    });

    it('steps forward on each retry so a burst does not retry the same number', async () => {
        existingIds = ['TCP0003'];
        insertResults = [idCollision(), idCollision(), ok()];

        await insertEmployeeWithGeneratedId(makeClient(false), 'biz-1', 'The Corner Pub', {});

        expect(inserted).toEqual(['TCP0004', 'TCP0005', 'TCP0006']);
    });

    it('stops probing the allocator once it has failed', async () => {
        const client = makeClient(true);
        let calls = 0;
        client.rpc = async () => {
            calls++;
            return { data: null, error: { message: 'nope' } };
        };
        insertResults = [ok(), ok()];

        await insertEmployeeWithGeneratedId(client, 'biz-1', 'The Corner Pub', {});
        await insertEmployeeWithGeneratedId(client, 'biz-1', 'The Corner Pub', {});

        // One failing round trip, not one per allocation.
        expect(calls).toBe(1);
    });
});

describe('errors that are not an ID collision', () => {
    it('returns a duplicate email straight away instead of retrying it', async () => {
        // Retrying a different ID will never resolve a duplicate email, and the
        // retry loop would just burn attempts before reporting it.
        insertResults = [{
            data: null,
            error: { code: '23505', message: 'duplicate key value violates unique constraint "Employee_email_key"' },
        }];
        existingIds = [];

        const result = await insertEmployeeWithGeneratedId(makeClient(false), 'biz-1', 'The Corner Pub', {});

        expect(result.error?.message).toMatch(/email/);
        expect(inserted).toHaveLength(1);
    });

    it('gives up after the attempt limit rather than looping forever', async () => {
        insertResults = Array.from({ length: 10 }, idCollision);

        const result = await insertEmployeeWithGeneratedId(makeClient(false), 'biz-1', 'The Corner Pub', {}, 3);

        expect(inserted).toHaveLength(3);
        expect(result.error?.code).toBe('23505');
        expect(result.employeeId).toBeNull();
    });
});
