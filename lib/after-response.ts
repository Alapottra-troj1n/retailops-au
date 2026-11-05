import { after } from 'next/server';

/**
 * Runs side work — notifications, pushes, emails — AFTER the response is sent,
 * without losing it.
 *
 * WHY: on Vercel a serverless function is frozen the moment its response goes
 * out. A promise started but not awaited (`notify(...).catch(...)`) is frozen
 * with it, so the push "sometimes" never arrives. Awaiting it instead makes the
 * person wait for every owner's devices to be pushed before their tap lands.
 * Next's `after()` is the fix for both: the response leaves at once, and the
 * platform keeps the function alive (waitUntil) until this work finishes.
 *
 * Outside a request (tests, scripts, a cron helper called directly) `after()`
 * throws; the work then simply runs and is awaited here.
 *
 * Never throws: a failed notification must not fail the action it reports on.
 */
export async function afterResponse(label: string, work: () => Promise<unknown>): Promise<void> {
    const run = async () => {
        try {
            await work();
        } catch (err) {
            console.error(`[after-response] ${label} failed:`, err);
        }
    };
    try {
        after(run);
    } catch {
        await run();
    }
}
