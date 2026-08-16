import { NextRequest } from 'next/server';

function normalise(url: string) {
  const withProtocol = url.startsWith('http') ? url : `https://${url}`;
  return withProtocol.replace(/\/$/, '');
}

/**
 * The canonical, trusted base URL for this deployment.
 *
 * Every Supabase auth email (invite, magic link, password recovery) carries a
 * `redirect_to` built from this value, and Supabase only honours a `redirect_to`
 * that appears in the project's Redirect URL allow-list — otherwise it silently
 * falls back to the dashboard Site URL and the link lands on the wrong app.
 *
 * So this MUST resolve to a single fixed origin per deployment, not to whatever
 * `Host` header happened to arrive. Set NEXT_PUBLIC_SITE_URL to the deployed
 * origin and add `<origin>/reset-password` and `<origin>/onboarding` to the
 * Supabase allow-list.
 */
export function getConfiguredSiteUrl(): string | null {
  const configured = process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_VERCEL_URL;
  return configured ? normalise(configured) : null;
}

/**
 * Gets the base URL for the application.
 *
 * NEXT_PUBLIC_SITE_URL wins. The request is only a fallback for local/preview
 * deployments where the env var has not been set — it is derived from the `Host`
 * header, which is client-controlled and produces a different origin for every
 * preview URL and custom domain.
 */
export function getSiteUrl(request?: NextRequest) {
  const configured = getConfiguredSiteUrl();

  // Local development keeps using the request origin — see getPublicSiteUrl().
  if (request) {
    try {
      const hostname = request.nextUrl.hostname;
      if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
        return normalise(`${request.nextUrl.protocol}//${request.nextUrl.host}`);
      }
    } catch {
      // nextUrl unavailable — fall through to the configured value
    }
  }

  if (configured) {
    if (process.env.NODE_ENV !== 'production' && request) {
      try {
        const fromRequest = normalise(`${request.nextUrl.protocol}//${request.nextUrl.host}`);
        if (fromRequest !== configured) {
          console.warn(
            `[getSiteUrl] Request origin ${fromRequest} does not match NEXT_PUBLIC_SITE_URL ${configured}. ` +
            `Auth emails will link to ${configured}.`
          );
        }
      } catch {
        // nextUrl unavailable — nothing to compare against
      }
    }
    return configured;
  }

  if (request) {
    try {
      const protocol = request.nextUrl.protocol;
      const host = request.nextUrl.host; // includes port if any
      return normalise(`${protocol}//${host}`);
    } catch (e) {
      console.warn('Failed to derive site URL from request:', e);
    }
  }

  return 'http://localhost:3000';
}

/**
 * Browser-side counterpart of {@link getSiteUrl}, for building `redirectTo`
 * values from client components.
 *
 * Local development keeps using the current origin: `localhost` is never the
 * deployed origin, and Supabase allow-lists it separately, so pinning dev to the
 * production NEXT_PUBLIC_SITE_URL would send every locally-requested reset link
 * to production. Everywhere else the configured origin wins.
 */
export function getPublicSiteUrl(): string {
  if (typeof window !== 'undefined') {
    const { hostname, origin } = window.location;
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') {
      return normalise(origin);
    }
  }

  const configured = getConfiguredSiteUrl();
  if (configured) return configured;
  if (typeof window !== 'undefined') return normalise(window.location.origin);
  return 'http://localhost:3000';
}
