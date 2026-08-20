import { XeroClient, TokenSet } from 'xero-node';
import { createAdminClient } from '@/lib/supabase/admin';

// Fixed state value — must be same for auth and callback
const XERO_STATE = 'xero-auth-state';

/**
 * The rate types an owner maps to Xero earnings rates (see XeroEarningsMapping,
 * migration 013). These are the `Rate_types` enum labels verbatim — note
 * 'public Holiday' is genuinely spelled that way in the database.
 *
 * NO 'overtime' ENTRY, deliberately. `TimeSheet.overtime_hours` is
 * `actual - rostered`, a SUBSET of `actual_hours` that the engine already prices
 * at ordinary rates. Offering it as a mappable type is what let sync-payroll
 * push it as a second Xero line and pay those hours twice.
 *
 * Migration 013's CHECK constraint still permits 'overtime'. A permissive
 * constraint is harmless: the PUT in payroll-settings validates against THIS
 * list, so nothing can be stored under it.
 *
 * Lives here rather than in the route, because a Next.js route file may only
 * export route handlers.
 */
export const MAPPABLE_RATE_TYPES = [
    'weekday',
    'saturday',
    'sunday',
    'public Holiday',
] as const;

export type MappableRateType = (typeof MAPPABLE_RATE_TYPES)[number];

/**
 * ⚠️ CHANGING THIS LIST INVALIDATES EVERY EXISTING CONNECTION.
 *
 * A refresh token only carries the scopes it was granted. Adding the payroll
 * scopes means every already-connected business must go through the Xero consent
 * screen again — an existing token will keep working for accounting calls and
 * return 403 on every payroll call, which reads like a broken integration rather
 * than a missing consent. `XeroConfig` rows for businesses connected before this
 * change should be treated as needing reconnection.
 *
 * The payroll scopes are what let this app delegate PAYG, superannuation and STP
 * to Xero Payroll instead of computing them here.
 */
const XERO_SCOPES: string[] = [
    'openid',
    'profile',
    'email',
    'offline_access',
    'accounting.settings',
    'accounting.contacts',
    // Payroll AU — employees, timesheets and pay runs.
    'payroll.employees',
    'payroll.timesheets',
    'payroll.payruns',
    'payroll.settings',
];


/**
 * The one path that can receive the Xero callback — it is where
 * app/api/xero/callback/route.ts lives.
 *
 * XERO_REDIRECT_URI has been wrong three times: pointing at a stale Vercel host,
 * and twice at `/api/auth/xero/callback`, which does not exist. Each time the
 * consent flow ran to completion and only failed at the very end, on a 404 whose
 * "Go to Dashboard" button made it look like a redirect bug. Checking the value
 * up front turns a twenty-second round trip into an immediate, specific error.
 */
const XERO_CALLBACK_PATH = '/api/xero/callback';

// Singleton instance
let xeroInstance: XeroClient | null = null;

export function getXero(): XeroClient {
    if (!xeroInstance) {
        const clientId = (process.env.XERO_CLIENT_ID || '').trim();
        const clientSecret = (process.env.XERO_CLIENT_SECRET || '').trim();
        const redirectUri = (process.env.XERO_REDIRECT_URI || '').trim();

        if (!clientId || !clientSecret || !redirectUri) {
            throw new Error('Xero configuration missing in .env.local');
        }

        let parsedRedirect: URL;
        try {
            parsedRedirect = new URL(redirectUri);
        } catch {
            throw new Error(
                `XERO_REDIRECT_URI is not a valid URL: "${redirectUri}". ` +
                `Expected something like http://localhost:3000${XERO_CALLBACK_PATH}`
            );
        }

        if (parsedRedirect.pathname.replace(/\/$/, '') !== XERO_CALLBACK_PATH) {
            throw new Error(
                `XERO_REDIRECT_URI points at "${parsedRedirect.pathname}", but the callback route is ` +
                `"${XERO_CALLBACK_PATH}". Xero would send the authorisation code to a page that does not ` +
                `exist and you would get a 404. Set it to "${parsedRedirect.origin}${XERO_CALLBACK_PATH}" ` +
                `and register that exact URL in your Xero app.`
            );
        }

        xeroInstance = new XeroClient({
            clientId,
            clientSecret,
            redirectUris: [redirectUri],
            scopes: XERO_SCOPES,
            state: XERO_STATE,
        });
    }
    return xeroInstance;
}

export function resetXeroInstance() {
    xeroInstance = null;
}

export async function getXeroClient(businessId: string) {
    const supabase = createAdminClient();

    const { data: config, error } = await supabase
        .from('XeroConfig')
        .select('*')
        .eq('business_id', businessId)
        .single();

    if (error || !config) {
        throw new Error('Xero not connected for this business');
    }

    const tokenSet = new TokenSet({
        access_token: config.access_token,
        refresh_token: config.refresh_token,
        id_token: '',
        expires_at: Math.floor(new Date(config.token_expires_at).getTime() / 1000),
        token_type: 'Bearer',
        scope: XERO_SCOPES.join(' '),
    });

    const xero = getXero();
    xero.setTokenSet(tokenSet);

    const now = Math.floor(Date.now() / 1000);
    // Refresh if expiring in less than 5 minutes
    if (tokenSet.expires_at! < now + 300) {
        const clientId = (process.env.XERO_CLIENT_ID || '').trim();
        const clientSecret = (process.env.XERO_CLIENT_SECRET || '').trim();
        const newTokenSet = await xero.refreshWithRefreshToken(clientId, clientSecret, config.refresh_token);
        await saveXeroTokens(businessId, newTokenSet, config.tenant_id);
        xero.setTokenSet(newTokenSet);
    }


    return xero;
}

export async function saveXeroTokens(businessId: string, tokenSet: TokenSet, tenantId: string) {
    const supabase = createAdminClient();

    const configData: any = {
        business_id: businessId,
        tenant_id: tenantId,
        access_token: tokenSet.access_token!,
        refresh_token: tokenSet.refresh_token!,
        token_expires_at: new Date(tokenSet.expires_at! * 1000).toISOString(),
        updated_at: new Date().toISOString(),
    };

    const { data: existing } = await supabase
        .from('XeroConfig')
        .select('created_at')
        .eq('business_id', businessId)
        .single();

    if (!existing) {
        configData.created_at = new Date().toISOString();
    }

    const { error } = await supabase
        .from('XeroConfig')
        .upsert(configData, { onConflict: 'business_id' });

    if (error) throw new Error('Failed to save Xero credentials: ' + error.message);
}


export async function disconnectXero(businessId: string) {
    const supabase = createAdminClient();
    const { error } = await supabase
        .from('XeroConfig')
        .delete()
        .eq('business_id', businessId);
    if (error) throw error;
    resetXeroInstance();
}