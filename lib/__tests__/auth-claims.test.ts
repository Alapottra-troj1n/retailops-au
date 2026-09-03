import { describe, it, expect } from 'vitest';
import { readAuthClaims, authClaimsUpdate } from '@/lib/auth-claims';

describe('readAuthClaims', () => {
    it('prefers app_metadata over user_metadata for a claim both carry', () => {
        const claims = readAuthClaims({
            app_metadata: { role: 'employee', business_id: 'biz-a' },
            user_metadata: { role: 'owner', business_id: 'biz-a' },
        });

        expect(claims.role).toBe('employee');
    });

    it('falls back to user_metadata wholesale for a session with no app_metadata role', () => {
        // A token minted before migration 029 backfilled app_metadata.
        const claims = readAuthClaims({
            app_metadata: { provider: 'email' },
            user_metadata: { role: 'manager', business_id: 'biz-a', employee_id: 'BVL0003' },
        });

        expect(claims).toMatchObject({ role: 'manager', business_id: 'biz-a', employee_id: 'BVL0003' });
    });

    it('does NOT fill an access claim missing from app_metadata out of user_metadata once app_metadata has a role', () => {
        // The mix that granted an invitee owner access: a stale owner claim in
        // app_metadata (left by a failed business registration) plus the
        // business_id and employee_id the middleware had cached in
        // user_metadata for the Employee row they were later invited under.
        const claims = readAuthClaims({
            app_metadata: { role: 'owner', first_name: 'Sam', last_name: 'Doe' },
            user_metadata: { role: 'employee', business_id: 'biz-b', employee_id: 'BVL0002', can_order_liquor: true },
        });

        expect(claims.role).toBe('owner');
        expect(claims.business_id).toBeUndefined();
        expect('employee_id' in claims).toBe(false);
        expect('can_order_liquor' in claims).toBe(false);
    });

    it('still carries names, status and provider keys from user_metadata', () => {
        const claims = readAuthClaims({
            app_metadata: { role: 'owner', business_id: 'biz-a', provider: 'email' },
            user_metadata: { first_name: 'Sam', last_name: 'Doe', status: 'inactive' },
        });

        expect(claims).toMatchObject({
            role: 'owner', business_id: 'biz-a', provider: 'email',
            first_name: 'Sam', last_name: 'Doe', status: 'inactive',
        });
    });

    it('returns nothing for no user', () => {
        expect(readAuthClaims(null)).toEqual({});
    });
});

describe('authClaimsUpdate', () => {
    it('writes the same claims into both blobs, merged over what each already holds', () => {
        const payload = authClaimsUpdate(
            { role: 'employee', business_id: 'biz-b' },
            {
                app_metadata: { role: 'owner', provider: 'email' },
                user_metadata: { role: 'owner', theme: 'dark' },
            }
        );

        expect(payload.app_metadata).toEqual({ role: 'employee', business_id: 'biz-b', provider: 'email' });
        expect(payload.user_metadata).toEqual({ role: 'employee', business_id: 'biz-b', theme: 'dark' });
    });
});
