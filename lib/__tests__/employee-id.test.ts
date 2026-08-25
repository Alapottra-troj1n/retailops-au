import { describe, it, expect } from 'vitest';
import {
    generateBusinessPrefix,
    formatEmpSuffix,
    getNumericSuffix,
    insertEmployeeWithGeneratedId,
    insertEmployeeExactly,
    describeEmployeeInsertError,
} from '../utils/employee-id';

/**
 * All three routes that create an employee (add, invite, self-join) read the
 * whole table for max(serial), added one, and inserted straight away. That is
 * check-then-act on a PRIMARY KEY: two creates at the same moment build the
 * same id and the second dies on employee_pkey, surfacing to the user as
 * "duplicate key value violates unique constraint" rather than "try again".
 */

type InsertAttempt = { employee_id: string; business_id: string };

const pgError = (code: string, message: string) => ({ code, message });
const COLLISION = pgError('23505', 'duplicate key value violates unique constraint "employee_pkey"');

/**
 * A fake Supabase client whose Employee table holds `existing` ids, and whose
 * insert fails with `failures[n]` on the n-th attempt.
 */
function fakeClient(existing: string[], failures: Array<{ code: string; message: string } | null> = []) {
    const attempts: InsertAttempt[] = [];
    let attemptNo = 0;

    const client = {
        from: () => ({
            select: () => ({
                eq: () => Promise.resolve({ data: existing.map(employee_id => ({ employee_id })) }),
            }),
            insert: (row: any) => {
                const failure = failures[attemptNo] ?? null;
                attemptNo += 1;
                attempts.push({ employee_id: row.employee_id, business_id: row.business_id });
                // A successful insert joins the table, as it would in Postgres.
                if (!failure) existing.push(row.employee_id);
                return {
                    select: () => ({
                        single: () => Promise.resolve({ data: failure ? null : row, error: failure }),
                    }),
                };
            },
        }),
    };

    return { client: client as any, attempts };
}

describe('insertEmployeeWithGeneratedId', () => {
    it('allocates the next serial after the highest in use', async () => {
        const { client, attempts } = fakeClient(['BEV0001', 'BEV0007', 'BEV0003']);

        const res = await insertEmployeeWithGeneratedId(client, 'biz-1', 'Bevar Labs', { first_name: 'Mia' });

        expect(res.error).toBeNull();
        expect(res.employeeId).toBe('BEV0008');
        expect(attempts).toHaveLength(1);
    });

    it('stamps the business on the row so the caller cannot forget to', async () => {
        const { client, attempts } = fakeClient([]);

        await insertEmployeeWithGeneratedId(client, 'biz-1', 'Bevar Labs', { first_name: 'Mia' });

        expect(attempts[0].business_id).toBe('biz-1');
    });

    it('starts at 0001 for a business with no employees yet', async () => {
        const { client } = fakeClient([]);

        const res = await insertEmployeeWithGeneratedId(client, 'biz-1', 'Bevar Labs', {});

        expect(res.employeeId).toBe('BEV0001');
    });

    it('retries past an id someone else took first, and walks forward', async () => {
        // The whole point: the first attempt loses the race, the second wins.
        const { client, attempts } = fakeClient(['BEV0001'], [COLLISION]);

        const res = await insertEmployeeWithGeneratedId(client, 'biz-1', 'Bevar Labs', {});

        expect(res.error).toBeNull();
        expect(attempts.map(a => a.employee_id)).toEqual(['BEV0002', 'BEV0003']);
        expect(res.employeeId).toBe('BEV0003');
    });

    it('gives up after the attempt budget rather than looping forever', async () => {
        const { client, attempts } = fakeClient([], Array(10).fill(COLLISION));

        const res = await insertEmployeeWithGeneratedId(client, 'biz-1', 'Bevar Labs', {}, 3);

        expect(attempts).toHaveLength(3);
        expect(res.error).toEqual(COLLISION);
        expect(res.employeeId).toBeNull();
    });

    it('does NOT retry a duplicate that is not the id', async () => {
        // A duplicate email will never resolve itself; retrying just delays the
        // error and burns four more round trips.
        const duplicateEmail = pgError('23505', 'duplicate key value violates unique constraint "Employee_email_key"');
        const { client, attempts } = fakeClient([], [duplicateEmail]);

        const res = await insertEmployeeWithGeneratedId(client, 'biz-1', 'Bevar Labs', {});

        expect(attempts).toHaveLength(1);
        expect(res.error).toEqual(duplicateEmail);
    });

    it('does NOT retry an unrelated failure', async () => {
        const notNull = pgError('23502', 'null value in column "start_date" violates not-null constraint');
        const { client, attempts } = fakeClient([], [notNull]);

        const res = await insertEmployeeWithGeneratedId(client, 'biz-1', 'Bevar Labs', {});

        expect(attempts).toHaveLength(1);
        expect(res.error).toEqual(notNull);
    });

    it('falls back to the EMP prefix when the business has no name', async () => {
        const { client } = fakeClient([]);

        const res = await insertEmployeeWithGeneratedId(client, 'biz-1', null, {});

        expect(res.employeeId).toBe('EMP0001');
    });
});

describe('insertEmployeeExactly', () => {
    it('uses the id the caller supplied without allocating one', async () => {
        const { client, attempts } = fakeClient(['BEV0001']);

        const res = await insertEmployeeExactly(client, 'biz-1', 'BEV0042', { first_name: 'Mia' });

        expect(attempts.map(a => a.employee_id)).toEqual(['BEV0042']);
        expect(res.employeeId).toBe('BEV0042');
    });

    it('reports a taken id rather than quietly moving them to another one', async () => {
        const { client, attempts } = fakeClient([], [COLLISION]);

        const res = await insertEmployeeExactly(client, 'biz-1', 'BEV0042', {});

        expect(attempts).toHaveLength(1);
        expect(res.error).toEqual(COLLISION);
        expect(res.employeeId).toBeNull();
    });
});

describe('describeEmployeeInsertError — say which field to change', () => {
    it('names the email', () => {
        expect(describeEmployeeInsertError(pgError('23505', '... constraint "Employee_email_key"')))
            .toMatch(/email address already exists/i);
    });

    it('names the bank account, which only became reachable once it was stored', () => {
        expect(describeEmployeeInsertError(pgError('23505', '... constraint "employee_bank_account_number_key"')))
            .toMatch(/bank account number/i);
    });

    it('tells the user to retry an exhausted id allocation', () => {
        expect(describeEmployeeInsertError(COLLISION)).toMatch(/try again/i);
    });

    it('passes through anything it does not recognise, rather than inventing a cause', () => {
        expect(describeEmployeeInsertError(pgError('23502', 'null value in column "start_date"')))
            .toMatch(/start_date/);
    });
});

describe('id formatting', () => {
    it('builds a 3-letter prefix from three or more words', () => {
        expect(generateBusinessPrefix('Australia Payroll System')).toBe('APS');
    });

    it('falls back to the first three letters for shorter names', () => {
        expect(generateBusinessPrefix('Bevar Labs')).toBe('BEV');
    });

    it('pads a very short name rather than producing a short prefix', () => {
        expect(generateBusinessPrefix('Oz')).toBe('OZX');
    });

    it('round-trips a serial through format and extract', () => {
        expect(formatEmpSuffix(7)).toBe('0007');
        expect(getNumericSuffix('BVL0007')).toBe(7);
    });

    it('reads an unrecognised id as serial 0 so allocation still moves forward', () => {
        expect(getNumericSuffix('EMP-legacy')).toBe(0);
    });
});
