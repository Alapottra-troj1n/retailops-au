import Stripe from 'stripe';

/**
 * The Stripe client is created on first use, not at import.
 *
 * `next build` imports every route module to collect page data. Constructing
 * the client at module load meant a build without STRIPE_SECRET_KEY (e.g. a
 * Vercel project whose env vars are not set for that environment) crashed with
 * "Neither apiKey nor config.authenticator provided" while collecting
 * /api/checkout. Now the build never needs the key; a request that reaches
 * Stripe without it fails with a clear message instead.
 */
let client: Stripe | null = null;

export function getStripe(): Stripe {
    if (!client) {
        const key = process.env.STRIPE_SECRET_KEY;
        if (!key) {
            throw new Error('STRIPE_SECRET_KEY is not set. Add it to the environment to enable billing.');
        }
        client = new Stripe(key, {
            apiVersion: '2024-04-10' as any, // Bypass TS version mismatch
            appInfo: {
                name: 'RetailOps AU',
                version: '0.1.0',
            },
        });
    }
    return client;
}

/** Same `stripe.checkout.sessions.create(...)` API as before, resolved lazily. */
export const stripe: Stripe = new Proxy({} as Stripe, {
    get(_target, prop) {
        const real = getStripe();
        const value = Reflect.get(real, prop, real);
        return typeof value === 'function' ? value.bind(real) : value;
    },
});
