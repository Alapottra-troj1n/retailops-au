import { NextResponse } from 'next/server';
import { toFriendlyError } from './friendly-error';

// Helper to create consistent API responses
export function successResponse<T>(data: T, message?: string, status = 200) {
    return NextResponse.json(
        { success: true, data, message },
        { status }
    );
}

/**
 * Error reply for the client. Database / code messages are swapped for plain
 * text people can act on (lib/friendly-error.ts); the original is logged here
 * so it is still visible in the server logs.
 */
export function errorResponse(error: string, status = 400, data?: any) {
    const friendly = toFriendlyError(error, status);
    if (friendly.changed) {
        console.error(`[api ${status}] ${typeof error === 'string' ? error : String(error)}`);
    }
    return NextResponse.json(
        { success: false, ...data, error: friendly.message },
        { status }
    );
}

// Helper to validate required fields
export function validateRequiredFields(
    body: Record<string, unknown>,
    fields: string[]
): string | null {
    const missing = fields.filter(
        (field) => body[field] === undefined || body[field] === null || body[field] === ''
    );
    if (missing.length > 0) {
        return `Missing required fields: ${missing.join(', ')}`;
    }
    return null;
}
