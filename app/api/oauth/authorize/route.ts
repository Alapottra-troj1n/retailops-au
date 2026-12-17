import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { createAuthorizationCode, loadClient, publicOrigin, validateAuthorizeRequest, withParams } from '@/lib/mcp/oauth';
import { OWNER_ONLY_REASON } from '@/lib/mcp/server';

/**
 * POST /api/oauth/authorize: the consent form on /oauth/authorize.
 *
 * Re-validates everything the page checked (the form fields are the
 * browser's to change), requires a same-origin POST from the signed-in owner,
 * then sends the browser back to the client's registered redirect URI with
 * either a one-time code or error=access_denied.
 */
export const dynamic = 'force-dynamic';

function page(message: string, status: number) {
    return new NextResponse(
        `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Can't connect</title>` +
            `<body style="font-family:system-ui;max-width:28rem;margin:4rem auto;padding:0 1rem"><h1>Can't connect</h1><p>${message.replace(/[<>&]/g, '')}</p></body>`,
        { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
}

export async function POST(request: NextRequest) {
    // Same-origin only: a form on another site must not be able to press Allow.
    const origin = publicOrigin(request);
    const sentFrom = request.headers.get('origin');
    const fetchSite = request.headers.get('sec-fetch-site');
    if ((sentFrom && sentFrom !== origin) || (fetchSite && fetchSite !== 'same-origin')) {
        return page('This request did not come from the RetailOps AU consent page.', 403);
    }

    const form = new URLSearchParams(await request.text());
    const params = Object.fromEntries(form.entries());
    const admin = createAdminClient();
    const client = await loadClient(admin, params.client_id);
    const check = validateAuthorizeRequest(params, client);
    if (!check.ok) {
        if (check.redirect) {
            return NextResponse.redirect(withParams(check.redirect_uri, { error: check.error, error_description: check.description, state: check.state }), 303);
        }
        return page(check.message, 400);
    }
    const req = check.request;

    if (params.decision !== 'allow') {
        return NextResponse.redirect(withParams(req.redirect_uri, { error: 'access_denied', error_description: 'The owner cancelled.', state: req.state, iss: origin }), 303);
    }

    const user = await getAuthUser();
    if (!user) return page('Your session ended. Start again from ChatGPT.', 401);
    if ((user.base_role ?? user.role) !== 'owner') return page(OWNER_ONLY_REASON, 403);

    // Allowing is the owner's explicit choice, so it also turns ChatGPT on.
    const { error: enableError } = await admin.from('Business').update({ chatgpt_enabled: true }).eq('business_id', user.business_id);
    if (enableError) {
        console.error('[mcp-oauth] enable chatgpt:', enableError.message);
        return page('ChatGPT could not be turned on. The database may need migration 063.', 500);
    }

    const code = await createAuthorizationCode(admin, req, { user_id: user.user_id, business_id: user.business_id });
    if (!code) return page('Something went wrong. Please try again.', 500);

    return NextResponse.redirect(withParams(req.redirect_uri, { code, state: req.state, iss: origin }), 303);
}
