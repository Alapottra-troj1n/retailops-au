import { createServerClient } from '@supabase/ssr';
import { singleFlightFetch } from '@/lib/supabase/single-flight-refresh';
import { readAuthClaims } from '@/lib/auth-claims';
import { NextResponse, type NextRequest } from 'next/server';
import { getImpersonationFromRequest } from '@/lib/impersonation';
import {
    matchedPathFor,
    moduleForPath,
    grantedModules,
    hasAccess,
    primaryPathFor,
    slugPathFor,
    resolveSlugPath,
    canHoldCustomRoles,
    isAddOnBaseRole,
} from '@/lib/permissions/modules';
import { resolveRoleClaims, EMPTY_ROLE_CLAIMS } from '@/lib/permissions/resolve-roles';
import type { PermissionMap } from '@/types/database';

export async function updateSession(request: NextRequest) {
    const pathname = request.nextUrl.pathname;

    // ── API requests refresh nothing here ───────────────────────────────────
    // Every /api/* route authenticates itself through getAuthUser(), and the
    // role gating further down only ever matched page prefixes (/owner,
    // /manager, /supervisor, /employee) — an /api path matches none of them. So
    // the getUser() below bought an API request no authorisation it did not
    // already have, and cost it a second, independent Supabase client.
    //
    // That second client is what logged people out. getUser() refreshes the
    // session when the access token has expired, and the two clients share no
    // lock, so one request produced two /token exchanges of the SAME refresh
    // token. A page that fires four API calls at once produced eight. Supabase
    // rotates the refresh token on every exchange, so the replays tripped reuse
    // detection, the whole token family was revoked, and the next request found
    // no session at all and bounced a signed-in user to /login. Page
    // navigations still refresh through this function, which is the one place
    // that should.
    //
    // The impersonation write guard is the only thing the middleware did for
    // API routes that the routes do not do themselves, so it stays here. It
    // reads a cookie and needs no auth call.
    if (pathname.startsWith('/api/')) {
        if (getImpersonationFromRequest(request)) {
            const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method);
            const isAllowedPath =
                pathname === '/api/impersonate/stop' || pathname === '/api/auth/logout';

            if (isMutation && !isAllowedPath) {
                return NextResponse.json(
                    {
                        success: false,
                        error: 'Write actions are not allowed during impersonation. Exit impersonation first.',
                    },
                    { status: 403 }
                );
            }
        }
        return NextResponse.next({ request });
    }

    let supabaseResponse = NextResponse.next({
        request,
    });

    const supabase = createServerClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
            // A navigation and an in-flight API call can want the same refresh
            // at the same moment; sharing the exchange keeps that from
            // rotating the token twice.
            global: { fetch: singleFlightFetch() },
            cookies: {
                getAll() {
                    return request.cookies.getAll();
                },
                setAll(cookiesToSet) {
                    cookiesToSet.forEach(({ name, value }) =>
                        request.cookies.set(name, value)
                    );
                    supabaseResponse = NextResponse.next({
                        request,
                    });
                    cookiesToSet.forEach(({ name, value, options }) =>
                        supabaseResponse.cookies.set(name, value, options)
                    );
                },
            },
        }
    );

    // Refresh the auth session
    const { data: { user } } = await supabase.auth.getUser();

    const isRootRoute = pathname === '/';
    const isOwnerRoute = pathname.startsWith('/owner');
    const isManagerRoute = pathname.startsWith('/manager');
    const isSupervisorRoute = pathname.startsWith('/supervisor');
    const isEmployeeRoute = pathname.startsWith('/employee');

    // Map a role to its home dashboard route.
    //
    // A custom role may not have been granted `dashboard`, so its landing page
    // is its first granted module instead — otherwise every denied navigation
    // would redirect to a page that is itself denied, and the browser would
    // follow that loop until it gave up.
    const dashboardFor = (r?: string, perms?: PermissionMap) => {
        if (r === 'owner') return '/owner/dashboard';
        if (r === 'manager') return '/manager/dashboard';
        if (r === 'supervisor') return '/supervisor/dashboard';
        if (r === 'employee') return '/employee/dashboard';
        if (r === 'custom') {
            const [first] = grantedModules(perms);
            // Nothing granted — or the matrix has not resolved. Send them to
            // /profile, which any authenticated user can open.
            //
            // This used to return '/login', which is a trap: the user IS signed
            // in, so bouncing them to the login form makes a successful sign-in
            // look like a failed one, and any later navigation bounces straight
            // back. Never route an authenticated user to /login from here.
            if (!first) return '/profile';
            // Prefer the role's own address. Falls back to the canonical path on
            // a pre-028 row where no slug has been stored yet.
            return resolvedSlug ? slugPathFor(resolvedSlug, first) : primaryPathFor(first);
        }
        return '/login';
    };

    // Helper to perform redirects while ensuring updated session cookies are preserved
    const redirectWithCookies = (destination: string) => {
        const redirectResponse = NextResponse.redirect(new URL(destination, request.url));
        supabaseResponse.cookies.getAll().forEach((cookie) => {
            redirectResponse.cookies.set(cookie.name, cookie.value, {
                path: cookie.path,
                domain: cookie.domain,
                maxAge: cookie.maxAge,
                expires: cookie.expires,
                secure: cookie.secure,
                httpOnly: cookie.httpOnly,
                sameSite: cookie.sameSite,
            });
        });
        return redirectResponse;
    };

    /*
      Authorisation claims, app_metadata authoritative — see lib/auth-claims.ts.
      Read straight off user_metadata, these decided the page gate from a blob
      the user can rewrite themselves.
    */
    const claims = readAuthClaims(user);
    let resolvedRole = claims.role;
    let businessId = claims.business_id;
    let resolvedPermissions: PermissionMap | undefined = claims.permissions ?? undefined;
    let resolvedSlug: string | undefined = claims.role_slug ?? undefined;

    // Mirrors the same clause in lib/auth.ts getAuthUser(): a custom role whose
    // matrix is not in the metadata yet must NOT be served from cache, or it is
    // gated against undefined and denied every page it was granted. Other
    // writers touch this metadata without the matrix — /api/auth/login merges
    // only `role`.
    // `role_slug` is checked by KEY PRESENCE, not truthiness: a role whose slug
    // is genuinely null writes role_slug: null, and demanding a value would then
    // re-read the row on every single request forever.
    // `custom_role_ids` (migration 038) likewise: a manager, supervisor or
    // employee may now hold add-on roles, so their blob must carry the role
    // claims too before it can be trusted. Mirrors claimsHaveRoles() in
    // lib/auth.ts, which this edge file cannot import.
    const metaHasMatrix =
        !canHoldCustomRoles(resolvedRole) ||
        ('permissions' in claims && 'role_slug' in claims && 'custom_role_ids' in claims);

    if (user && (!resolvedRole || !businessId || !('employee_id' in claims) || !metaHasMatrix)) {
        // Fetch employee and user records safely (cache miss)
        const empPromise = supabase
            .from('Employee')
            .select('employee_id, business_id, first_name, last_name')
            .eq('user_id', user.id)
            .maybeSingle();

        // Same column ladder as selectUserRow() in lib/auth.ts, inlined because
        // this file runs on the edge and must not pull in next/cache or the
        // service-role client. `can_order_liquor` is missing in some databases
        // and `custom_role_id` in any not yet on migration 027; selecting a
        // missing column fails the whole select, and a null userRecord silently
        // demotes the person to 'employee'.
        let userRes = await supabase
            .from('User')
            .select('role, business_id, first_name, last_name, can_order_liquor, custom_role_id')
            .eq('user_id', user.id)
            .maybeSingle();

        if (userRes.error && /can_order_liquor|custom_role_id/.test(userRes.error.message || '')) {
            userRes = await supabase
                .from('User')
                .select('role, business_id, first_name, last_name, can_order_liquor')
                .eq('user_id', user.id)
                .maybeSingle();
        }
        if (userRes.error && /can_order_liquor|custom_role_id/.test(userRes.error.message || '')) {
            userRes = await supabase
                .from('User')
                .select('role, business_id, first_name, last_name')
                .eq('user_id', user.id)
                .maybeSingle();
        }

        const userRecord: any = userRes.data;
        const { data: employeeRecord } = await empPromise;

        let metadataToSet: any = null;

        if (userRecord) {
            resolvedRole = userRecord.role;
            businessId = userRecord.business_id;

            // Every custom role held, merged — the same resolver lib/auth.ts
            // uses, so the page gate and the API can never disagree. Deleted,
            // deactivated or cross-business roles drop out; a 'custom' user
            // left with none gets {} and loses access rather than bypassing it.
            const roleClaims = await resolveRoleClaims(supabase, {
                user_id: user.id,
                role: userRecord.role,
                business_id: userRecord.business_id,
                custom_role_id: userRecord.custom_role_id,
            });

            resolvedPermissions = roleClaims.permissions ?? undefined;
            resolvedSlug = roleClaims.role_slug ?? undefined;

            metadataToSet = {
                role: userRecord.role,
                business_id: userRecord.business_id,
                first_name: userRecord.first_name,
                last_name: userRecord.last_name,
                employee_id: employeeRecord?.employee_id || 'none',
                can_order_liquor: userRecord.can_order_liquor ?? false,
                ...roleClaims,
            };
        } else if (employeeRecord) {
            resolvedRole = 'employee';
            businessId = employeeRecord.business_id;
            resolvedPermissions = undefined;
            metadataToSet = {
                role: 'employee',
                business_id: employeeRecord.business_id,
                first_name: employeeRecord.first_name ?? '',
                last_name: employeeRecord.last_name ?? '',
                employee_id: employeeRecord.employee_id,
                can_order_liquor: false,
                ...EMPTY_ROLE_CLAIMS,
            };
        }

        // Cache the metadata so later requests take the fast path above.
        //
        // AWAITED, not fired and forgotten. updateUser() runs through the same
        // session as everything else here, so it can rotate the refresh token —
        // and when it was left un-awaited it resolved AFTER this function had
        // already returned its response. Its setAll() then wrote the rotated
        // token into a NextResponse nobody would ever send. The browser kept the
        // token the server had just revoked, and the next request it made came
        // back `refresh_token_not_found` and dumped the user on /login.
        //
        // Awaiting costs one round-trip on a cache miss only, and the miss is
        // what writes the cache that stops it happening again.
        if (metadataToSet) {
            const { error: metadataError } = await supabase.auth.updateUser({
                data: metadataToSet
            });
            if (metadataError) {
                console.error('[Middleware] Metadata update failed:', metadataError.message);
            }
        }
    }

    // ── Impersonation role override ─────────────────────────────────────────
    // If the owner has started an impersonation session, swap their effective
    // routing role to the target's role so they can navigate that role's pages.
    const impersonationSession = getImpersonationFromRequest(request);
    if (impersonationSession && resolvedRole === 'owner') {
        resolvedRole = impersonationSession.target_role;
        // The owner's own metadata carries no matrix, so a custom target would
        // otherwise be gated against undefined and denied everything. The cookie
        // carries the target's matrix; getAuthUser() resolves it from the row.
        resolvedPermissions = impersonationSession.target_permissions;
        resolvedSlug = impersonationSession.target_slug;
    }
    // ── End impersonation override ──────────────────────────────────────────

    // ── Impersonation write guard ────────────────────────────────────────────
    // Block all mutating requests (POST, PUT, PATCH, DELETE) when impersonating,
    // except for stopping impersonation or logging out.
    if (impersonationSession) {
        const method = request.method;
        const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
        const isAllowedPath = 
            pathname === '/api/impersonate/stop' || 
            pathname === '/api/auth/logout';
            
        if (isMutation && !isAllowedPath) {
            return NextResponse.json(
                {
                    success: false,
                    error: 'Write actions are not allowed during impersonation. Exit impersonation first.',
                },
                { status: 403 }
            );
        }
    }
    // ── End Impersonation write guard ────────────────────────────────────────

    // The installed app's start page (manifest start_url). The app never shows
    // the marketing landing page: straight to the dashboard, or to sign in.
    if (pathname === '/app') {
        return redirectWithCookies(user ? dashboardFor(resolvedRole, resolvedPermissions) : '/login');
    }

    // Intercept logged in users visiting the root/landing page
    if (isRootRoute) {
        if (user) {
            return redirectWithCookies(dashboardFor(resolvedRole, resolvedPermissions));
        }
        return supabaseResponse;
    }

    // ── Custom-role vanity URLs ─────────────────────────────────────────────
    // A custom role browses under its OWN name — /business-developer/sales, not
    // /owner/sales, which reads as a lie to anyone who is not an owner.
    //
    // No pages are duplicated. This rewrites the slug URL onto the canonical
    // path, so the address bar shows one thing and Next renders the other. The
    // matching condition is deliberately tight — the first segment must equal
    // THIS user's own slug — so nothing else in the app can be shadowed by it.
    if (user && resolvedRole === 'custom' && resolvedSlug) {
        const resolved = resolveSlugPath(resolvedSlug, pathname);

        if (resolved) {
            // Same read-level check the canonical path gets below: navigating to
            // a page is a GET, and writes are gated by requirePermission() on the
            // API, which is the boundary that actually matters.
            if (!hasAccess(resolvedPermissions, resolved.module, 'read')) {
                return redirectWithCookies(dashboardFor(resolvedRole, resolvedPermissions));
            }

            const rewriteUrl = request.nextUrl.clone();
            rewriteUrl.pathname = resolved.canonicalPath;

            const rewritten = NextResponse.rewrite(rewriteUrl, { request });
            supabaseResponse.cookies.getAll().forEach((cookie) => {
                rewritten.cookies.set(cookie.name, cookie.value, {
                    path: cookie.path,
                    domain: cookie.domain,
                    maxAge: cookie.maxAge,
                    expires: cookie.expires,
                    secure: cookie.secure,
                    httpOnly: cookie.httpOnly,
                    sameSite: cookie.sameSite,
                });
            });
            return rewritten;
        }

        // Reached a canonical URL directly — a stray /owner/... or /manager/...
        // link inside a page, or an old bookmark. Bounce it to the pretty
        // address so the bar never flips back mid-session. Redirect rather than
        // rewrite: the whole point is that the URL changes.
        if (isOwnerRoute || isManagerRoute) {
            const mod = moduleForPath(pathname);
            if (mod && hasAccess(resolvedPermissions, mod, 'read')) {
                // Carry any deeper segments across: /owner/orders/abc-123 keeps
                // its id when it becomes /business-developer/orders/abc-123.
                //
                // Sliced by the path the visitor ACTUALLY matched, not by
                // `primaryPathFor`. That returns `paths[0]` — `/manager/orders`
                // — so an owner-prefixed deep link failed the startsWith, the
                // tail came out empty, and the category id was dropped on the
                // floor. Every "Go to Orders" link from a shift is such a link,
                // which is why a custom role landed on the orders dashboard
                // instead of the category they asked for.
                const matched = matchedPathFor(mod, pathname);
                const tail = matched ? pathname.slice(matched.length) : '';
                return redirectWithCookies(
                    slugPathFor(resolvedSlug, mod) + tail + request.nextUrl.search
                );
            }
        }
    }
    // ── End custom-role vanity URLs ─────────────────────────────────────────

    // Protect dashboard routes and enforce role-based access
    if (isOwnerRoute || isManagerRoute || isSupervisorRoute || isEmployeeRoute) {
        if (!user) {
            return redirectWithCookies('/login');
        }

        // Enforce role-based access. Owner may also access manager routes.
        let allowed =
            (isOwnerRoute && resolvedRole === 'owner') ||
            (isManagerRoute && (resolvedRole === 'manager' || resolvedRole === 'owner')) ||
            (isSupervisorRoute && resolvedRole === 'supervisor') ||
            (isEmployeeRoute && resolvedRole === 'employee');

        // ── Custom roles ─────────────────────────────────────────────────────
        // For an owner-defined role the URL prefix is no longer the boundary —
        // the module matrix is. A custom role reuses the existing /manager,
        // /owner and /employee pages, so which of those it may open is decided
        // per module rather than per prefix.
        //
        // Read level only: navigating to a page is a GET. Whether they may
        // change anything once there is enforced by requirePermission() on the
        // API routes, which is the real write boundary — the page gate would be
        // trivially bypassed by calling the API directly.
        //
        // The same test opens an add-on page for a manager, supervisor or
        // employee who also holds custom roles (migration 038): Staff + "Head
        // Chef" may open /manager/roster. It only ever ADDS pages — their own
        // prefix was already allowed above — and a built-in user with no add-ons
        // has no matrix, so hasAccess() is false and nothing changes for them.
        if (!allowed && (resolvedRole === 'custom' || isAddOnBaseRole(resolvedRole))) {
            const mod = moduleForPath(pathname);
            // An unregistered path denies. A page nobody has assigned a module
            // to is one whose permissions nobody has decided, and defaulting
            // those open is how a payroll screen leaks.
            allowed = !!mod && hasAccess(resolvedPermissions, mod, 'read');
        }

        if (!allowed) {
            return redirectWithCookies(
                resolvedRole ? dashboardFor(resolvedRole, resolvedPermissions) : '/login'
            );
        }
    }

    return supabaseResponse;
}
