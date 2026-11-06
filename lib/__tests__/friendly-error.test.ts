import { describe, it, expect, vi, afterEach } from 'vitest';
import { toFriendlyError, GENERIC_ERROR } from '../friendly-error';
import { errorResponse } from '../api-helpers';

const shown = (m: unknown, status?: number) => toFriendlyError(m, status).message;

describe('toFriendlyError', () => {
    it('hides the foreign key error staff saw on Sales Entry', () => {
        const raw = 'insert or update on table "ShiftSale" violates foreign key constraint "ShiftSale_reviewed_by_fkey"';
        const out = shown(raw);
        expect(out).not.toMatch(/ShiftSale|fkey|constraint/);
        expect(out).toMatch(/couldn't be saved/i);
    });

    it.each([
        ['duplicate key value violates unique constraint "Employee_email_key"', /already exists/i],
        ['null value in column "start_date" violates not-null constraint', /required information/i],
        ['new row for relation "Shift" violates check constraint "shift_hours_check"', /isn't allowed/i],
        ['invalid input syntax for type uuid: "abc"', /right format/i],
        ['new row violates row-level security policy for table "Roster"', /permission/i],
        ['permission denied for table Employee', /permission/i],
        ['column ShiftSale.image_paths does not exist', /isn't fully set up/i],
        ["Could not find the 'approval_status' column of 'ShiftSale' in the schema cache", /isn't fully set up/i],
        ['JWT expired', /sign in again/i],
        ['canceling statement due to statement timeout', /try again/i],
        ['TypeError: fetch failed', /try again/i],
        ["Cannot read properties of undefined (reading 'id')", /went wrong/i],
    ])('rewrites %s', (raw, expected) => {
        const out = toFriendlyError(raw);
        expect(out.changed).toBe(true);
        expect(out.message).toMatch(expected);
    });

    it.each([
        'Shift not found',
        'An account with this email address already exists. Please sign in instead.',
        'A roster already exists that overlaps with this date range',
        'Missing required fields: first_name, email',
        'Forbidden. Only owners can toggle manager liquor permissions.',
        'Invalid date',
    ])('keeps a message already written for people: %s', (msg) => {
        expect(toFriendlyError(msg)).toEqual({ message: msg, changed: false });
    });

    it('falls back to a generic sentence for empty or bare 500 messages', () => {
        expect(shown('')).toBe(GENERIC_ERROR);
        expect(shown(undefined)).toBe(GENERIC_ERROR);
        expect(shown('Internal server error', 500)).toBe(GENERIC_ERROR);
    });
});

describe('errorResponse', () => {
    afterEach(() => vi.restoreAllMocks());

    it('sends the friendly text and logs the original on the server', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const raw = 'insert or update on table "ShiftSale" violates foreign key constraint "ShiftSale_reviewed_by_fkey"';
        const res = errorResponse(raw, 400);
        const body = await res.json();
        expect(res.status).toBe(400);
        expect(body.success).toBe(false);
        expect(body.error).not.toContain('fkey');
        expect(log).toHaveBeenCalledWith(expect.stringContaining('ShiftSale_reviewed_by_fkey'));
    });

    it('does not log or change a friendly message, and extra data cannot override it', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const res = errorResponse('Shift not found', 404, { error: 'raw', code: 'X' });
        const body = await res.json();
        expect(body.error).toBe('Shift not found');
        expect(body.code).toBe('X');
        expect(log).not.toHaveBeenCalled();
    });
});
