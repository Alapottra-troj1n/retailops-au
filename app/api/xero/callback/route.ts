import { NextRequest, NextResponse } from 'next/server';
import { getXero, saveXeroTokens, resetXeroInstance } from '@/lib/xero';
import { errorResponse } from '@/lib/api-helpers';
import { createAdminClient } from '@/lib/supabase/admin';

export async function GET(request: NextRequest) {
    const origin = new URL(request.url).origin;

    /**
     * This whole route runs inside the popup opened by the settings page, which
     * is listening for a postMessage from /api/xero/success.
     *
     * Every exit must therefore land on that page. Three of the failure paths
     * used to redirect to /owner/dashboard instead: the popup then showed a
     * second copy of the dashboard, sent no message, and never closed, while the
     * parent window sat there with no error. The `?xero=error` query it passed
     * was read by nothing.
     */
    const fail = (message: string) =>
        NextResponse.redirect(
            `${origin}/api/xero/success?status=error&msg=${encodeURIComponent(message)}`
        );

    try {
        // Read business_id from cookie (set during /auth)
        const businessId = request.cookies.get('xero_business_id')?.value;

        if (!businessId) {
            // Usually means the consent round trip crossed an origin — the
            // cookie is set on the host that served /api/xero/auth, so a
            // redirect URI pointing at a different host arrives without it.
            return fail(
                'Session expired, or the Xero redirect URI points at a different host than the one you started from. Please try again.'
            );
        }

        const { searchParams } = new URL(request.url);
        const code = searchParams.get('code');
        const errorParam = searchParams.get('error');

        // If Xero returned an error (e.g. user denied access)
        if (errorParam) {
            const errorDesc = searchParams.get('error_description') || errorParam;
            resetXeroInstance(); // Clean up since auth failed
            return fail(errorDesc);
        }

        if (!code) {
            resetXeroInstance();
            return fail('Missing authorization code from Xero');
        }

        // Use the SAME singleton that built the consent URL
        const xero = getXero();

        // Exchange the authorization code for tokens
        const tokenSet = await xero.apiCallback(request.url);

        // Fetch connected tenants (organizations)
        const tenants = await xero.updateTenants();

        if (!tenants || tenants.length === 0) {
            resetXeroInstance();
            return fail('No Xero organisation authorised. Please reconnect and select an organisation.');
        }

        const tenantId = tenants[0].tenantId;

        // Save tokens and tenant ID to database in one go
        await saveXeroTokens(businessId, tokenSet, tenantId);


        // Auth cycle complete — reset for next time
        resetXeroInstance();

        // ✅ Redirect to the success page inside the popup
        const response = NextResponse.redirect(`${origin}/api/xero/success`);
        response.cookies.delete('xero_business_id');
        return response;

    } catch (err: any) {
        console.error('Xero callback error:', err?.message || err);
        resetXeroInstance();
        return fail(err?.message || 'Xero connection failed');
    }
}