import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import type { PermissionMap } from '@/types/database';

// ─── Constants ────────────────────────────────────────────────────────────────

export const IMPERSONATION_COOKIE = 'impersonation_session';

/** Max age: 4 hours — owner must actively re-impersonate after this */
const MAX_AGE_SECONDS = 4 * 60 * 60;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ImpersonationSession {
    /** The real logged-in owner's user_id */
    owner_id: string;
    owner_first_name: string;
    owner_last_name: string;
    /** The user/employee being impersonated */
    target_user_id: string;
    target_role: 'manager' | 'supervisor' | 'employee' | 'custom';
    target_first_name: string;
    target_last_name: string;
    /**
     * The target's module matrix, present only when target_role is 'custom'.
     *
     * Carried on the cookie because the edge middleware gates pages against the
     * IMPERSONATOR's metadata, and an owner's metadata has no matrix — without
     * this, impersonating a custom role would deny every page. Safe to put in a
     * cookie the owner already controls: it grants nothing on its own (the API
     * still resolves the matrix from the row via getAuthUser), and every
     * mutation is blocked outright while impersonating.
     */
    target_permissions?: PermissionMap;
    /**
     * The target's URL slug, present only when target_role is 'custom'. Carried
     * for the same reason as target_permissions: the middleware builds the
     * vanity URLs from the IMPERSONATOR's metadata, and an owner has none.
     */
    target_slug?: string;
    /** ISO timestamp when impersonation started */
    started_at: string;
}

// ─── Server-side Cookie Helpers (Route Handlers & Server Components) ──────────

/**
 * Write an impersonation session cookie.
 * Called from the /api/impersonate/start route.
 */
export async function setImpersonationCookie(session: ImpersonationSession): Promise<void> {
    const cookieStore = await cookies();
    cookieStore.set(IMPERSONATION_COOKIE, JSON.stringify(session), {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: MAX_AGE_SECONDS,
        // secure in production
        secure: process.env.NODE_ENV === 'production',
    });
}

/**
 * Read the impersonation session from server-side cookies.
 * Returns null if no valid session exists.
 */
export async function getImpersonationSession(): Promise<ImpersonationSession | null> {
    try {
        const cookieStore = await cookies();
        const raw = cookieStore.get(IMPERSONATION_COOKIE)?.value;
        if (!raw) return null;
        return JSON.parse(raw) as ImpersonationSession;
    } catch {
        return null;
    }
}

/**
 * Clear the impersonation session cookie.
 * Called from the /api/impersonate/stop route.
 */
export async function clearImpersonationCookie(): Promise<void> {
    const cookieStore = await cookies();
    cookieStore.delete(IMPERSONATION_COOKIE);
}

// ─── Middleware Helper (reads from NextRequest) ───────────────────────────────

/**
 * Read the impersonation session from a middleware NextRequest.
 * Used in middleware.ts where `cookies()` is not available.
 */
export function getImpersonationFromRequest(request: NextRequest): ImpersonationSession | null {
    try {
        const raw = request.cookies.get(IMPERSONATION_COOKIE)?.value;
        if (!raw) return null;
        return JSON.parse(raw) as ImpersonationSession;
    } catch {
        return null;
    }
}

// ─── Write Guard ──────────────────────────────────────────────────────────────

/**
 * Assert that no impersonation session is active.
 * Call this at the top of any mutating API route (POST / PUT / PATCH / DELETE).
 *
 * Returns a 403 NextResponse if impersonating; returns null if safe to proceed.
 *
 * Usage:
 *   const blocked = await assertNotImpersonating();
 *   if (blocked) return blocked;
 */
export async function assertNotImpersonating(): Promise<NextResponse | null> {
    const session = await getImpersonationSession();
    if (!session) return null;

    return NextResponse.json(
        {
            success: false,
            error: 'Write actions are not allowed during impersonation. Exit impersonation first.',
        },
        { status: 403 }
    );
}

// ─── Audit Attribution Helper ─────────────────────────────────────────────────

/**
 * Returns the correct `changed_by` string for audit log entries.
 * When impersonating, format is: "<owner_id> (impersonating: <target_id>)".
 * Otherwise returns the plain user_id.
 */
export async function getAuditChangedBy(realUserId: string): Promise<string> {
    const session = await getImpersonationSession();
    if (!session) return realUserId;
    return `${session.owner_id} (impersonating: ${session.target_user_id})`;
}
