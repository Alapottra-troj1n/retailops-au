import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * The outcome of a business action that lives OUTSIDE its route handler.
 *
 * Several actions (deciding leave, approving a swap, changing a shift, ...)
 * are now reached two ways: the app's API route, with the person's session,
 * and the owner's WhatsApp assistant, with no session at all. The rules live
 * in one function per action that takes (db, authUser, input) and returns
 * this; the route turns it into an HTTP response with toResponse(), and the
 * assistant turns it into a WhatsApp reply. Same rules, same refusals, same
 * side effects, whichever door was used.
 */
export type ActionResult<T = unknown> =
    | { ok: true; data: T; message: string; status?: number }
    | { ok: false; status: number; error: string; extra?: Record<string, unknown> };

export const actionOk = <T>(data: T, message: string, status?: number): ActionResult<T> =>
    status === undefined ? { ok: true, data, message } : { ok: true, data, message, status };

export const actionFail = (status: number, error: string, extra?: Record<string, unknown>): ActionResult<never> => ({
    ok: false,
    status,
    error,
    extra,
});

/** The HTTP response a route returns for an ActionResult — identical to what the inline handler returned. */
export function toResponse<T>(result: ActionResult<T>) {
    return result.ok
        ? successResponse(result.data, result.message, result.status)
        : errorResponse(result.error, result.status, result.extra);
}
