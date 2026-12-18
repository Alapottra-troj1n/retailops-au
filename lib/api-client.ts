import axios, { AxiosError, AxiosResponse, AxiosRequestConfig } from "axios";
import { ApiResponse } from "@/types/database";
import { createClient } from "@/lib/supabase/client";


const BASE_URL = "/api";

/**
 * Singleton Axios Instance
 * Pre-configured with base URL and common headers.
 */
const axiosInstance = axios.create({
    baseURL: BASE_URL,
    headers: {
        "Content-Type": "application/json",
    },
    withCredentials: true, // Required for cross-origin cookie handling if applicable
});

/**
 * Tell the server which page this request comes from.
 *
 * A Staff member or supervisor who also holds a custom role reaches the same
 * endpoint from two pages — /employee/timesheets (their own hours) and
 * /manager/timesheets (the team's, through the add-on). requirePermission()
 * uses the page to pick which of the two views to serve; see isAddOnPage in
 * lib/permissions/modules.ts. The browser's Referer usually says the same
 * thing, but it can be stripped by a Referrer-Policy, and this cannot.
 *
 * Not a security control: it only chooses between two authorisations the
 * signed-in person already holds.
 */
axiosInstance.interceptors.request.use((config) => {
    if (typeof window !== "undefined") {
        config.headers.set("x-page-path", window.location.pathname);
    }
    return config;
});

/**
 * An expired session and a permission refusal both come back as 401.
 *
 * requirePermission() returns null in two different situations — nobody is
 * signed in, and somebody is signed in who may not do this — and both surface
 * as errorResponse('Unauthorized', 401). The page therefore stayed looking
 * signed in while every action failed with a bare "Unauthorized" toast, which
 * reads as a bug in the feature rather than as "log in again". Saving a
 * compliance template was where this was reported, but it applies to every
 * mutation in the app.
 *
 * Redirecting on ANY 401 would be wrong: it would throw a legitimately
 * signed-in user out for touching a module they simply do not hold. So the
 * session itself is the tie-breaker — no session means signed out, and only
 * that redirects.
 */
let redirectingToLogin = false;

/**
 * Pages a signed-out visitor is meant to see. A 401 there is expected — the
 * root layout's push manager asks /api/auth/me on every page — and must not
 * bounce anyone. Before 2026-11-06 the landing page was missing from this
 * list, so after logging out "/" always ended up on /login.
 */
export function isPublicPage(pathname: string): boolean {
    return pathname === "/" || /^\/(login|register|forgot-password|reset-password|pricing)(\/|$)/.test(pathname);
}

async function redirectIfSignedOut(): Promise<void> {
    if (typeof window === "undefined" || redirectingToLogin) return;

    // Public page or auth screen — nothing to bounce to.
    if (isPublicPage(window.location.pathname)) return;

    try {
        const { data } = await createClient().auth.getSession();
        if (data.session) return; // Signed in, just not permitted. Leave the error to the caller.
    } catch {
        // Treating an unreadable session as signed out is the safe reading: the
        // request did just come back 401.
    }

    redirectingToLogin = true;
    const returnTo = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.assign(`/login?returnTo=${returnTo}`);
}

/**
 * Response Interceptor: Standardizes response handling and error extraction
 * Automatically unwraps the response and handles our standard { success, data, error } format.
 */
axiosInstance.interceptors.response.use(
    (response: AxiosResponse<ApiResponse>) => {
        const result = response.data;
        // If the API returns success: false, we treat it as an error even if status is 200
        if (result.success === false) {
            return Promise.reject(new Error(result.error || result.message || "API Error"));
        }
        return response;
    },
    (error: AxiosError<ApiResponse>) => {
        // Handle Axios errors (network errors, status codes >= 400)
        // We prioritize the error message returned by our backend
        const message =
            error.response?.data?.error ||
            error.response?.data?.message ||
            error.message ||
            "Something went wrong";

        if (error.response?.status === 401) {
            // Fire and forget: the caller still gets its rejection, and the
            // redirect only happens if the session has actually gone.
            void redirectIfSignedOut();
        }

        // A route may explain the error line by line (errorResponse's `details`);
        // carry it on the Error so the toast can show it behind an info button.
        const details = (error.response?.data as any)?.details;
        // A late shared check (migration 069) asks for a reason: the caller
        // prompts for one and sends the tick again (late-reason-prompt.tsx).
        const needsLateReason = (error.response?.data as { needs_late_reason?: unknown } | undefined)?.needs_late_reason === true;
        return Promise.reject(Object.assign(
            new Error(message),
            Array.isArray(details) ? { details } : {},
            needsLateReason ? { needs_late_reason: true } : {},
        ));
    }
);

/**
 * Generic API client for calling our Next.js API routes.
 * 
 * @param endpoint - The API endpoint (e.g., "/onboarding/status")
 * @param config - Standard Axios request configuration
 * @returns The 'data' field from the ApiResponse
 */
export async function apiClient<T = unknown>(
    endpoint: string,
    config: AxiosRequestConfig = {}
): Promise<T> {
    const response = await axiosInstance({
        url: endpoint,
        ...config,
    });

    // The interceptor ensures that if we reach here, result.success is true
    return response.data.data as T;
}

/**
 * GET request helper
 */
export function apiGet<T = unknown>(endpoint: string, params?: Record<string, any>) {
    return apiClient<T>(endpoint, {
        method: "GET",
        params,
    });
}

/**
 * POST request helper
 */
export function apiPost<T = unknown>(endpoint: string, body?: unknown) {
    return apiClient<T>(endpoint, {
        method: "POST",
        data: body,
    });
}

/**
 * PUT request helper
 */
export function apiPut<T = unknown>(endpoint: string, body?: unknown) {
    return apiClient<T>(endpoint, {
        method: "PUT",
        data: body,
    });
}

/**
 * PATCH request helper
 */
export function apiPatch<T = unknown>(endpoint: string, body?: unknown) {
    return apiClient<T>(endpoint, {
        method: "PATCH",
        data: body,
    });
}

/**
 * DELETE request helper
 */
export function apiDelete<T = unknown>(endpoint: string, body?: unknown) {
    return apiClient<T>(endpoint, {
        method: "DELETE",
        data: body,
    });
}

/**
 * Upload file via FormData (standardizes header for multipart)
 */
export async function apiUpload<T = unknown>(
    endpoint: string,
    formData: FormData
): Promise<T> {
    const response = await axiosInstance.post(endpoint, formData, {
        headers: {
            // We omit Content-Type to let Axios/Browser set it with the boundary automatically
            "Content-Type": undefined,
        },
    });

    return response.data.data as T;
}

export default axiosInstance;
