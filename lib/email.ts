/**
 * Email Service Utility (Resend)
 *
 * NOT used for auth. Password reset, invite, magic link and signup confirmation
 * are all sent by Supabase SMTP using the templates in the Supabase dashboard —
 * nothing in this file is involved in those flows.
 *
 * This is only for app notifications (currently just "roster published"), and is
 * parked until the project has its own verified sending domain. With no
 * RESEND_API_KEY it is a silent no-op, which is the intended state for now.
 *
 * To turn it on: set RESEND_API_KEY, and set RESEND_FROM to a sender on a domain
 * verified in Resend. The default `onboarding@resend.dev` is Resend's shared
 * sandbox address and only delivers to the Resend account owner's own inbox.
 */

const DEFAULT_FROM = "RetailOps AU <onboarding@resend.dev>";

let warnedAboutSandboxSender = false;

type SendEmailResult =
    | { success: true; data?: unknown }
    | { success: false; error: string; skipped?: boolean };

export async function sendEmail({ to, subject, html, text }: { to: string; subject: string; html: string; text: string }): Promise<SendEmailResult> {
    const apiKey = process.env.RESEND_API_KEY;

    if (!apiKey) {
        // Not an error — Resend is intentionally unconfigured until the project
        // has its own verified domain. Auth emails (reset, invite, confirm) do
        // not come through here; they are sent by Supabase SMTP.
        //
        // Still reported as `success: false` with `skipped: true` so a caller
        // that cares can tell "not sent" from "delivered". Nothing is logged:
        // this is a deliberate configuration state, not a fault.
        return { success: false, error: "Resend is not configured", skipped: true };
    }

    const from = process.env.RESEND_FROM || DEFAULT_FROM;
    if (from === DEFAULT_FROM && !warnedAboutSandboxSender) {
        // Once per process, not once per email.
        warnedAboutSandboxSender = true;
        console.warn(
            "[email] Sending from Resend's sandbox address; only the Resend account owner will receive it. " +
            "Set RESEND_FROM to an address on a verified domain."
        );
    }

    try {
        const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
                from,
                to: [to],
                subject,
                html,
                text,
            }),
        });

        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "Failed to send email");

        return { success: true, data: result };
    } catch (error: any) {
        console.error("Email send error:", error);
        return { success: false, error: error.message };
    }
}
