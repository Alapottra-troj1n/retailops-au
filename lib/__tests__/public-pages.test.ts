import { describe, it, expect } from 'vitest';
import { isPublicPage } from '../api-client';
import { RESERVED_SLUGS } from '../permissions/modules';

/*
 * 2026-11-06: after logging out, "/" always ended on /login. The root layout's
 * push manager asks /api/auth/me on every page; the 401 handler bounced any
 * signed-out page that was not an auth screen — the landing page included.
 */
describe('isPublicPage', () => {
    it.each(['/', '/login', '/login?returnTo=x'.split('?')[0], '/register', '/forgot-password', '/reset-password', '/pricing'])(
        '%s is public: a 401 there does not bounce to /login',
        (p) => expect(isPublicPage(p)).toBe(true),
    );

    it.each(['/owner/dashboard', '/employee/shifts', '/profile', '/app', '/loginx', '/pricing-admin'])(
        '%s is not',
        (p) => expect(isPublicPage(p)).toBe(false),
    );
});

describe('the installed app start page', () => {
    it('reserves /app so no custom role can take it as its address', () => {
        expect(RESERVED_SLUGS.has('app')).toBe(true);
    });
});
