import type { NextConfig } from "next";

/**
 * BUILDS RUN ON WEBPACK, NOT TURBOPACK — see `build` in package.json.
 *
 * `next build` (Turbopack, the Next 16 default) fails intermittently during
 * static generation with:
 *
 *   Invariant: Expected workUnitAsyncStorage to have a store.
 *   This is a bug in Next.js.
 *   Export encountered an error on /owner/order-guide/import/page
 *
 * Measured on 16.1.6: roughly two runs in three failed, the same command with
 * no code change in between. Building the implicated page on its own with
 * `--debug-build-paths` passed every time, so it is not that page — it is a
 * race in parallel prerendering (static generation runs 11 workers).
 *
 * Next.js reports it as its own bug (error 696), and it is filed against
 * Turbopack builds specifically:
 *   https://github.com/vercel/next.js/discussions/86978
 *   https://github.com/vercel/next.js/issues/87719
 *
 * `--webpack` avoids that code path entirely. Dev still uses Turbopack, so the
 * fast refresh loop is unaffected.
 *
 * TO REVERT: drop `--webpack` once this is fixed upstream (installed 16.1.6,
 * latest at time of writing 16.3.1) and confirm several consecutive green
 * builds — a single pass proves nothing against a ~1-in-3 flake.
 */
const nextConfig: NextConfig = {
  // Compress all HTTP responses (gzip/brotli) — reduces payload size significantly
  compress: true,

  // React strict mode — catches double-render bugs and deprecated APIs early
  // Disabled: breaks @dnd-kit drag-and-drop in development due to component remounts
  reactStrictMode: false,

  // Image optimisation — serve modern formats to supported browsers
  images: {
    formats: ['image/avif', 'image/webp'],
  },

  // Compiler options — remove console.log in production builds
  compiler: {
    removeConsole: process.env.NODE_ENV === 'production'
      ? { exclude: ['error', 'warn'] }
      : false,
  },

  /**
   * The three compliance pages were merged into one tabbed route at
   * /{role}/compliance. These redirects are NOT optional cleanup:
   *
   *   lib/compliance-engine.ts writes `link_url: '/manager/compliance-approvals'`
   *   into the Notification table, so rows ALREADY IN THE DATABASE point at the
   *   old path. components/ui/notification-bell.tsx and lib/notifications.ts
   *   rewrite only the role prefix at click time, leaving the rest of the path
   *   intact — so without these, every historic compliance notification 404s.
   *
   * permanent: false (307) deliberately. A 308 is cached by the browser
   * indefinitely, which makes it painful to undo if these paths are ever
   * reinstated.
   */
  /**
   * OAuth discovery for the ChatGPT connector (lib/mcp, migration 063).
   * ChatGPT looks for these exact /.well-known paths; the handlers live under
   * /api/oauth. The path-suffixed forms (RFC 8414 / RFC 9728) are served too.
   */
  async rewrites() {
    return [
      { source: '/.well-known/oauth-protected-resource', destination: '/api/oauth/protected-resource' },
      { source: '/.well-known/oauth-protected-resource/:path*', destination: '/api/oauth/protected-resource' },
      { source: '/.well-known/oauth-authorization-server', destination: '/api/oauth/metadata' },
      { source: '/.well-known/oauth-authorization-server/:path*', destination: '/api/oauth/metadata' },
      { source: '/.well-known/openid-configuration', destination: '/api/oauth/metadata' },
    ];
  },

  async redirects() {
    const roles = ['owner', 'manager'];
    const moved: Record<string, string> = {
      'compliance-templates': 'logs',
      'compliance-approvals': 'approvals',
      'compliance-reports': 'reports',
    };

    return roles.flatMap((role) => [
      ...Object.entries(moved).map(([oldSegment, tab]) => ({
        source: `/${role}/${oldSegment}`,
        destination: `/${role}/compliance?tab=${tab}`,
        permanent: false,
      })),
      // Only compliance-templates had children (/create, /:id/edit); the other
      // two were leaf routes, so they get no wildcard rule.
      {
        source: `/${role}/compliance-templates/:path+`,
        destination: `/${role}/compliance/templates/:path+`,
        permanent: false,
      },
    ]);
  },
};

export default nextConfig;
