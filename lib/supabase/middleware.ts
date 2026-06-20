import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getImpersonationFromRequest } from '@/lib/impersonation';

export async function updateSession(request: NextRequest) {
    let supabaseResponse = NextResponse.next({
        request,
    });

    const supabase = createServerClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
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

    const pathname = request.nextUrl.pathname;
    const isRootRoute = pathname === '/';
    const isOwnerRoute = pathname.startsWith('/owner');
    const isManagerRoute = pathname.startsWith('/manager');
    const isSupervisorRoute = pathname.startsWith('/supervisor');
    const isEmployeeRoute = pathname.startsWith('/employee');

    // Map a role to its home dashboard route.
    const dashboardFor = (r?: string) =>
        r === 'owner' ? '/owner/dashboard'
            : r === 'manager' ? '/manager/dashboard'
                : r === 'supervisor' ? '/supervisor/dashboard'
                    : r === 'employee' ? '/employee/dashboard'
                        : '/login';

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

    let resolvedRole = user?.user_metadata?.role;
    let businessId = user?.user_metadata?.business_id;

    if (user && (!resolvedRole || !businessId || !('employee_id' in (user.user_metadata || {})))) {
        // Fetch employee and user records safely (cache miss)
        const empPromise = supabase
            .from('Employee')
            .select('employee_id, business_id, first_name, last_name')
            .eq('user_id', user.id)
            .maybeSingle();

        let userRes = await supabase
            .from('User')
            .select('role, business_id, first_name, last_name, can_order_liquor')
            .eq('user_id', user.id)
            .maybeSingle();

        // Fallback if can_order_liquor column is missing in database
        if (userRes.error && userRes.error.message.includes('can_order_liquor')) {
            userRes = await supabase
                .from('User')
                .select('role, business_id, first_name, last_name')
                .eq('user_id', user.id)
                .maybeSingle();
        }

        const userRecord = userRes.data;
        const { data: employeeRecord } = await empPromise;

        let metadataToSet: any = null;

        if (userRecord) {
            resolvedRole = userRecord.role;
            businessId = userRecord.business_id;
            metadataToSet = {
                role: userRecord.role,
                business_id: userRecord.business_id,
                first_name: userRecord.first_name,
                last_name: userRecord.last_name,
                employee_id: employeeRecord?.employee_id || 'none',
                can_order_liquor: userRecord.can_order_liquor ?? false,
            };
        } else if (employeeRecord) {
            resolvedRole = 'employee';
            businessId = employeeRecord.business_id;
            metadataToSet = {
                role: 'employee',
                business_id: employeeRecord.business_id,
                first_name: employeeRecord.first_name ?? '',
                last_name: employeeRecord.last_name ?? '',
                employee_id: employeeRecord.employee_id,
                can_order_liquor: false,
            };
        }

        // Sync/cache metadata in background for future fast checks
        if (metadataToSet) {
            supabase.auth.updateUser({
                data: metadataToSet
            }).catch(err => {
                console.error('[Middleware] Background metadata update failed:', err);
            });
        }
    }

    // ── Impersonation role override ─────────────────────────────────────────
    // If the owner has started an impersonation session, swap their effective
    // routing role to the target's role so they can navigate that role's pages.
    const impersonationSession = getImpersonationFromRequest(request);
    if (impersonationSession && resolvedRole === 'owner') {
        resolvedRole = impersonationSession.target_role;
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

    // Intercept logged in users visiting the root/landing page
    if (isRootRoute) {
        if (user) {
            return redirectWithCookies(dashboardFor(resolvedRole));
        }
        return supabaseResponse;
    }

    // Protect dashboard routes and enforce role-based access
    if (isOwnerRoute || isManagerRoute || isSupervisorRoute || isEmployeeRoute) {
        if (!user) {
            return redirectWithCookies('/login');
        }

        // Enforce role-based access. Owner may also access manager routes.
        const allowed =
            (isOwnerRoute && resolvedRole === 'owner') ||
            (isManagerRoute && (resolvedRole === 'manager' || resolvedRole === 'owner')) ||
            (isSupervisorRoute && resolvedRole === 'supervisor') ||
            (isEmployeeRoute && resolvedRole === 'employee');

        if (!allowed) {
            return redirectWithCookies(resolvedRole ? dashboardFor(resolvedRole) : '/login');
        }
    }

    return supabaseResponse;
}
